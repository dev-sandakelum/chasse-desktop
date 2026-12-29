"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { Annotation, Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { javascript } from "@codemirror/lang-javascript";
import { chasseDark, chasseLight } from "./chasseTheme";

/**
 * Lazy CodeMirror wrapper — the whole editor stack lives in its own chunk
 * (dynamically imported by CodePane), keeping the dashboard's first paint
 * light. The syntax palette is the Chassé studio theme (warm plum paper,
 * amber caret).
 *
 * ONE EditorView for the lifetime of the pane. Documents are identified by
 * `docKey` (the file path): switching slides parks the current EditorState —
 * undo history, selection, folds, scroll position — and swaps the parked
 * state of the new document back in with `view.setState`, instead of
 * tearing the editor down and rebuilding it (which also mixed the undo
 * histories of different files). A document opened for the first time
 * starts at the top with the cursor on line 1.
 *
 * Long lines scroll horizontally (no soft wrap); the pane gives the editor
 * its full height, so long files scroll inside `.cm-scroller`.
 */

export interface CmEditorProps {
  /** identity of the document (file path) — per key the editor keeps its
   *  own state: history, selection, folds, scroll */
  docKey: string;
  value: string;
  theme?: "dark" | "light";
  lang?: "tsx" | "plain";
  /** the buffer is still loading — typing is blocked until it arrives */
  readOnly?: boolean;
  pasteFormatExt?: unknown;
  onChange: (v: string) => void;
  onCreateEditor?: (view: EditorView) => void;
}

/** marks programmatic text syncs (buffer moved under the editor: undo/redo,
 *  format, recovery, slide switch) — never reported back through onChange */
const External = Annotation.define<boolean>();

let darkExt: Extension | null = null;
let lightExt: Extension | null = null;
function themeExt(theme: "dark" | "light"): Extension {
  if (theme === "light") return (lightExt ??= chasseLight());
  return (darkExt ??= chasseDark());
}

let tsxExt: Extension | null = null;
function langExt(lang: "tsx" | "plain"): Extension {
  if (lang !== "tsx") return [];
  return (tsxExt ??= javascript({ jsx: true, typescript: true }));
}

interface Parked {
  state: EditorState;
  scrollTop: number;
  scrollLeft: number;
}

export default function CmEditor({
  docKey,
  value,
  theme = "dark",
  lang = "tsx",
  readOnly = false,
  pasteFormatExt,
  onChange,
  onCreateEditor,
}: CmEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const parkedRef = useRef(new Map<string, Parked>());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const propsRef = useRef({ theme, lang, readOnly, pasteFormatExt, value });
  propsRef.current = { theme, lang, readOnly, pasteFormatExt, value };

  // per-instance compartments — every parked state carries them, so a
  // theme flip while a document is parked is applied when it comes back
  const comp = useRef({
    theme: new Compartment(),
    lang: new Compartment(),
    readOnly: new Compartment(),
    extra: new Compartment(),
  }).current;

  const configFor = (p: typeof propsRef.current) => [
    comp.theme.of(themeExt(p.theme)),
    comp.lang.of(langExt(p.lang)),
    comp.readOnly.of(EditorState.readOnly.of(p.readOnly)),
    comp.extra.of(p.pasteFormatExt ? [p.pasteFormatExt as Extension] : []),
  ];
  const reconfigureFor = (p: typeof propsRef.current) => [
    comp.theme.reconfigure(themeExt(p.theme)),
    comp.lang.reconfigure(langExt(p.lang)),
    comp.readOnly.reconfigure(EditorState.readOnly.of(p.readOnly)),
    comp.extra.reconfigure(p.pasteFormatExt ? [p.pasteFormatExt as Extension] : []),
  ];

  const makeState = (doc: string, p: typeof propsRef.current) =>
    EditorState.create({
      doc,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        bracketMatching(),
        closeBrackets(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          if (u.transactions.some((t) => t.annotation(External))) return;
          onChangeRef.current(u.state.doc.toString());
        }),
        ...configFor(p),
      ],
    });

  // mount once
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({ state: makeState(propsRef.current.value, propsRef.current), parent: host });
    viewRef.current = view;
    activeKeyRef.current = docKey;
    onCreateEditor?.(view);
    return () => {
      view.destroy();
      viewRef.current = null;
      activeKeyRef.current = null;
    };

  }, []);

  // document swap — park the outgoing state, restore (or create) the incoming one
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const prevKey = activeKeyRef.current;
    if (prevKey === docKey) return;
    if (prevKey !== null) {
      parkedRef.current.set(prevKey, { state: view.state, scrollTop: view.scrollDOM.scrollTop, scrollLeft: view.scrollDOM.scrollLeft });
    }
    const p = propsRef.current;
    const parked = parkedRef.current.get(docKey);
    let state: EditorState;
    if (parked) {
      state = parked.state;
      // the buffer may have moved while parked (undo/redo/format/recovery)
      const current = state.doc.toString();
      if (current !== p.value) {
        state = state.update({
          changes: { from: 0, to: current.length, insert: p.value },
          annotations: [External.of(true), Transaction.addToHistory.of(false)],
        }).state;
      }
      state = state.update({ effects: reconfigureFor(p) }).state;
    } else {
      state = makeState(p.value, p);
    }
    view.setState(state);
    activeKeyRef.current = docKey;
    const top = parked?.scrollTop ?? 0;
    const left = parked?.scrollLeft ?? 0;
    view.requestMeasure({
      read: () => null,
      write: () => {
        view.scrollDOM.scrollTop = top;
        view.scrollDOM.scrollLeft = left;
      },
    });

  }, [docKey]);

  // the buffer changed under the SAME document (toolbar undo/redo, Format,
  // crash recovery, a file that finished loading) → sync the text
  useEffect(() => {
    const view = viewRef.current;
    if (!view || activeKeyRef.current !== docKey) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      annotations: [External.of(true), Transaction.addToHistory.of(false)],
    });
  }, [value, docKey]);

  // live configuration changes for the visible document
  useEffect(() => {
    viewRef.current?.dispatch({ effects: comp.theme.reconfigure(themeExt(theme)) });
  }, [theme, comp]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: comp.lang.reconfigure(langExt(lang)) });
  }, [lang, comp]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: comp.readOnly.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly, comp]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: comp.extra.reconfigure(pasteFormatExt ? [pasteFormatExt as Extension] : []) });
  }, [pasteFormatExt, comp]);

  return <div ref={hostRef} className="ss-cm-host" data-theme={theme} />;
}
