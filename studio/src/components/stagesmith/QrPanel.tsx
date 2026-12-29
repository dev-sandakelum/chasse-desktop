"use client";

import QRCode from "qrcode";

function useQr(url: string | null) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true;
    setSrc("");
    if (url) QRCode.toDataURL(url, { width: 440, margin: 1 }).then(data => {
      if (active) setSrc(data);
    }).catch(() => {});
    return () => { active = false; };
  }, [url]);
  return src;
}

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  Copy,
  Download,
  LoaderCircle,
  MonitorSmartphone,
  Play,
  QrCode,
  RefreshCw,
  RotateCw,
  ScrollText,
  ShieldCheck,
  Smartphone,
  Square,
  TriangleAlert,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { copyText } from "./shared";
import { useToast } from "@/hooks/use-toast";
import { useDesktopServer } from "@/hooks/useDesktopServer";

/** desktop app download page (releases) */
const DESKTOP_APP_URL = "https://github.com/dev-sandakelum/chasse-studio-desktop/releases";

type Tone = "ok" | "warn" | "err" | "off";

export function QrPanel({
  deckId,
  token,
  remotes,
  onClose,
  absolute,
  connected = true,
  unavailable = false,
}: {
  deckId: string;
  token: string | null;
  remotes: number;
  onClose: () => void;
  absolute?: boolean;
  /** is the sync transport connected? (from useSync) — QR only when true */
  connected?: boolean;
  /** sync impossible for this deployment (hosted) — show the desktop-app card */
  unavailable?: boolean;
}) {
  const { toast } = useToast();
  const desktop = useDesktopServer();
  const [logOpen, setLogOpen] = useState(false);
  const logRef = useRef<HTMLDivElement | null>(null);

  // no QR (and no remote link) when the sync service can't exist / isn't up
  const blocked = unavailable || connected === false;

  // Esc closes (the close button advertises it; PresentView also handles it —
  // closing twice is harmless)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* ---- desktop (ready mode) derived values ---- */
  const st = desktop.status;
  const running = st?.status === "running";
  const starting = st?.status === "starting";
  const host = st?.selectedAddress ?? "0.0.0.0";
  const desktopRemoteUrl = useMemo(() => {
    if (!st) return null;
    return `http://${st.selectedAddress ?? "0.0.0.0"}:${st.port}/remote?deck=${encodeURIComponent(deckId)}&t=${token ?? ""}`;
  }, [st, deckId, token]);
  const desktopQrSrc = useQr(desktopRemoteUrl);
  const selectedAddr = st?.addresses.find((a) => a.address === st.selectedAddress) ?? null;
  const selectedIsVirtual = selectedAddr?.virtual === true;
  const desktopHasQr = running && Boolean(token) && Boolean(desktopRemoteUrl);

  // auto-scroll the log tail when it's open
  useEffect(() => {
    if (logOpen && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [desktop.logs, logOpen]);

  const copyRemoteUrl = async (url: string) => {
    const ok = await copyText(url);
    toast(ok ? { title: "Remote URL copied" } : { title: "Clipboard blocked", variant: "destructive" });
  };

  /* ---- header status pill ---- */
  const pill: { tone: Tone; label: string; pulse?: boolean } = (() => {
    if (desktop.mode === "ready") {
      if (!st) return { tone: "off", label: "Checking" };
      if (st.status === "running") return { tone: "ok", label: "Running" };
      if (st.status === "starting") return { tone: "warn", label: "Starting", pulse: true };
      if (st.status === "error") return { tone: "err", label: "Error" };
      return { tone: "off", label: "Stopped" };
    }
    if (desktop.mode === "checking") return { tone: "warn", label: "Connecting", pulse: true };
    if (desktop.mode === "untrusted") return { tone: "err", label: "Not trusted" };
    return { tone: "off", label: "Unavailable" };
  })();

  const subtitle = "Desktop app · local Wi-Fi server";

  const wide = desktop.mode === "ready";

  return (
    <div className="ss-qr-backdrop" style={absolute ? { position: "fixed" } : undefined} onClick={onClose}>
      <div
        className={`ss-qr-card${wide ? " ss-qr-card--wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ss-qr-title"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ============================ header ============================ */}
        <header className="ss-qr-head">
          <div className="ss-qr-head-ic" aria-hidden>
            <Smartphone size={16} />
          </div>
          <div className="ss-qr-head-text">
            <div className="ss-qr-title" id="ss-qr-title">
              Phone remote
            </div>
            <div className="ss-qr-sub">{subtitle}</div>
          </div>
          <span className={`ss-qr-pill is-${pill.tone}${pill.pulse ? " is-pulse" : ""}`}>
            <span className="ss-qr-pill-dot" />
            {pill.label}
          </span>
          <button className="ss-btn ss-btn-icon ss-qr-close" onClick={onClose} title="Close (Esc)" aria-label="Close">
            <X size={14} />
          </button>
        </header>

        {/* ============================ desktop app — trusted ============================ */}
        {desktop.mode === "ready" && (
          <>
            <div className="ss-qr-body ss-qr-body--split">
              {/* ---- join code column ---- */}
              <div className="ss-qr-col ss-qr-col--code">
                {desktopHasQr ? (
                  <div className="ss-qr-tile">
                    <img src={desktopQrSrc} alt="Remote join QR code" />
                  </div>
                ) : st?.status === "error" ? (
                  <QrEmpty icon={<TriangleAlert size={22} />} tone="err" title="Server couldn't start" />
                ) : starting ? (
                  <QrEmpty icon={<LoaderCircle size={22} className="ss-spin" />} title="Starting the server…" />
                ) : running ? (
                  <QrEmpty
                    icon={<LoaderCircle size={22} className="ss-spin" />}
                    title="Waiting for the deck session"
                    hint="Open the deck or start presenting — it starts automatically."
                  />
                ) : (
                  <QrEmpty
                    icon={<QrCode size={22} />}
                    title="No join code yet"
                    hint="Start the server to get a QR code and link."
                  />
                )}

                {desktopHasQr && desktopRemoteUrl ? (
                  <UrlRow url={desktopRemoteUrl} onCopy={() => void copyRemoteUrl(desktopRemoteUrl)} />
                ) : null}

                <Phones remotes={remotes} />
              </div>

              {/* ---- controls column ---- */}
              <div className="ss-qr-col ss-qr-col--ctl">
                <section className="ss-qr-sec">
                  <div className="ss-label">Server</div>
                  {st?.status === "error" ? (
                    <>
                      <div className="ss-qr-alert" role="alert">
                        <TriangleAlert size={13} />
                        <span>{st.error || "The server could not be started."}</span>
                      </div>
                      <button className="ss-btn ss-btn-acc ss-qr-action" disabled={desktop.busy} onClick={() => void desktop.start()}>
                        <RotateCw size={13} /> Try again
                      </button>
                    </>
                  ) : running || starting ? (
                    <>
                      <div className="ss-qr-line">
                        <span className="ss-qr-line-k">{running ? "Listening on" : "Binding"}</span>
                        <span className="ss-qr-line-v">
                          {host}:{st?.port}
                        </span>
                      </div>
                      <div className="ss-qr-actions">
                        <button className="ss-btn ss-qr-action" disabled={desktop.busy || starting} onClick={() => void desktop.restart()}>
                          <RotateCw size={13} /> Restart
                        </button>
                        <button className="ss-btn ss-qr-action" disabled={desktop.busy || starting} onClick={() => void desktop.stop()}>
                          <Square size={12} /> Stop
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="ss-qr-note">
                        Runs only on this machine while the desktop app is open. Phones connect over your local
                        network, never through the internet.
                      </p>
                      <button className="ss-btn ss-btn-acc ss-qr-action" disabled={desktop.busy || !st} onClick={() => void desktop.start()}>
                        {desktop.busy ? <LoaderCircle size={13} className="ss-spin" /> : <Play size={13} />} Start server
                      </button>
                    </>
                  )}
                </section>

                {st && st.addresses.length > 0 && (
                  <section className="ss-qr-sec">
                    <div className="ss-label">Network</div>
                    <div className="ss-qr-ifaces" role="radiogroup" aria-label="Network interface">
                      {st.addresses.map((a) => {
                        const active = a.address === st.selectedAddress;
                        return (
                          <button
                            key={a.address}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`ss-qr-iface${active ? " is-on" : ""}${a.virtual ? " is-virtual" : ""}`}
                            disabled={desktop.busy || st.addresses.length === 1}
                            title={a.virtual ? "Virtual adapter — usually can't reach a phone" : undefined}
                            onClick={() => void desktop.selectAddress(a.address)}
                          >
                            <span className="ss-qr-radio" />
                            <span className="ss-qr-iface-addr">{a.address}</span>
                            <span className="ss-qr-iface-name">{a.display ?? a.iface}</span>
                            {a.virtual ? <span className="ss-qr-tag">virtual</span> : null}
                          </button>
                        );
                      })}
                    </div>
                    {selectedIsVirtual ? (
                      <p className="ss-qr-note is-warn">
                        A virtual adapter rarely reaches a phone — pick your Wi-Fi or Ethernet interface.
                      </p>
                    ) : null}
                  </section>
                )}

                <section className="ss-qr-sec">
                  <div className="ss-label">Tips</div>
                  <ul className="ss-qr-tips">
                    <li>
                      <Wifi size={13} />
                      <span>Phone and this computer must be on the same Wi-Fi or network.</span>
                    </li>
                    <li>
                      <MonitorSmartphone size={13} />
                      <span>Campus or guest Wi-Fi often blocks device-to-device traffic — try a phone hotspot.</span>
                    </li>
                    <li>
                      <ShieldCheck size={13} />
                      <span>If the firewall asks, allow inbound connections on port {st ? st.port : "…"}.</span>
                    </li>
                  </ul>
                </section>
              </div>
            </div>

            {/* ---- server log drawer ---- */}
            <div className={`ss-qr-foot${logOpen ? " is-open" : ""}`}>
              <button className="ss-qr-foot-btn" onClick={() => setLogOpen((o) => !o)} aria-expanded={logOpen}>
                <ScrollText size={13} />
                <span>Server log</span>
                {desktop.logs.length > 0 ? <span className="ss-qr-tag">{desktop.logs.length}</span> : null}
                <ChevronDown size={13} className="ss-qr-chev" />
              </button>
              {logOpen && (
                <div ref={logRef} className="ss-qr-log ss-scroll">
                  {desktop.logs.length === 0 ? (
                    <div className="ss-qr-log-empty">No server activity yet.</div>
                  ) : (
                    desktop.logs.slice(-80).map((l, i) => (
                      <div key={`${l.ts}-${i}`} className={`ss-qr-log-line is-${l.level}`} title={l.text}>
                        {l.text}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* ============================ desktop app — untrusted ============================ */}
        {desktop.mode === "untrusted" && (
          <div className="ss-qr-body">
            <div className="ss-qr-state">
              <div className="ss-qr-state-ic is-err">
                <MonitorSmartphone size={20} />
              </div>
              <div className="ss-qr-state-title">Restart the desktop app to reconnect to the local editor.</div>
              <dl className="ss-qr-kv">
                <dt>Expected</dt>
                <dd>{desktop.info?.appUrl || "—"}</dd>
                <dt>This page</dt>
                <dd>{typeof window !== "undefined" ? window.location.origin : ""}</dd>
              </dl>
            </div>
          </div>
        )}

        {/* ============================ bridge detection in progress ============================ */}
        {desktop.mode === "checking" && (
          <div className="ss-qr-body">
            <div className="ss-qr-state">
              <div className="ss-qr-state-ic">
                <LoaderCircle size={20} className="ss-spin" />
              </div>
              <div className="ss-qr-state-title">Connecting to the desktop app…</div>
            </div>
          </div>
        )}

        {desktop.mode === "absent" && (
          <div className="ss-qr-body">
            <div className="ss-qr-state">The phone remote needs the Java desktop bridge. Reopen Chassé Studio to reconnect.</div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- pieces */

/** the QR tile's empty state — same footprint as the code so nothing jumps */
function QrEmpty({ icon, title, hint, tone }: { icon: ReactNode; title: string; hint?: string; tone?: "err" }) {
  return (
    <div className={`ss-qr-tile is-empty${tone ? ` is-${tone}` : ""}`}>
      <div className="ss-qr-empty-ic">{icon}</div>
      <div className="ss-qr-empty-title">{title}</div>
      {hint ? <div className="ss-qr-empty-hint">{hint}</div> : null}
    </div>
  );
}

function UrlRow({ url, onCopy }: { url: string; onCopy: () => void }) {
  return (
    <div className="ss-qr-url">
      <span className="ss-qr-url-text" title={url}>
        {url}
      </span>
      <button className="ss-btn ss-btn-icon ss-qr-url-copy" title="Copy link" aria-label="Copy link" onClick={onCopy}>
        <Copy size={12} />
      </button>
    </div>
  );
}

function Phones({ remotes }: { remotes: number }) {
  return (
    <div className={`ss-qr-phones${remotes > 0 ? " is-on" : ""}`}>
      <span className="ss-qr-phones-dot" />
      {remotes > 0 ? `${remotes} phone${remotes > 1 ? "s" : ""} connected` : "No phones connected yet"}
    </div>
  );
}
