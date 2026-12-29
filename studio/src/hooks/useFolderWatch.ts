import { useEffect, useState, type RefObject } from "react";
import { api } from "@/lib/stagesmith/client";
import { pollDelay } from "@/lib/stagesmith/compiler/timing.mjs";
import { isExternalSignature } from "@/lib/stagesmith/save-safety";

/** One outstanding poll, including the stability check and file refresh. */
export function useFolderWatch(
  deckId: string, enabled: boolean, version: RefObject<string>,
  refresh: (signature: string) => Promise<void>,
) {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let busy = false;
    let pending = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const active = () => !disposed && !document.hidden;
    async function poll() {
      if (!active()) return;
      if (busy) { pending = true; return; }
      clearTimeout(timer);
      busy = true;
      try {
        const sig = await api.poll(deckId);
        if (!active()) return;
        if (isExternalSignature(sig, version.current)) {
          await new Promise(resolve => setTimeout(resolve, 400));
          if (!active()) return;
          const stable = await api.poll(deckId);
          if (active() && stable === sig && isExternalSignature(stable, version.current)) await refresh(stable);
        }
        failures = 0;
        if (!disposed) setOffline(false);
      } catch (error) {
        if (++failures === 1) console.warn("[folder-poll] refresh failed", error);
        if (!disposed && failures >= 2) setOffline(true);
      } finally {
        busy = false;
        if (active()) {
          const delay = pending ? 100 : pollDelay(failures);
          pending = false;
          timer = setTimeout(poll, delay);
        }
      }
    }
    function resume() {
      clearTimeout(timer);
      if (active()) timer = setTimeout(poll, pollDelay(0));
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [deckId, enabled, version, refresh]);
  return offline;
}
