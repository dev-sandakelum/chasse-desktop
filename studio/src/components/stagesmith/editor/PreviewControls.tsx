import { ChevronLeft, ChevronRight, Leaf, Maximize2, Minimize2 } from "lucide-react";
import { useEffect, useState } from "react";

const KEY = "ss-preview-effects";

export function usePreviewPower() {
  const [eco, setEco] = useState(true);
  useEffect(() => {
    try { setEco(localStorage.getItem(KEY) !== "live"); } catch { /* storage unavailable */ }
  }, []);
  function toggle() {
    try { localStorage.setItem(KEY, eco ? "live" : "eco"); } catch { /* session only */ }
    setEco(!eco);
  }
  return { eco, toggle };
}

export function PreviewControls({ index, count, move, eco, toggle, focus, toggleFocus }: {
  index: number; count: number; move: (delta: number) => void;
  eco: boolean; toggle: () => void; focus: boolean; toggleFocus: () => void;
}) {
  return (
    <div className="ss-preview-controls">
      <button className="ss-effect-toggle" aria-label="Eco preview" aria-pressed={eco} onClick={toggle}
        title={eco ? "Decorative effects paused in editor. Click for live motion." : "Pause decorative effects in the editor"}>
        <Leaf size={15} /><span>{eco ? "Eco" : "Live"}</span>
      </button>
      <span className="ss-divider" />
      <button title="Previous slide" aria-label="Previous slide" disabled={index <= 0} onClick={() => move(-1)}><ChevronLeft size={16} /></button>
      <span className="ss-preview-count" aria-live="polite">{index + 1} / {count}</span>
      <button title="Next slide" aria-label="Next slide" disabled={index < 0 || index >= count - 1} onClick={() => move(1)}><ChevronRight size={16} /></button>
      <button title={focus ? "Exit focus mode (Esc)" : "Focus preview"} aria-label="Focus preview" aria-pressed={focus} onClick={toggleFocus}>
        {focus ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </button>
    </div>
  );
}
