"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { Source, ThemeMode } from "./types";
import { getAssetBaseUrl, getAssetMap, isTransientLoadError, resolveAssetUrl, resolveModule, type ModuleInfo } from "./client";
import { hashString } from "./hash";

/**
 * Raster thumbnails — ONE hidden capture frame instead of one live iframe
 * per thumbnail.
 *
 * Before: every filmstrip item, library card and Present-overview row was a
 * full sandboxed Stage Runtime (its own document, React tree, module
 * imports and renderer memory). A 26-slide deck kept up to 26 of them alive
 * while you edit. The thumbnails looked "live" because each one re-rendered
 * on every change — at the price of 26× the memory and 26× the compile
 * fan-out on every deck open.
 *
 * Now: a thumbnail is a <img> fed by this module. The pipeline:
 *
 *   1. RESOLVE — the slide's layers resolve exactly like StageFrame does
 *      (shared compile cache, shared asset map), producing a render config
 *      plus a content KEY: deck, slide, mode, theme-css hash and the OUTPUT
 *      hash of every module layer (image layers hash their source + URL).
 *      Identical output → identical key → no work. Typing in one slide
 *      never re-captures the other 25.
 *   2. CACHE — memory LRU (bounded by bytes and count; object URLs revoked
 *      on eviction, entries on screen are pinned) backed by IndexedDB (so a
 *      reopened deck or the library shows its thumbnails instantly, before
 *      anything compiles). A `latest` index remembers the last image per
 *      slide + the stamp it was made for: stamp match → shown as current
 *      with ZERO resolution work; stamp mismatch → shown as stale while the
 *      fresh one is produced (stale-while-revalidate, never a shimmer flash
 *      for a slide that has a picture).
 *   3. CAPTURE — misses go through a single hidden runtime frame, one slide
 *      at a time, priority ordered (selected > visible > background). The
 *      frame rasterises its own DOM (html-to-image inside the sandbox) and
 *      posts a WebP blob back. The frame is disposed after 45 s idle, so the
 *      steady-state cost of thumbnails is: zero iframes.
 *
 * Failure policy: a capture that cannot be produced (library missing,
 * capture timeout, frame boot failure) marks that slot `failed` and
 * LiveThumb falls back to the live iframe it always had — nothing regresses,
 * it just costs what it used to. Compile/runtime ERRORS of the slide keep
 * the last good picture and surface the message (the filmstrip badge).
 */

export const THUMB_WIDTH = 480;
export const THUMB_HEIGHT = 270;
const FORMAT = "image/webp";
const QUALITY = 0.82;

const MEM_MAX_BYTES = 40 * 1024 * 1024;
const MEM_MAX_ENTRIES = 600;
const IDB_MAX_ENTRIES = 1500;
const IDB_PRUNE_TO = 1200;
const IDB_PRUNE_EVERY = 40;

const FRAME_ID = "thumbcap";
const BOOT_TIMEOUT_MS = 20_000;
const RENDER_TIMEOUT_MS = 25_000;
const CAPTURE_TIMEOUT_MS = 15_000;
const FRAME_IDLE_DISPOSE_MS = 45_000;
const RESOLVE_AHEAD = 3;
const JOB_ATTEMPTS = 2;
const SLOT_GC_MS = 10_000;
const TRANSIENT_RETRY_MS = 1500;
const TRANSIENT_ATTEMPTS = 3;

export type ThumbPriority = "selected" | "visible" | "background";
export type ThumbStatus = "loading" | "ready" | "error" | "failed";

export interface ThumbRequest {
  deckId: string;
  slideId: string;
  mode: ThemeMode;
  themeCss: string;
  version: string | number;
  compileVersion?: string | number;
  deckBg?: Source;
  deckOverlay?: Source;
  slideBg?: Source;
  slideOverlay?: Source;
}

export interface ThumbView {
  /** object URL of the picture to show (may be a previous version → `stale`) */
  url: string | null;
  stale: boolean;
  status: ThumbStatus;
  /** compile / runtime error of the slide (status "error") */
  error: string | null;
}

const LOADING: ThumbView = { url: null, stale: false, status: "loading", error: null };

/* ------------------------------------------------------------------ */
/* memory cache (LRU by bytes + count, pinned while displayed)          */
/* ------------------------------------------------------------------ */

interface MemEntry {
  url: string;
  bytes: number;
  at: number;
}

const mem = new Map<string, MemEntry>();
const pins = new Map<string, number>();
let memBytes = 0;

function memGet(key: string): MemEntry | null {
  const e = mem.get(key);
  if (!e) return null;
  e.at = Date.now();
  mem.delete(key);
  mem.set(key, e); // refresh insertion order (LRU)
  return e;
}

function memPut(key: string, blob: Blob): MemEntry {
  const old = mem.get(key);
  if (old) return memGet(key)!;
  const entry: MemEntry = { url: URL.createObjectURL(blob), bytes: blob.size, at: Date.now() };
  mem.set(key, entry);
  memBytes += entry.bytes;
  memEvict();
  return entry;
}

function memEvict(): void {
  if (mem.size <= MEM_MAX_ENTRIES && memBytes <= MEM_MAX_BYTES) return;
  for (const [key, e] of mem) {
    if (mem.size <= MEM_MAX_ENTRIES && memBytes <= MEM_MAX_BYTES) break;
    if ((pins.get(key) ?? 0) > 0) continue; // on screen — never evict
    mem.delete(key);
    memBytes -= e.bytes;
    URL.revokeObjectURL(e.url);
  }
}

function pin(key: string | null): void {
  if (!key) return;
  pins.set(key, (pins.get(key) ?? 0) + 1);
}

function unpin(key: string | null): void {
  if (!key) return;
  const n = (pins.get(key) ?? 0) - 1;
  if (n <= 0) pins.delete(key);
  else pins.set(key, n);
}

/** diagnostics (memory measurements) */
export function thumbnailCacheStats(): { entries: number; bytes: number; pinned: number; slots: number; queue: number; frame: boolean } {
  return { entries: mem.size, bytes: memBytes, pinned: pins.size, slots: slots.size, queue: captureQueue.length, frame: Boolean(frame) };
}

/* ------------------------------------------------------------------ */
/* IndexedDB (persistent; best-effort — every failure is a cache miss)  */
/* ------------------------------------------------------------------ */

const DB_NAME = "chasse-thumbs";
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase | null> | null = null;
let writesSincePrune = 0;

interface ThumbRecord {
  key: string;
  blob: Blob;
  at: number;
}

interface LatestRecord {
  slot: string;
  key: string;
  stamp: string;
  at: number;
}

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("thumbs")) {
        db.createObjectStore("thumbs", { keyPath: "key" }).createIndex("at", "at");
      }
      if (!db.objectStoreNames.contains("latest")) {
        db.createObjectStore("latest", { keyPath: "slot" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetThumb(key: string): Promise<ThumbRecord | null> {
  try {
    const db = await openDb();
    if (!db) return null;
    const rec = await reqToPromise(db.transaction("thumbs", "readonly").objectStore("thumbs").get(key));
    return (rec as ThumbRecord | undefined) ?? null;
  } catch {
    return null;
  }
}

async function idbGetLatest(slot: string): Promise<LatestRecord | null> {
  try {
    const db = await openDb();
    if (!db) return null;
    const rec = await reqToPromise(db.transaction("latest", "readonly").objectStore("latest").get(slot));
    return (rec as LatestRecord | undefined) ?? null;
  } catch {
    return null;
  }
}

async function idbPut(key: string, blob: Blob, slot: string, stamp: string): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const at = Date.now();
    const tx = db.transaction(["thumbs", "latest"], "readwrite");
    tx.objectStore("thumbs").put({ key, blob, at } satisfies ThumbRecord);
    tx.objectStore("latest").put({ slot, key, stamp, at } satisfies LatestRecord);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    if (++writesSincePrune >= IDB_PRUNE_EVERY) {
      writesSincePrune = 0;
      void idbPrune(db);
    }
  } catch {
    /* quota / private mode — the memory cache still works */
  }
}

/** touch the `latest` stamp without re-storing the picture (key unchanged) */
async function idbTouchLatest(slot: string, key: string, stamp: string): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction("latest", "readwrite");
    tx.objectStore("latest").put({ slot, key, stamp, at: Date.now() } satisfies LatestRecord);
  } catch {
    /* ignore */
  }
}

async function idbPrune(db: IDBDatabase): Promise<void> {
  try {
    const count = await reqToPromise(db.transaction("thumbs", "readonly").objectStore("thumbs").count());
    if (count <= IDB_MAX_ENTRIES) return;
    let toDelete = count - IDB_PRUNE_TO;
    const tx = db.transaction("thumbs", "readwrite");
    const cursorReq = tx.objectStore("thumbs").index("at").openCursor();
    await new Promise<void>((resolve) => {
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || toDelete <= 0) return resolve();
        cursor.delete();
        toDelete--;
        cursor.continue();
      };
      cursorReq.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* slots (one per deck+slide on screen) and the scheduler              */
/* ------------------------------------------------------------------ */

interface Slot {
  id: string;
  req: ThumbRequest | null;
  sig: string;
  priority: ThumbPriority;
  seq: number;
  subscribers: Set<() => void>;
  view: ThumbView;
  /** key of the picture currently shown (pinned in the memory cache) */
  shownKey: string | null;
  /** sig the running/finished resolution belongs to */
  resolvedSig: string | null;
  resolving: boolean;
  transientTries: number;
  /** do not re-resolve before this time (transient failure back-off) */
  retryAt: number;
  gcTimer: ReturnType<typeof setTimeout> | null;
  latestChecked: boolean;
}

const slots = new Map<string, Slot>();
let seqCounter = 0;
let tickScheduled = false;
let pipelineDisabled = false; // the capture frame cannot boot in this environment
let frameBootFailures = 0;

const PRIORITY_RANK: Record<ThumbPriority, number> = { selected: 0, visible: 1, background: 2 };

function slotIdOf(req: ThumbRequest): string {
  return `${req.deckId}:${req.slideId}`;
}

/** everything the picture depends on EXCEPT module output — used for the
 *  `latest` stamp (a matching stamp means: nothing could have changed) */
function stampOf(req: ThumbRequest): string {
  return [
    String(req.version),
    String(req.compileVersion ?? ""),
    req.mode,
    hashString(req.themeCss),
    JSON.stringify(req.deckBg ?? null),
    JSON.stringify(req.deckOverlay ?? null),
    JSON.stringify(req.slideBg ?? null),
    JSON.stringify(req.slideOverlay ?? null),
    `${THUMB_WIDTH}x${THUMB_HEIGHT}`,
  ].join("|");
}

function sigOf(req: ThumbRequest): string {
  return `${req.deckId}|${req.slideId}|${stampOf(req)}`;
}

function notify(slot: Slot): void {
  for (const fn of slot.subscribers) fn();
}

function publish(slot: Slot, patch: Partial<ThumbView>): void {
  slot.view = { ...slot.view, ...patch };
  notify(slot);
}

function show(slot: Slot, key: string, url: string, stale: boolean, status: ThumbStatus = stale ? slot.view.status : "ready"): void {
  if (slot.shownKey !== key) {
    unpin(slot.shownKey);
    pin(key);
    slot.shownKey = key;
  }
  publish(slot, { url, stale, status, error: status === "ready" ? null : slot.view.error });
}

function scheduleTick(): void {
  if (tickScheduled) return;
  tickScheduled = true;
  setTimeout(() => {
    tickScheduled = false;
    tick();
  }, 0);
}

function pendingSlots(): Slot[] {
  const out: Slot[] = [];
  for (const s of slots.values()) {
    if (!s.req || s.resolving) continue;
    if (s.resolvedSig === s.sig) continue;
    if (s.subscribers.size === 0) continue;
    if (s.retryAt > Date.now()) continue;
    out.push(s);
  }
  out.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.seq - b.seq);
  return out;
}

let resolvingCount = 0;

function tick(): void {
  if (typeof window === "undefined") return;
  const pending = pendingSlots();
  for (const slot of pending) {
    if (resolvingCount >= RESOLVE_AHEAD) break;
    void resolveSlot(slot);
  }
  pumpCapture();
}

/* ------------------------------------------------------------------ */
/* resolution (shared compile cache) → key + render config              */
/* ------------------------------------------------------------------ */

interface Resolved {
  key: string;
  config: Record<string, unknown>;
  slideError: string | null;
  transient: boolean;
}

function codeSource(s: Source | undefined): Extract<Source, { type: "code" }> | null {
  return s && s.type === "code" ? s : null;
}

function imageSource(s: Source | undefined): Extract<Source, { type: "image" }> | null {
  return s && s.type === "image" ? s : null;
}

function moduleKeyPart(meta: ModuleInfo | null): string {
  if (!meta) return "none";
  if (meta.error) return "err";
  const ver = meta.ver && meta.ver !== "err" ? meta.ver : hashString(meta.code ?? meta.url ?? "");
  return `m:${ver}`;
}

function imageKeyPart(src: Extract<Source, { type: "image" }> | null, url: string, version: string | number): string {
  if (!src) return "none";
  // data URLs are content-addressed by their own bytes; served URLs are not
  // (a replaced file keeps its name) → the deck signature stands in for them
  return `i:${hashString(JSON.stringify(src) + "|" + url + (url.startsWith("data:") ? "" : `|${version}`))}`;
}

async function resolveRequest(req: ThumbRequest): Promise<Resolved> {
  const slidePath = `slides/${req.slideId}.tsx`;
  const bgSource = req.slideBg !== undefined ? req.slideBg : req.deckBg;
  const overlaySource = req.slideOverlay !== undefined ? req.slideOverlay : req.deckOverlay;
  const commonOverlaySource = req.deckOverlay;
  const moduleVersion = req.compileVersion ?? req.version;
  const bgCode = codeSource(bgSource);
  const ovCode = codeSource(overlaySource);
  const coCode = codeSource(commonOverlaySource);

  const [slideMeta, bgMeta, ovMeta, coMeta, assetMapRaw, assetBase] = await Promise.all([
    resolveModule(req.deckId, slidePath, moduleVersion, "background"),
    bgCode ? resolveModule(req.deckId, bgCode.path, moduleVersion, "background") : Promise.resolve<ModuleInfo | null>(null),
    ovCode ? resolveModule(req.deckId, ovCode.path, moduleVersion, "background") : Promise.resolve<ModuleInfo | null>(null),
    coCode ? resolveModule(req.deckId, coCode.path, moduleVersion, "background") : Promise.resolve<ModuleInfo | null>(null),
    getAssetMap(req.deckId, req.version).catch(() => null),
    getAssetBaseUrl(req.deckId).catch(() => ""),
  ]);

  const assetMap: Record<string, string> = { ...(assetMapRaw ?? {}) };
  const bgImg = imageSource(bgSource);
  const ovImg = imageSource(overlaySource);
  const coImg = imageSource(commonOverlaySource);
  await Promise.all(
    [bgImg, ovImg, coImg].map(async (s) => {
      if (!s || assetMap[s.path]) return;
      try {
        assetMap[s.path] = await resolveAssetUrl(req.deckId, s.path, assetMap);
      } catch {
        /* missing asset → the runtime shows its placeholder, like StageFrame */
      }
    }),
  );
  const bgUrl = bgImg ? assetMap[bgImg.path] ?? "" : "";
  const ovUrl = ovImg ? assetMap[ovImg.path] ?? "" : "";

  const key = [
    "t2",
    req.deckId,
    req.slideId,
    req.mode,
    hashString(req.themeCss),
    moduleKeyPart(slideMeta),
    bgCode ? moduleKeyPart(bgMeta) : imageKeyPart(bgImg, bgUrl, req.version),
    ovCode ? moduleKeyPart(ovMeta) : imageKeyPart(ovImg, ovUrl, req.version),
    coCode ? moduleKeyPart(coMeta) : coImg ? imageKeyPart(coImg, assetMap[coImg.path] ?? "", req.version) : "none",
    `${THUMB_WIDTH}x${THUMB_HEIGHT}`,
  ].join("|");

  const slideOk = Boolean(slideMeta.url || slideMeta.code);
  const config: Record<string, unknown> = {
    type: "render",
    frameId: FRAME_ID,
    css: req.themeCss,
    mode: req.mode,
    static: true,
    thumbnail: true,
    managedErrors: true,
    scale: 1,
    assetBase,
    assetMap: Object.keys(assetMap).length ? assetMap : undefined,
    slide: slideOk ? slideMeta.url || null : null,
    slideCode: slideOk ? slideMeta.code || null : null,
    slideVer: slideOk ? slideMeta.ver || null : null,
    slideError: null,
    bg: bgMeta?.url || null,
    bgCode: bgMeta?.code || null,
    bgVer: bgMeta?.ver || null,
    bgImage: bgImg ? { url: bgUrl, ...bgImg } : null,
    overlay: ovMeta?.url || null,
    overlayCode: ovMeta?.code || null,
    overlayVer: ovMeta?.ver || null,
    overlayImage: ovImg ? { url: ovUrl, ...ovImg } : null,
    commonOverlay: coMeta?.url || null,
    commonOverlayCode: coMeta?.code || null,
    commonOverlayVer: coMeta?.ver || null,
    show: { bg: true, content: true, overlay: true },
    slideIndex: 0,
    slideTotal: 0,
  };
  return {
    key,
    config,
    slideError: slideOk ? null : slideMeta.error || "Slide module unavailable",
    transient: !slideOk && isTransientLoadError(slideMeta.error),
  };
}

async function resolveSlot(slot: Slot): Promise<void> {
  const req = slot.req;
  if (!req) return;
  const sig = slot.sig;
  slot.resolving = true;
  resolvingCount++;
  try {
    // 1. last known picture for this slide — shown instantly; a matching
    //    stamp means it IS the current picture and nothing needs to run
    if (!slot.latestChecked) {
      slot.latestChecked = true;
      const latest = await idbGetLatest(slot.id);
      if (slot.sig !== sig || !slot.req) return;
      if (latest && !slot.shownKey) {
        const fresh = latest.stamp === stampOf(req);
        const hit = memGet(latest.key);
        if (hit) {
          show(slot, latest.key, hit.url, !fresh, fresh ? "ready" : slot.view.status);
        } else {
          const rec = await idbGetThumb(latest.key);
          if (slot.sig !== sig || !slot.req) return;
          if (rec && !slot.shownKey) show(slot, latest.key, memPut(latest.key, rec.blob).url, !fresh, fresh ? "ready" : slot.view.status);
        }
        if (fresh && slot.shownKey === latest.key) {
          slot.resolvedSig = sig;
          return;
        }
      }
    }

    // 2. resolve the layers (compile cache is shared with the preview)
    let resolved: Resolved;
    try {
      resolved = await resolveRequest(req);
    } catch (e) {
      if (slot.sig !== sig) return;
      publish(slot, { status: "error", error: (e as Error)?.message || String(e) });
      slot.resolvedSig = sig;
      return;
    }
    if (slot.sig !== sig || !slot.req) return;

    if (resolved.slideError) {
      if (resolved.transient && slot.transientTries < TRANSIENT_ATTEMPTS) {
        slot.transientTries++;
        slot.retryAt = Date.now() + TRANSIENT_RETRY_MS;
        setTimeout(() => {
          if (slot.sig === sig) scheduleTick();
        }, TRANSIENT_RETRY_MS + 20);
        return; // resolvedSig stays unset → retried by the next tick
      }
      publish(slot, { status: "error", error: resolved.slideError });
      slot.resolvedSig = sig;
      return;
    }
    slot.transientTries = 0;

    // 3. cache hits (memory, then disk) — no capture needed
    const hit = memGet(resolved.key);
    if (hit) {
      show(slot, resolved.key, hit.url, false, "ready");
      slot.resolvedSig = sig;
      void idbTouchLatest(slot.id, resolved.key, stampOf(req));
      return;
    }
    const rec = await idbGetThumb(resolved.key);
    if (slot.sig !== sig) return;
    if (rec) {
      show(slot, resolved.key, memPut(resolved.key, rec.blob).url, false, "ready");
      slot.resolvedSig = sig;
      void idbTouchLatest(slot.id, resolved.key, stampOf(req));
      return;
    }

    // 4. miss → capture
    slot.resolvedSig = sig;
    if (pipelineDisabled) {
      publish(slot, { status: "failed" });
      return;
    }
    enqueueCapture({ slot, sig, key: resolved.key, config: resolved.config, stamp: stampOf(req), attempts: 0, seq: ++seqCounter });
  } finally {
    slot.resolving = false;
    resolvingCount--;
    scheduleTick();
  }
}

/* ------------------------------------------------------------------ */
/* the capture frame + queue                                            */
/* ------------------------------------------------------------------ */

interface CaptureJob {
  slot: Slot;
  sig: string;
  key: string;
  config: Record<string, unknown>;
  stamp: string;
  attempts: number;
  seq: number;
}

const captureQueue: CaptureJob[] = [];
let capturing = false;
let nonceCounter = 0;

interface Frame {
  host: HTMLDivElement;
  iframe: HTMLIFrameElement;
  ready: Promise<void>;
  booted: boolean;
  resolveReady: () => void;
  rejectReady: (e: Error) => void;
}

let frame: Frame | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let listenerInstalled = false;

/** waiters of the job currently in the frame */
let renderWaiter: { resolve: () => void; reject: (e: Error) => void; error: string | null } | null = null;
let captureWaiter: { id: string; resolve: (blob: Blob) => void; reject: (e: Error) => void } | null = null;

function installListener(): void {
  if (listenerInstalled || typeof window === "undefined") return;
  listenerInstalled = true;
  window.addEventListener("message", (ev: MessageEvent) => {
    const m = ev.data as { type?: string; frameId?: string; captureId?: string; blob?: Blob; message?: string; phase?: string } | null;
    if (!m || typeof m !== "object" || m.frameId !== FRAME_ID) return;
    if (!frame) return;
    switch (m.type) {
      case "ready":
      case "boot-ok":
        if (!frame.booted) {
          frame.booted = true;
          frame.resolveReady();
        }
        break;
      case "boot-error":
        frame.rejectReady(new Error(m.message || "runtime failed to boot"));
        break;
      case "rendered":
        renderWaiter?.resolve();
        break;
      case "error":
        // the slide threw while rendering — the picture would be blank; keep
        // the last good one and surface the message instead
        if (renderWaiter) renderWaiter.error = m.message || "Slide failed while rendering";
        break;
      case "captured":
        if (captureWaiter && captureWaiter.id === m.captureId && m.blob instanceof Blob) captureWaiter.resolve(m.blob);
        break;
      case "capture-failed":
        if (captureWaiter && captureWaiter.id === m.captureId) captureWaiter.reject(new Error(m.message || "capture failed"));
        break;
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pumpCapture();
  });
  window.addEventListener("pagehide", () => disposeFrame());
}

function ensureFrame(): Frame {
  if (frame) return frame;
  installListener();
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.dataset.ssThumbCapture = "1";
  // Kept INSIDE the viewport (tiny, transparent, behind everything): Chromium
  // stops running rAF for offscreen cross-origin frames, and the runtime
  // reports `rendered` from a rAF callback.
  host.style.cssText =
    "position:fixed;left:0;top:0;width:1280px;height:720px;transform:scale(0.02);transform-origin:0 0;" +
    "opacity:0.02;pointer-events:none;z-index:-1;overflow:hidden;contain:strict;";
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.title = "Thumbnail capture";
  iframe.tabIndex = -1;
  iframe.style.cssText = "width:1280px;height:720px;border:0;display:block;background:transparent;";
  let resolveReady!: () => void;
  let rejectReady!: (e: Error) => void;
  const ready = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  ready.catch(() => {});
  frame = { host, iframe, ready, booted: false, resolveReady, rejectReady };
  host.appendChild(iframe);
  document.body.appendChild(host);
  iframe.src = `/runtime?f=${FRAME_ID}&thumb=1`;
  return frame;
}

function disposeFrame(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (!frame) return;
  const f = frame;
  frame = null;
  try {
    f.iframe.src = "about:blank";
  } catch {
    /* ignore */
  }
  f.host.remove();
}

function touchIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!capturing && captureQueue.length === 0) disposeFrame();
  }, FRAME_IDLE_DISPOSE_MS);
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function enqueueCapture(job: CaptureJob): void {
  // one job per slot — a newer request replaces a queued older one
  const idx = captureQueue.findIndex((j) => j.slot === job.slot);
  if (idx >= 0) captureQueue.splice(idx, 1);
  captureQueue.push(job);
  pumpCapture();
}

function nextJob(): CaptureJob | null {
  // drop jobs nobody wants any more (slot gone, request changed)
  for (let i = captureQueue.length - 1; i >= 0; i--) {
    const j = captureQueue[i];
    if (j.slot.sig !== j.sig || j.slot.subscribers.size === 0) captureQueue.splice(i, 1);
  }
  if (!captureQueue.length) return null;
  captureQueue.sort((a, b) => PRIORITY_RANK[a.slot.priority] - PRIORITY_RANK[b.slot.priority] || a.seq - b.seq);
  return captureQueue.shift()!;
}

let typingTimer: ReturnType<typeof setTimeout> | undefined;

/** Let the live preview win over rasterization while edits are arriving. */
export function deferCaptures() {
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    typingTimer = undefined;
    pumpCapture();
  }, 750);
}

function pumpCapture(): void {
  if (typingTimer) return;
  if (capturing || typeof document === "undefined") return;
  if (document.hidden) return; // rAF is paused in hidden tabs — resume on visibilitychange
  const job = nextJob();
  if (!job) {
    touchIdle();
    return;
  }
  capturing = true;
  void runCapture(job).finally(() => {
    capturing = false;
    pumpCapture();
  });
}

async function runCapture(job: CaptureJob): Promise<void> {
  const slot = job.slot;
  try {
    // two slots with identical content (duplicated slides) share one capture
    const already = memGet(job.key);
    if (already) {
      if (slot.sig === job.sig) show(slot, job.key, already.url, false, "ready");
      void idbTouchLatest(slot.id, job.key, job.stamp);
      return;
    }
    const f = ensureFrame();
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    try {
      await withTimeout(f.ready, BOOT_TIMEOUT_MS, "capture frame boot");
    } catch (e) {
      disposeFrame();
      if (++frameBootFailures >= 2) pipelineDisabled = true;
      throw e;
    }
    frameBootFailures = 0;
    if (slot.sig !== job.sig) return;

    const win = f.iframe.contentWindow;
    if (!win) throw new Error("capture frame has no window");
    const nonce = ++nonceCounter;

    // render (the nonce makes the config unique → the runtime's identical-
    // config guard never swallows a re-capture of the same slide)
    const rendered = new Promise<void>((resolve, reject) => {
      renderWaiter = { resolve, reject, error: null };
    });
    win.postMessage({ ...job.config, frameId: FRAME_ID, nonce }, "*");
    await withTimeout(rendered, RENDER_TIMEOUT_MS, "thumbnail render");
    const renderError = renderWaiter?.error ?? null;
    renderWaiter = null;
    if (renderError) {
      if (slot.sig === job.sig) publish(slot, { status: "error", error: renderError });
      return;
    }

    // capture
    const captureId = `c${nonce}`;
    const captured = new Promise<Blob>((resolve, reject) => {
      captureWaiter = { id: captureId, resolve, reject };
    });
    win.postMessage({ type: "capture", captureId, width: THUMB_WIDTH, height: THUMB_HEIGHT, format: FORMAT, quality: QUALITY }, "*");
    let blob: Blob;
    try {
      blob = await withTimeout(captured, CAPTURE_TIMEOUT_MS, "thumbnail capture");
    } finally {
      captureWaiter = null;
    }

    const entry = memPut(job.key, blob);
    void idbPut(job.key, blob, slot.id, job.stamp);
    if (slot.sig === job.sig) show(slot, job.key, entry.url, false, "ready");
  } catch (e) {
    renderWaiter = null;
    captureWaiter = null;
    if (slot.sig !== job.sig) return;
    if (job.attempts + 1 < JOB_ATTEMPTS && !pipelineDisabled) {
      // one retry on a fresh frame — a hung runtime is the usual cause
      disposeFrame();
      captureQueue.push({ ...job, attempts: job.attempts + 1, seq: ++seqCounter });
      return;
    }
    console.warn(`[thumbnails] capture failed for ${slot.id} — falling back to a live frame:`, (e as Error)?.message ?? e);
    publish(slot, { status: "failed" });
  } finally {
    touchIdle();
  }
}

/* ------------------------------------------------------------------ */
/* slot lifecycle                                                       */
/* ------------------------------------------------------------------ */

function getSlot(id: string): Slot {
  let slot = slots.get(id);
  if (!slot) {
    slot = {
      id,
      req: null,
      sig: "",
      priority: "background",
      seq: ++seqCounter,
      subscribers: new Set(),
      view: LOADING,
      shownKey: null,
      resolvedSig: null,
      resolving: false,
      transientTries: 0,
      retryAt: 0,
      gcTimer: null,
      latestChecked: false,
    };
    slots.set(id, slot);
  }
  if (slot.gcTimer) {
    clearTimeout(slot.gcTimer);
    slot.gcTimer = null;
  }
  return slot;
}

function releaseSlot(slot: Slot): void {
  if (slot.subscribers.size > 0 || slot.gcTimer) return;
  slot.gcTimer = setTimeout(() => {
    slot.gcTimer = null;
    if (slot.subscribers.size > 0) return;
    slots.delete(slot.id);
    unpin(slot.shownKey);
    slot.shownKey = null;
    memEvict();
  }, SLOT_GC_MS);
}

function setSlotRequest(slot: Slot, req: ThumbRequest, priority: ThumbPriority): void {
  const sig = sigOf(req);
  slot.priority = priority;
  if (slot.sig === sig) return;
  slot.req = req;
  slot.sig = sig;
  slot.seq = ++seqCounter;
  slot.transientTries = 0;
  slot.retryAt = 0;
  // a changed request keeps the current picture on screen as STALE until
  // the new one arrives (no shimmer flash while typing)
  if (slot.view.url) publish(slot, { stale: true });
  scheduleTick();
}

/* ------------------------------------------------------------------ */
/* React hook                                                           */
/* ------------------------------------------------------------------ */

/**
 * Subscribe a thumbnail box to the pipeline. Returns the picture to show
 * (possibly a stale previous version) and the status; `status === "failed"`
 * means the caller should fall back to a live frame.
 */
export function useSlideThumbnail(req: ThumbRequest | null, priority: ThumbPriority, onError?: (message: string) => void): ThumbView {
  const slotId = req ? slotIdOf(req) : null;

  // the slot is an external store: subscribe registers the request (and
  // its priority) and the snapshot is the slot's current view object
  // (identity changes only when the slot publishes)
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!slotId || !req) return () => {};
      const slot = getSlot(slotId);
      slot.subscribers.add(onChange);
      setSlotRequest(slot, req, priority);
      return () => {
        slot.subscribers.delete(onChange);
        releaseSlot(slot);
      };
    },
    [slotId, req, priority],
  );
  const getSnapshot = useCallback(() => (slotId ? slots.get(slotId)?.view ?? LOADING : LOADING), [slotId]);
  const view = useSyncExternalStore(subscribe, getSnapshot, () => LOADING);

  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });
  const lastReported = useRef<string | null>(null);
  useEffect(() => {
    if (view.status === "error" && view.error && lastReported.current !== view.error) {
      lastReported.current = view.error;
      onErrorRef.current?.(view.error);
    }
    if (view.status === "ready") lastReported.current = null;
  }, [view.status, view.error]);

  return view;
}
