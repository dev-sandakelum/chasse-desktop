"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Source, ThemeMode } from "@/lib/stagesmith/types";
import { useSlideThumbnail, type ThumbRequest } from "@/lib/stagesmith/thumbnails";
import { StageFrame } from "./StageFrame";

/**
 * Slide thumbnail (filmstrip items, library covers, Present overview).
 *
 * Raster-first: the picture comes from the thumbnail pipeline
 * (`lib/stagesmith/thumbnails.ts`) — a cached WebP captured by ONE hidden
 * runtime frame, keyed by the slide's compiled output. That keeps every
 * thumbnail as cheap as an <img>: no per-thumbnail iframe, no per-thumbnail
 * React tree, no per-thumbnail module imports. Thumbnails still track every
 * change (edits, undo/redo, theme, bg) because the key is content-derived
 * and the pipeline re-captures on a miss; while the new picture is being
 * made the previous one stays on screen (no shimmer flash).
 *
 * Fallback: if the pipeline cannot capture in this environment (status
 * "failed"), the thumbnail renders the live sandboxed StageFrame exactly as
 * before — same look, just the old cost.
 *
 * `slideBg` / `slideOverlay` carry the slide's OWN layer overrides — without
 * them a slide with its own (TSX or image) background renders the deck
 * default in every thumbnail instead of what the slide actually shows.
 */
export const LiveThumb = memo(function LiveThumb(props: {
  deckId: string;
  slideId: string | null;
  /** per-slide theme override (slide.theme) */
  slideTheme?: ThemeMode;
  deckDefaultMode: ThemeMode;
  deckBg?: Source;
  deckOverlay?: Source;
  /** the slide's OWN background override (falls back to deckBg) */
  slideBg?: Source;
  /** the slide's OWN overlay override (falls back to deckOverlay) */
  slideOverlay?: Source;
  themeCss: string;
  /** deck signature — bump re-resolves modules */
  version: string | number;
  compileVersion?: string | number;
  className?: string;
  onError?: (message: string) => void;
  loadPriority?: "selected" | "normal" | "background";
}) {
  const {
    deckId, slideId, slideTheme, deckDefaultMode, deckBg, deckOverlay, slideBg, slideOverlay,
    themeCss, version, compileVersion, className, onError, loadPriority,
  } = props;
  const mode = slideTheme ?? deckDefaultMode;

  // visibility drives capture priority only (never mounting): offscreen
  // thumbnails are still produced, after the ones the user can see
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => setInView(entries.some((e) => e.isIntersecting)), { rootMargin: "120px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const req = useMemo<ThumbRequest | null>(
    () =>
      slideId && themeCss
        ? { deckId, slideId, mode, themeCss, version, compileVersion, deckBg, deckOverlay, slideBg, slideOverlay }
        : null,
    [deckId, slideId, mode, themeCss, version, compileVersion, deckBg, deckOverlay, slideBg, slideOverlay],
  );
  const priority = loadPriority === "selected" ? "selected" : inView ? "visible" : "background";
  const view = useSlideThumbnail(req, priority, onError);

  if (!slideId || !themeCss) {
    return <span className="ss-shimmer" aria-hidden />;
  }

  return (
    <div ref={boxRef} className={className} style={{ position: "absolute", inset: 0 }}>
      {view.status === "failed" ? (
        <StageFrame
          deckId={deckId}
          slide={{
            id: slideId,
            label: "",
            ...(slideTheme ? { theme: slideTheme } : {}),
            ...(slideBg !== undefined ? { bg: slideBg } : {}),
            ...(slideOverlay !== undefined ? { overlay: slideOverlay } : {}),
          }}
          deckBg={deckBg}
          deckOverlay={deckOverlay}
          themeCss={themeCss}
          mode={mode}
          staticMode
          thumbnail
          loadPriority={loadPriority}
          version={version}
          compileVersion={compileVersion}
          onRuntimeError={(err) => onError?.(err.message)}
        />
      ) : view.url ? (
        <img
          className="ss-thumb-img"
          src={view.url}
          alt=""
          draggable={false}
          decoding="async"
          style={view.stale && view.status !== "ready" ? { opacity: 0.85 } : undefined}
        />
      ) : (
        <span className="ss-shimmer" aria-hidden />
      )}
    </div>
  );
});
