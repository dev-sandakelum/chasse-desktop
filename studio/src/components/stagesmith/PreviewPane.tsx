"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PreviewControls, usePreviewPower } from "./editor/PreviewControls";
import { ChevronLeft, ChevronRight, Moon, Sun } from "lucide-react";
import type { DeckJson, SlideEntry, Source, ThemeMode } from "@/lib/stagesmith/types";
import { StageFrame, resolveCode, type TransitionTiming } from "./StageFrame";
import { getAssetBaseUrl, getAssetMap, isTransientLoadError } from "@/lib/stagesmith/client";

type PreviewMode = "final" | "bg" | "content" | "overlay";

const SHOW: Record<PreviewMode, { bg: boolean; content: boolean; overlay: boolean }> = {
  final: { bg: true, content: true, overlay: true },
  bg: { bg: true, content: false, overlay: false },
  content: { bg: false, content: true, overlay: false },
  overlay: { bg: false, content: false, overlay: true },
};

const REDUCED_MQ = "(prefers-reduced-motion: reduce)";
function subscribeReduced(cb: () => void) {
  const mq = window.matchMedia(REDUCED_MQ);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, () => window.matchMedia(REDUCED_MQ).matches, () => false);
}

/** studio slide transition — short, ease-out, direction-aware (the runtime
 *  animates transform + opacity only: a quick exit, then the new slide
 *  glides in; the background crossfades only when it actually differs and
 *  the overlay layer is never touched). ≈230 ms end to end; the new slide is
 *  on stage ~50 ms after the input. */
const STUDIO_TRANSITION = { exitMs: 50, bgMs: 160, enterMs: 180 };

/** asset names referenced by a compiled slide module — `asset("…")` calls
 *  and `<Img name="…">` props (compiled to `name: "…"`); image files only */
function assetNamesIn(code: string | null | undefined): string[] {
  if (!code) return [];
  const out = new Set<string>();
  for (const m of code.matchAll(/\basset\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) out.add(m[1]);
  for (const m of code.matchAll(/\bname:\s*["'`]([^"'`]+\.(?:png|jpe?g|svg|webp|gif|avif))["'`]/gi)) out.add(m[1]);
  return [...out].map((n) => n.replace(/^\/+/, ""));
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Fit a 1280×720 stage into a box without cropping (fix-list item 1).
 *  Recalculated by a ResizeObserver, so window resizes, filmstrip changes
 *  and code-pane open / close / minimize all resize the preview cleanly. */
function useFitStage(margin = 24) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      // debounce via rAF — avoids layout thrash during resize drags
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (r.width <= 0 || r.height <= 0) return;
        const availW = Math.max(0, r.width - margin);
        const availH = Math.max(0, r.height - margin);
        const scale = Math.min(availW / 1280, availH / 720);
        const w = Math.floor(1280 * scale);
        const h = (w * 720) / 1280;
        setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [margin]);
  return { ref, size };
}

export const PreviewPane = memo(function PreviewPane(props: {
  deckId: string;
  deck: DeckJson;
  move: (delta: number) => void;
  focus: boolean;
  toggleFocus: () => void;
  sel: SlideEntry | null;
  themeCss: string;
  version: string;
  compileVersion?: string;
  onOverride: (slideId: string, layer: "bg" | "overlay", source: Source | undefined) => void;
  /** set the deck-wide default theme mode (readability fix: a light deck
   *  authored in dark mode has faint light ink — Problem 07) */
  onDeckMode?: (mode: ThemeMode) => void;
}) {
  const { deckId, deck, sel, themeCss, version, compileVersion, onDeckMode } = props;
  const [mode, setMode] = useState<PreviewMode>("final");
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [steps, setSteps] = useState(1);
  const fit = useFitStage(24);
  const power = usePreviewPower();
  const reduced = usePrefersReducedMotion() || power.eco;
  const transition = useMemo<TransitionTiming>(() => ({ ...STUDIO_TRANSITION, reduced }), [reduced]);

  useEffect(() => {
    setStep(0);
    setSteps(1);
    setError(null);
  }, [sel?.id, version]);

  /* ---------- neighbours (±1): compile in idle time, preload their images ----------
     Next/previous then costs nothing: the modules sit in the compile cache
     and the pictures are decoded inside the preview runtime (the sandbox has
     its own cache partition, so the parent page cannot warm it). The rest
     of the deck is warmed in the background by the filmstrip. */
  const [preloadUrls, setPreloadUrls] = useState<string[]>([]);
  useEffect(() => {
    if (!sel) return;
    const i = deck.slides.findIndex((s) => s.id === sel.id);
    const neighbours = [deck.slides[i + 1], deck.slides[i - 1]].filter((s): s is SlideEntry => Boolean(s));
    if (!neighbours.length) return;
    let cancelled = false;
    let idle: number | null = null;
    const run = async () => {
      if (cancelled) return;
      const metas = await Promise.all(neighbours.map((s) => resolveCode(deckId, `slides/${s.id}.tsx`, compileVersion ?? version, "normal")));
      if (cancelled) return;
      const names = new Set<string>();
      for (const m of metas) for (const n of assetNamesIn(m.code)) names.add(n);
      for (const s of neighbours) {
        const bg = s.bg !== undefined ? s.bg : deck.bg;
        const ov = s.overlay !== undefined ? s.overlay : deck.overlay;
        if (bg?.type === "image") names.add(bg.path);
        if (ov?.type === "image") names.add(ov.path);
      }
      if (!names.size) return;
      const [map, base] = await Promise.all([getAssetMap(deckId, version).catch(() => null), getAssetBaseUrl(deckId).catch(() => "")]);
      if (cancelled) return;
      const urls = [...names].map((n) => map?.[n] ?? `${base}/${n.split("/").map(encodeURIComponent).join("/")}`);
      setPreloadUrls((prev) => (sameList(prev, urls) ? prev : urls));
    };
    const timer = setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(() => void run(), { timeout: 1500 });
      else void run();
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (idle !== null && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle);
    };
  }, [deckId, deck, sel, version, compileVersion]);

  // compile meta for the selected slide (error banner + literal step count).
  // compileVersion (not version) so the banner tracks LIVE edits, and
  // transient transport failures never show as "Compile error" — the code is
  // fine, the request was just aborted/dropped and is retrying.
  const [transient, setTransient] = useState(false);
  useEffect(() => {
    if (!sel) return;
    let cancelled = false;
    setTransient(false);
    resolveCode(deckId, `slides/${sel.id}.tsx`, compileVersion ?? version).then((meta) => {
      if (cancelled) return;
      if (meta.error && isTransientLoadError(meta.error)) {
        setError(null);
        setTransient(true);
        return;
      }
      setTransient(false);
      setError(meta.error);
      if (meta.steps > 1) setSteps(meta.steps);
    });
    return () => {
      cancelled = true;
    };
  }, [deckId, sel?.id, version, compileVersion, sel]);

  const onSteps = useCallback((n: number) => {
    setSteps((prev) => (n > prev ? n : prev));
  }, []);

  const idx = deck.slides.findIndex((s) => s.id === sel?.id);
  const deckMode: ThemeMode = deck.settings.defaultMode ?? "dark";
  const slideMode: ThemeMode = sel?.theme ?? deckMode;

  /* transparent stage behind layer-only previews — shows the Chassé checkerboard */
  const frameThemeCss =
    mode === "content" || mode === "overlay" ? `${themeCss}\n#root { background: transparent !important; }` : themeCss;

  const modeTabs = useMemo(
    () => (["final", "bg", "content", "overlay"] as PreviewMode[]).map((m) => ({ m, label: m === "final" ? "Final" : m === "bg" ? "BG" : m === "content" ? "Content" : "Overlay" })),
    [],
  );

  return (
    <>
      <div className="ss-preview-toolbar">
        <div className="ss-mode-tabs" role="group" aria-label="Preview layers">
          {modeTabs.map(({ m, label }) => (
            <button key={m} aria-pressed={mode === m} className={`ss-mode-tab ${mode === m ? "on" : ""}`} onClick={() => setMode(m)}>
              {label}
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        {onDeckMode && (
          <button
            className="ss-btn ss-btn-icon"
            style={{ height: 24, width: 24 }}
            onClick={() => onDeckMode(deckMode === "dark" ? "light" : "dark")}
            title={`Deck theme: ${deckMode}${sel?.theme ? ` (this slide overrides with ${slideMode})` : ""} — click to switch the deck default`}
          >
            {deckMode === "dark" ? <Moon size={13} /> : <Sun size={13} />}
          </button>
        )}
        {steps > 1 && mode !== "bg" && (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="ss-label" style={{ letterSpacing: ".1em" }}>
              Step {step + 1}/{steps}
            </span>
            <button
              className="ss-btn ss-btn-icon"
              style={{ height: 24, width: 24 }}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              title="Previous step"
            >
              <ChevronLeft size={13} />
            </button>
            <button
              className="ss-btn ss-btn-icon"
              style={{ height: 24, width: 24 }}
              onClick={() => setStep((s) => Math.min(steps - 1, s + 1))}
              title="Next step"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}
        <PreviewControls index={idx} count={deck.slides.length} move={props.move} {...power} focus={props.focus} toggleFocus={props.toggleFocus} />
      </div>
      <div className="ss-preview-stage" ref={fit.ref}>
        <div
          className={`ss-preview-frame ss-frame-${mode}`}
          style={
            fit.size
              ? { width: fit.size.w, height: fit.size.h, aspectRatio: "16 / 9", maxWidth: "100%", maxHeight: "100%" }
              : undefined
          }
        >
          {sel ? (
            <StageFrame
              deckId={deckId}
              slide={sel}
              deckBg={deck.bg}
              deckOverlay={deck.overlay}
              themeCss={frameThemeCss}
              mode={sel.theme ?? deck.settings.defaultMode}
              show={SHOW[mode]}
              pauseEffects={reduced}
              version={version}
              compileVersion={compileVersion}
              step={step}
              slideIndex={idx}
              slideTotal={deck.slides.length}
              onSteps={onSteps}
              transition={transition}
              preloadUrls={preloadUrls}
            />
          ) : (
            <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
              <span className="ss-label" style={{ opacity: 0.5 }}>No slide selected</span>
            </div>
          )}
        </div>
      </div>
      {(error || transient) && (
        <div className="ss-error-banner" style={{ borderTop: "1px solid var(--ss-errline)", borderBottom: 0 }}>
          {transient ? (
            <>
              <span style={{ color: "var(--ss-warn)", fontWeight: 600 }}>Reconnecting</span>
              <span>The slide request was interrupted — retrying automatically.</span>
            </>
          ) : (
            <>
              <span style={{ color: "var(--ss-err)", fontWeight: 600 }}>Compile error</span>
              <span>{error}</span>
            </>
          )}
        </div>
      )}
    </>
  );
});
