import { useEffect, useRef, useState } from "react";
import { setLiveCompileOverrides } from "@/lib/stagesmith/client";
import { previewDelay } from "@/lib/stagesmith/compiler/timing.mjs";

/** Edits are immediately available on slide switch. Only the preview tick is
 * coalesced. Saving and recovery use the unthrottled editor buffers. */
export function useStudioPreview(deckId: string, buffers: Record<string, string>) {
  const [revision, setRevision] = useState(0);
  const started = useRef<number | null>(null);
  useEffect(() => {
    setLiveCompileOverrides(deckId, buffers);
    const now = performance.now();
    started.current ??= now;
    const timer = setTimeout(() => {
      started.current = null;
      setRevision(n => n + 1);
    }, previewDelay(now - started.current));
    return () => clearTimeout(timer);
  }, [deckId, buffers]);
  return revision;
}
