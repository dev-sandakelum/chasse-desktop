"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import type { DeckJson } from "@/lib/stagesmith/types";
import {
  call,
  getBridgeInfo,
  isDesktopBridgeAvailable,
  subscribe,
  type DesktopServerStatus,
} from "@/lib/stagesmith/desktop-bridge";

/** The Java bridge owns local rooms and the optional LAN phone remote. */

export interface SyncState {
  deckId: string;
  slideId: string | null;
  index: number;
  step: number;
  steps: number;
  order: Array<{ id: string; label: string }>;
  updatedAt: number;
}

export type SyncRole = "display" | "editor";

export interface UseSync {
  connected: boolean;
  state: SyncState | null;
  token: string | null;
  remotes: number;
  error: string | null;
  unavailable: boolean;
  transport: "desktop" | null;
  serverStatus: DesktopServerStatus | null;
  sendSlide: (slideId: string, step?: number) => void;
  sendNav: (dir: "next" | "prev") => void;
  sendUi: (ui: { qr?: boolean; overview?: boolean }) => void;
  reportSteps: (slideId: string, steps: number) => void;
  syncDeck: (slides: Array<{ id: string; label: string }>) => void;
  /** desktop bridge only: push presenter notes for a slide to the room (no-op elsewhere) */
  setNotes: (slideId: string, note: string) => void;
}

function bridgeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function useSync(deckId: string | null, role: SyncRole, slides?: DeckJson["slides"]): UseSync {
  const [connected, setConnected] = useState(false);
  const [state, setState] = useState<SyncState | null>(null);
  const [roomToken, setRoomToken] = useState<string | null>(null);
  const [remotes, setRemotes] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [transport, setTransport] = useState<"desktop" | null>(null);
  const [serverStatus, setServerStatus] = useState<DesktopServerStatus | null>(null);
  const transportRef = useRef<"desktop" | null>(null);
  const deckIdRef = useRef<string | null>(deckId);
  const joinedRef = useRef(false);
  const serverStatusRef = useRef<DesktopServerStatus | null>(null);


  useEffect(() => {
    deckIdRef.current = deckId;
  }, [deckId]);

  useEffect(() => {
    if (!deckId) return;

    let cancelled = false;
    let stop: (() => void) | null = null;

    /* ---------------- desktop bridge transport (app webview) ---------------- */

    const startDesktop = () => {
      transportRef.current = "desktop";
      setTransport("desktop");
      setUnavailable(false);

      let stopped = false;
      let retried = false;

      const applyServerStatus = (st: DesktopServerStatus) => {
        serverStatusRef.current = st;
        setServerStatus(st);
        setConnected(st.status === "running" && joinedRef.current);
        // reconnect-after-start: if the initial join failed while the server
        // was down, try once more the moment it reports running
        if (st.status === "running" && !joinedRef.current && !retried) {
          retried = true;
          join();
        }
      };

      const join = async () => {
        try {
          const data = await call<{ state: SyncState; token: string }>("joinRoom", {
            deckId,
            role,
            slides: slides?.map((s) => ({ id: s.id, label: s.label })),
          });
          if (stopped) return;
          joinedRef.current = true;
          setState(data.state);
          setRoomToken(data.token);
          setError(null);
          setConnected(serverStatusRef.current?.status === "running");
        } catch (e) {
          if (stopped) return;
          setError(bridgeError(e));
        }
      };

      join();

      // rooms live in the Java process independent of the LAN server — join
      // works even while stopped, but the initial server snapshot is still
      // needed to know whether phones can actually connect
      call<DesktopServerStatus>("getServerStatus")
        .then((st) => {
          if (!stopped && st && !serverStatusRef.current) applyServerStatus(st);
        })
        .catch(() => {
          /* events will deliver the status */
        });

      const unsub = subscribe((ev) => {
        if (stopped) return;
        if (ev.type === "server-status") {
          applyServerStatus({
            status: ev.status,
            port: ev.port,
            addresses: ev.addresses ?? [],
            selectedAddress: ev.selectedAddress ?? null,
            error: ev.error ?? null,
          });
          return;
        }
        if (ev.type === "server-log") return; // consumed by the QR panel, not the room
        if (ev.type === "download") return; // consumed by useDownloadFeedback
        if (ev.deckId !== deckId) return;
        if (ev.type === "sync-state") setState(ev.state);
        else if (ev.type === "sync-presence") setRemotes(ev.remotes);
        else if (ev.type === "sync-token") setRoomToken(ev.token);
      });

      stop = () => {
        stopped = true;
        unsub();
        joinedRef.current = false;
        serverStatusRef.current = null;
        transportRef.current = null;
        setTransport(null);
        setServerStatus(null);
        setConnected(false);
        setState(null);
        setRemotes(0);
        setRoomToken(null);
      };
    };

    if (isDesktopBridgeAvailable()) {
      getBridgeInfo().then(info => {
        if (cancelled) return;
        if (info?.trusted) startDesktop();
        else setUnavailable(true);
      }).catch(() => { if (!cancelled) setUnavailable(true); });
    } else {
      setUnavailable(true);
    }

    return () => {
      cancelled = true;
      stop?.();
    };
    // re-join when slide list identity changes (after add/delete/reorder)
  }, [deckId, role, slides?.map((s) => s.id).join(",")]);

  const sendSlide = useCallback((slideId: string, step?: number) => {
    if (transportRef.current === "desktop") {
      const id = deckIdRef.current;
      if (!id || !joinedRef.current) return;
      call("setSlide", { deckId: id, slideId, step }).catch((e) => setError(bridgeError(e)));
      return;
    }
  }, []);

  const sendNav = useCallback((dir: "next" | "prev") => {
    if (transportRef.current === "desktop") {
      const id = deckIdRef.current;
      if (!id || !joinedRef.current) return;
      call("nav", { deckId: id, dir }).catch((e) => setError(bridgeError(e)));
      return;
    }
  }, []);

  const sendUi = useCallback((ui: { qr?: boolean; overview?: boolean }) => {
    if (transportRef.current === "desktop") {
      const id = deckIdRef.current;
      if (!id || !joinedRef.current) return;
      call("setUi", { deckId: id, ...ui }).catch((e) => setError(bridgeError(e)));
      return;
    }
  }, []);

  const reportSteps = useCallback((slideId: string, steps: number) => {
    if (transportRef.current === "desktop") {
      const id = deckIdRef.current;
      if (!id || !joinedRef.current) return;
      call("reportSteps", { deckId: id, slideId, steps }).catch((e) => setError(bridgeError(e)));
      return;
    }
  }, []);

  const syncDeck = useCallback((slideList: Array<{ id: string; label: string }>) => {
    if (transportRef.current === "desktop") {
      const id = deckIdRef.current;
      if (!id || !joinedRef.current) return;
      call("syncDeck", { deckId: id, slides: slideList.map(({ id: sid, label }) => ({ id: sid, label })) })
        .catch((e) => setError(bridgeError(e)));
      return;
    }
  }, []);

  const setNotes = useCallback((slideId: string, note: string) => {
    if (transportRef.current !== "desktop") return;
    const id = deckIdRef.current;
    if (!id || !joinedRef.current) return;
    call("setNotes", { deckId: id, slideId, note }).catch((e) => setError(bridgeError(e)));
  }, []);

  return {
    connected,
    state,
    token: roomToken,
    remotes,
    error,
    unavailable: transport === "desktop"
      ? serverStatus !== null && serverStatus.status !== "running"
      : unavailable,
    transport,
    serverStatus,
    sendSlide,
    sendNav,
    sendUi,
    reportSteps,
    syncDeck,
    setNotes,
  };
}
