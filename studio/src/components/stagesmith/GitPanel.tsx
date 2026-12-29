"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { GitBranch, LoaderCircle, RefreshCw, Upload } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api } from "@/lib/stagesmith/client";
import type { DesktopGitStatus } from "@/lib/stagesmith/desktop-fs";
import { useToast } from "@/hooks/use-toast";

/**
 * Toolbar git button for the editor — desktop app only.
 *
 * Shown ONLY when the deck folder itself is a git repository checked out on
 * `main` (`api.gitStatus` answers `{connected:false}` for browser and server
 * decks without a request, and for desktop decks that are not a repository).
 *
 * It indicates ONE thing: a green dot when the working tree is clean, an
 * amber dot when the folder has modified or untracked files. Clicking opens
 * a small confirm with one action, "Commit & push": pending edits are saved,
 * the desktop app runs add / commit / push with a message it generates
 * itself ("chasse: update <date time>" — never editable here), and the
 * outcome is a toast.
 */

export const GitPanel = memo(function GitPanel({
  deckId,
  version,
  flushSave,
}: {
  deckId: string;
  /** deck signature — a save moved it, so the status is refreshed */
  version: string;
  /** write pending editor buffers before committing */
  flushSave: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [status, setStatus] = useState<DesktopGitStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const s = await api.gitStatus(deckId);
      if (aliveRef.current) setStatus(s);
    } catch {
      if (aliveRef.current) setStatus((prev) => prev ?? { connected: false });
    } finally {
      if (aliveRef.current) setChecking(false);
    }
  }, [deckId]);

  // detect once on open, then after every save (debounced — saves come in bursts)
  useEffect(() => {
    const t = setTimeout(() => void refresh(), status ? 1200 : 0);
    return () => clearTimeout(t);
  }, [deckId, version]);

  // the popover shows live data: re-read when it opens
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const publish = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      await flushSave();
      const r = await api.gitPublish(deckId);
      if (!aliveRef.current) return;
      if (r.ok) {
        toast({ title: "Pushed to origin/main", description: r.commit ?? "Nothing new to commit — the remote is up to date." });
        setOpen(false);
      } else {
        toast({ title: r.committed ? "Committed, but not pushed" : "Not pushed", description: r.error, variant: "destructive" });
      }
    } catch (e) {
      if (!aliveRef.current) return;
      toast({ title: "Git request failed", description: (e as Error).message || "unknown error", variant: "destructive" });
    } finally {
      if (aliveRef.current) {
        setBusy(false);
        void refresh();
      }
    }
  }, [busy, deckId, flushSave, refresh, toast]);

  if (!status?.connected) return null; // not a repository on main → no button

  const dirty = Boolean(status.dirty);
  const state = dirty ? "Local changes not committed yet" : "Working tree clean";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className={`ss-btn ss-git-btn ${dirty ? "is-dirty" : "is-clean"}`}
          title={`Git · main — ${state}. Click to commit & push.`}
          aria-label={`Git — ${state}`}
        >
          <GitBranch size={15} />
          main
          <span className="ss-git-dot" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="ss-git-pop" aria-busy={checking}>
        <div className="ss-git-head">
          <span className={`ss-git-state ${dirty ? "warn" : "ok"}`}>
            <span className="ss-git-dot" aria-hidden /> {state}
          </span>
          <span style={{ flex: 1 }} />
          <button className="ss-btn ss-btn-icon" style={{ width: 26, height: 24 }} onClick={() => void refresh()} title="Refresh status" disabled={checking}>
            <RefreshCw size={12} className={checking ? "ss-spin" : undefined} />
          </button>
        </div>
        <div className="ss-git-action">
          <button className="ss-btn ss-btn-acc" onClick={() => void publish()} disabled={busy} title="Save, commit the deck folder and push to origin/main">
            {busy ? <LoaderCircle size={14} className="ss-spin" /> : <Upload size={14} />} {busy ? "Pushing…" : "Commit & push"}
          </button>
          <span className="ss-git-msg">Message: chasse: update &lt;date time&gt; (automatic)</span>
        </div>
      </PopoverContent>
    </Popover>
  );
});
