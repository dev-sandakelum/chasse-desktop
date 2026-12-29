"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowUp,
  Check,
  Download,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Home,
  MonitorSmartphone,
  RefreshCw,
} from "lucide-react";
import { slugify } from "@/lib/stagesmith/browser-store";
import { desktopFsStatus } from "@/lib/stagesmith/desktop-store";
import { starterDeckFiles } from "@/lib/stagesmith/templates";
import {
  createDeviceProject,
  downloadStarterZip,
  supportsDeviceFolders,
} from "@/lib/stagesmith/device";
import type { SsNav } from "./shared";
import { PromptDialog } from "./PromptDialog";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";


type LocationMode = "device" | "zip" | "desktop";

export function NewProjectDialog({
  open,
  onOpenChange,
  nav,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  nav: SsNav;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("stagelink");
  const [mode, setMode] = useState<LocationMode>("device");
  const [deviceSupported, setDeviceSupported] = useState(false);
  const [pickedFolder, setPickedFolder] = useState<string | null>(null);
  const [desktopPath, setDesktopPath] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDeviceSupported(supportsDeviceFolders());
    desktopFsStatus().then((s) => {
      if (s.available && s.configured && s.valid) {
        setDesktopPath(s.path);
        setMode("desktop");
      } else {
        setDesktopPath(null);
        setMode(supportsDeviceFolders() ? "device" : "zip");
      }
    });
  }, [open]);

  const projectName = name.trim() || "stagelink";
  const files = useMemo(() => starterDeckFiles(projectName), [projectName]);

  const target = useMemo(() => {
    if (mode === "desktop") return desktopPath ? `${desktopPath}/${projectName}` : "…the desktop app's decks folder";
    if (mode === "device") return pickedFolder ? `${pickedFolder}/${projectName}` : "…pick a folder on your device";
    return `${projectName}.smdeck (download)`;
  }, [mode, projectName, pickedFolder, desktopPath]);

  /* ---------------- create: Chassé desktop folder (fs bridge) ---------------- */
  const createOnDesktop = async () => {
    setCreating(true);
    setError(null);
    try {
      const { createDeck } = await import("@/lib/stagesmith/desktop-store");
      const { deck, deckId } = await createDeck(projectName, files);
      toast({
        title: `Project “${deck.title}” created`,
        description: `Written to the Chassé Studio decks folder${desktopPath ? ` (${desktopPath})` : ""} — it stays there across restarts.`,
      });
      onOpenChange(false);
      nav.deck(deckId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  /* ---------------- create: device folder ---------------- */
  const createOnDevice = async () => {
    setCreating(true);
    setError(null);
    try {
      const { deckId, folderName } = await createDeviceProject(slugify(projectName, "project"), projectName, files);
      toast({
        title: `Project “${projectName}” created on your device`,
        description: `Written to the “${folderName}” folder you picked — and kept in this browser so it stays editable.`,
      });
      onOpenChange(false);
      nav.deck(deckId);
    } catch (e) {
      const msg = (e as Error).message;
      if (!/AbortError|No folder picked/i.test(msg)) setError(msg);
    } finally {
      setCreating(false);
    }
  };

  const structure = [
    "deck.json",
    "theme.css",
    "slides/  (title + end to start)",
    "bg/  (common.tsx grid)",
    "overlay/  (common.tsx marks)",
    "notes/",
    "assets/",
  ];

  const create = () => {
    if (mode === "desktop") return createOnDesktop();
    if (mode === "device") return createOnDevice();
    return downloadZip();
  };

  const downloadZip = async () => {
    setCreating(true);
    try {
      await downloadStarterZip(projectName, files);
      toast({
        title: `“${projectName}.smdeck” downloaded`,
        description: "Unzip it anywhere, or load it back via File → Load .smdeck…",
      });
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        style={{ background: "var(--ss-pop)", borderColor: "var(--ss-line)", color: "var(--ss-ink)", maxWidth: 640 }}
      >
        <DialogHeader>
          <DialogTitle style={{ color: "var(--ss-ink)", font: "700 17px var(--ss-fd)" }}>New project</DialogTitle>
          <DialogDescription className="sr-only">
            Choose a name and save the project to a local folder or a .smdeck archive.
          </DialogDescription>
        </DialogHeader>

        <div style={{ display: "grid", gap: 14, padding: "2px 0 6px" }}>
          {/* name */}
          <div>
            <div className="ss-label" style={{ marginBottom: 6 }}>Project name</div>
            <input
              className="ss-input"
              style={{ width: "100%" }}
              autoFocus
              value={name}
              placeholder="stagelink"
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          {/* location mode picker */}
          <div>
            <div className="ss-label" style={{ marginBottom: 6 }}>Location — where should the project live?</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {desktopPath && (
                <ModeChip
                  active={mode === "desktop"}
                  onClick={() => setMode("desktop")}
                  icon={<MonitorSmartphone size={13} />}
                  label="Chassé app folder"
                  title={`The Chassé Studio desktop app owns this folder (${desktopPath}) — no permission to renew, ever`}
                />
              )}
              {deviceSupported && !desktopPath && (
                <ModeChip
                  active={mode === "device"}
                  onClick={() => setMode("device")}
                  icon={<MonitorSmartphone size={13} />}
                  label="My device"
                  title="Pick a folder on your computer — the browser asks for permission and the project is written there"
                />
              )}
              <ModeChip
                active={mode === "zip"}
                onClick={() => setMode("zip")}
                icon={<Download size={13} />}
                label="Download .zip"
                title="Download the project folder as a .smdeck archive"
              />
            </div>
          </div>

          {/* desktop mode info */}
          {mode === "desktop" && (
            <div style={{ font: "400 12px/1.6 var(--ss-sans)", color: "var(--ss-mut)" }}>
              The Chassé Studio desktop app writes the project into the decks folder it owns
              {desktopPath ? (
                <>
                  {" — "}
                  <code style={{ font: "500 11px var(--ss-mono)", color: "var(--ss-ink2)" }}>{desktopPath}</code>
                </>
              ) : null}
              . The choice is remembered by the app itself: no permission prompts, nothing to renew after a restart,
              and every deck stays a plain folder you can open anywhere.
            </div>
          )}

          {/* device folder picker */}
          {mode === "device" && (
            <div>
              {deviceSupported ? (
                <>
                  <button
                    className="ss-btn ss-btn-acc"
                    style={{ width: "100%", height: 40, justifyContent: "center", gap: 8 }}
                    disabled={creating}
                    onClick={async () => {
                      // picking IS the create action — the browser permission
                      // prompt must come from this user gesture
                      await createOnDevice();
                    }}
                  >
                    <FolderOpen size={15} />
                    {creating ? "Creating…" : pickedFolder ? `Picked “${pickedFolder}” — choose again` : "Choose a folder on my device…"}
                  </button>
                  <div style={{ font: "400 12px var(--ss-sans)", color: "var(--ss-mut)", marginTop: 7 }}>
                    Your browser will ask for permission to write the folder you pick. The project is
                    created there (deck.json, theme.css, slides/, bg/, overlay/, notes/, assets/) and
                    every edit is saved back to it while this tab has access.
                  </div>
                </>
              ) : (
                <div style={{ font: "400 12px var(--ss-sans)", color: "var(--ss-mut)" }}>
                  This browser can’t pick device folders (Chromium browsers support it — Chrome, Edge, Opera, Brave).
                  Use the .zip download instead, or open this studio in a Chromium browser.
                </div>
              )}
            </div>
          )}


          {/* zip mode */}
          {mode === "zip" && (
            <div style={{ font: "400 12px/1.6 var(--ss-sans)", color: "var(--ss-mut)" }}>
              Downloads <b style={{ color: "var(--ss-ink)" }}>{projectName}.smdeck</b> — a zip with the full
              project structure (deck.json, theme.css, slides/, bg/, overlay/, notes/, assets/).
              Unzip it anywhere on your device, or load it straight back via <b>File → Load .smdeck…</b>
            </div>
          )}

          {/* structure preview */}
          <div>
            <div className="ss-label" style={{ marginBottom: 6 }}>Folder structure to create</div>
            <div
              style={{
                border: "1px dashed var(--ss-line-strong)",
                borderRadius: 10,
                padding: "10px 14px",
                font: "400 12px/1.75 var(--ss-mono)",
                color: "var(--ss-mut)",
                overflowX: "auto",
              }}
            >
              <span style={{ color: "var(--ss-ink)" }}>{target}</span>
              {structure.map((s, i) => (
                <div key={s} style={{ paddingLeft: 14 }}>
                  <span style={{ opacity: 0.6 }}>{i === structure.length - 1 ? "└─ " : "├─ "}</span>
                  {s}
                </div>
              ))}
            </div>
          </div>
        </div>

        {error && <div role="alert" style={{ color: "var(--ss-err)" }}>{error}</div>}
        <DialogFooter>
          {mode !== "device" && mode !== "desktop" && (
            <button className="ss-btn ss-btn-acc" disabled={creating} onClick={create}>
              {creating ? <Check size={15} /> : mode === "zip" ? <Download size={15} /> : <FolderPlus size={15} />}
              {creating ? "Working…" : mode === "zip" ? "Download project" : "Create project"}
            </button>
          )}
          {mode === "desktop" && (
            <button className="ss-btn ss-btn-acc" disabled={creating} onClick={create}>
              {creating ? <Check size={15} /> : <MonitorSmartphone size={15} />}
              {creating ? "Working…" : "Create project"}
            </button>
          )}
          {mode === "device" && (
            <span style={{ font: "400 11.5px var(--ss-sans)", color: "var(--ss-mut)" }}>
              The folder picker creates the project in one step.
            </span>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModeChip({
  active,
  onClick,
  icon,
  label,
  title,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  title: string;
}) {
  return (
    <button
      className="ss-btn"
      title={title}
      onClick={onClick}
      style={{
        height: 30,
        padding: "0 12px",
        gap: 6,
        flex: "none",
        font: "500 12px var(--ss-fb)",
        border: active ? "1px solid var(--ss-acc)" : "1px solid var(--ss-line)",
        color: active ? "var(--ss-ink)" : "var(--ss-mut)",
        background: active ? "var(--ss-hov)" : "transparent",
      }}
    >
      {icon}
      {label}
    </button>
  );
}
