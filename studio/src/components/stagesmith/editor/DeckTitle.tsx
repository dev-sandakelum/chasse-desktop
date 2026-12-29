import { useRef, useState } from "react";
import { Pencil } from "lucide-react";

/** Keep the draft separate so blur can compare it to the persisted title. */
export function DeckTitle({ title, rename }: { title: string; rename: (title: string) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cancel = useRef(false);
  return (
    <label className="ss-deck-title" title="Rename deck">
      <input
        aria-label="Deck title"
        value={draft ?? title}
        readOnly={saving}
        spellCheck={false}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") cancel.current = true;
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        onBlur={async () => {
          if (saving) return;
          const next = draft?.trim() || "Untitled deck";
          if (!cancel.current && draft !== null && next !== title) {
            setDraft(next);
            setSaving(true);
            try { await rename(next); } finally { setSaving(false); }
          }
          cancel.current = false;
          setDraft(null);
        }}
      />
      <Pencil size={12} aria-hidden />
    </label>
  );
}
