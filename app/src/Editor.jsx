// A CodeMirror editor for Python, with Party's badges at the end of each
// function's first line: "assembly", or "CPython" and why.
import { useEffect, useRef } from "react";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, rectangularSelection, WidgetType } from "@codemirror/view";
import { Compartment, EditorState, Prec, StateEffect, StateField } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, completionStatus } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { lintGutter, setDiagnostics } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";

class Badge extends WidgetType {
  constructor(compiled, why) { super(); this.compiled = compiled; this.why = why; }
  eq(other) { return other.compiled === this.compiled && other.why === this.why; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "badge " + (this.compiled ? "asm" : "py");
    span.textContent = this.compiled ? "assembly" : "CPython: " + this.why;
    span.title = this.compiled ? "Party compiles this function to native code." : "This function stays with CPython: " + this.why;
    return span;
  }
}

const setBadges = StateEffect.define();
const badges = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setBadges)) {
        const marks = [];
        for (const b of [...e.value].sort((x, y) => x.line - y.line)) {
          if (b.line >= 1 && b.line <= tr.state.doc.lines && b.compiled !== null) {
            marks.push(Decoration.widget({ widget: new Badge(b.compiled, b.why), side: 1 }).range(tr.state.doc.line(b.line).to));
          }
        }
        return Decoration.set(marks);
      }
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// Colours come from the page's variables, so the editor follows the light and dark themes.
const look = EditorView.theme({
  "&": { height: "100%", color: "var(--ink)", backgroundColor: "transparent", fontSize: "13.5px" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.65" },
  ".cm-content": { caretColor: "var(--accent)", padding: "10px 0" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--faint)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--row)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--muted)" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--accent)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--selection) !important" },
  ".cm-selectionMatch": { backgroundColor: "var(--row)" },
  ".cm-foldGutter .cm-gutterElement": { color: "var(--faint)", cursor: "pointer", padding: "0 2px" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--chip)", border: "1px solid var(--line)", color: "var(--muted)", padding: "0 6px", borderRadius: "4px" },
  ".cm-matchingBracket": { backgroundColor: "var(--selection)", outline: "none" },
  ".cm-panels": { backgroundColor: "var(--side)", color: "var(--ink)", borderColor: "var(--line)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-search": { padding: "6px 8px", display: "flex", flexWrap: "wrap", gap: "4px 6px", alignItems: "center", fontFamily: "var(--sans)", fontSize: "12px" },
  ".cm-search label": { display: "inline-flex", alignItems: "center", gap: "3px", color: "var(--muted)" },
  ".cm-textfield": { border: "1px solid var(--line)", borderRadius: "6px", padding: "4px 8px", backgroundColor: "var(--paper)", color: "var(--ink)", fontSize: "12px" },
  ".cm-button": { border: "1px solid var(--line)", borderRadius: "6px", padding: "4px 9px", backgroundImage: "none", backgroundColor: "var(--paper)", color: "var(--ink)", fontSize: "12px" },
  ".cm-search [name=close]": { marginLeft: "auto", fontSize: "18px", color: "var(--muted)", background: "none", border: "0", cursor: "pointer" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, #ffcb4b 45%, transparent)" },
  ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, #ff9214 60%, transparent)" },
  ".cm-tooltip": { backgroundColor: "var(--paper)", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: "8px", boxShadow: "0 8px 24px rgba(21, 10, 31, 0.18)", overflow: "hidden" },
  ".cm-tooltip-autocomplete ul li": { padding: "3px 8px", fontFamily: "var(--mono)", fontSize: "12.5px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--accent)", color: "var(--accent-ink)" },
  ".cm-tooltip-lint": { padding: "0" }, ".cm-diagnostic": { padding: "6px 10px", fontFamily: "var(--sans)", fontSize: "12px" },
  ".cm-diagnostic-warning": { borderLeft: "3px solid #ff9214" }, ".cm-diagnostic-error": { borderLeft: "3px solid var(--bad)" }, ".cm-diagnostic-info": { borderLeft: "3px solid var(--cpython)" },
  ".cm-gutter-lint": { width: "12px" }, ".cm-lint-marker": { width: "9px", height: "9px" },
});
const colours = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.definitionKeyword, t.controlKeyword, t.moduleKeyword], color: "var(--syntax-keyword)", fontWeight: "600" },
  { tag: [t.string, t.special(t.string)], color: "var(--syntax-string)" },
  { tag: [t.number, t.bool, t.null], color: "var(--syntax-number)" },
  { tag: [t.comment, t.docString], color: "var(--faint)", fontStyle: "italic" },
  { tag: [t.function(t.definition(t.variableName)), t.definition(t.className)], color: "var(--syntax-name)", fontWeight: "600" },
]);

const LANGUAGES = { python: () => python(), markdown: () => markdown(), text: () => [] };

/** Which of the editor's languages a file gets. */
export function languageOf(path) {
  return /\.pyi?$/.test(path) ? "python" : /\.(md|markdown)$/.test(path) ? "markdown" : "text";
}

/**
 * `onView` is given the editor once it is there (and null when it goes): a notebook reaches its cells' editors that way.
 * `onLeave(-1 | 1)` is asked when the arrow keys run off the first or the last line; true means the caller took it.
 * `numbers` shows line numbers in a small editor.
 * `version` goes up when `text` was changed from outside (a cell joined with its neighbour, or cut in two):
 * only then is the editor's text replaced. What is typed never comes back through `text`.
 */
export default function Editor({ text, version = 0, onChange, onSave, onRun, onCursor, onView, onLeave, numbers, marks, problems, jump, small, language = "python" }) {
  const host = useRef(null);
  const view = useRef(null);
  const gutter = useRef(new Compartment());
  const handlers = useRef({});
  handlers.current = { onChange, onSave, onRun, onCursor, onView, onLeave };

  useEffect(() => {
    const leave = (by) => (v) => {
      const range = v.state.selection.main, doc = v.state.doc;
      if (!handlers.current.onLeave || !range.empty || completionStatus(v.state)) return false;
      const line = doc.lineAt(range.head).number;
      return line === (by < 0 ? 1 : doc.lines) ? !!handlers.current.onLeave(by) : false;
    };
    const keys = [
      { key: "Mod-s", preventDefault: true, run: () => { handlers.current.onSave?.(); return true; } },
      { key: "Shift-Enter", preventDefault: true, run: () => { if (!handlers.current.onRun) return false; handlers.current.onRun(); return true; } },
      { key: "ArrowUp", run: leave(-1) },
      { key: "ArrowDown", run: leave(1) },
    ];
    view.current = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: text,
        extensions: [
          small ? gutter.current.of(numbers ? lineNumbers() : []) : [lineNumbers(), foldGutter(), lintGutter(), highlightActiveLine(), highlightActiveLineGutter(), search({ top: true })],
          history(), drawSelection(), rectangularSelection(), EditorState.allowMultipleSelections.of(true), bracketMatching(), closeBrackets(), indentOnInput(),
          autocompletion(), highlightSelectionMatches(), indentUnit.of("    "), (LANGUAGES[language] || LANGUAGES.text)(),
          syntaxHighlighting(colours), look, badges,
          Prec.high(keymap.of(keys)), keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) handlers.current.onChange?.(u.state.doc.toString());
            if ((u.selectionSet || u.docChanged || u.focusChanged) && handlers.current.onCursor) {
              const range = u.state.selection.main, line = u.state.doc.lineAt(range.head);
              handlers.current.onCursor({ line: line.number, column: range.head - line.from + 1, selected: range.to - range.from });
            }
          }),
        ],
      }),
    });
    handlers.current.onView?.(view.current);
    return () => { handlers.current.onView?.(null); view.current.destroy(); };
    // the editor is made once for a file; later text comes from typing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { view.current?.dispatch({ effects: setBadges.of(marks || []) }); }, [marks]);
  useEffect(() => { if (small) view.current?.dispatch({ effects: gutter.current.reconfigure(numbers ? lineNumbers() : []) }); }, [numbers, small]);

  useEffect(() => {
    const v = view.current;
    if (v && text !== v.state.doc.toString()) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  // Party's notes about the saved file, as marks in the gutter and under the line.
  useEffect(() => {
    const v = view.current;
    if (!v || small) return;
    const doc = v.state.doc;
    const found = (problems || []).filter((p) => p.line >= 1 && p.line <= doc.lines).map((p) => {
      const line = doc.line(p.line), lead = line.text.length - line.text.trimStart().length;
      return { from: line.from + lead, to: Math.max(line.from + lead + 1, line.to), severity: p.severity || "info", message: p.message, source: "Party" };
    });
    v.dispatch(setDiagnostics(v.state, found));
  }, [problems, small]);

  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const line = v.state.doc.line(Math.min(Math.max(1, jump.line), v.state.doc.lines));
    v.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    v.focus();
  }, [jump]);

  return <div ref={host} className={small ? "editor small" : "editor"} />;
}
