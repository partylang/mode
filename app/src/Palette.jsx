// Search Everywhere: one box for files, actions and text in files.
// Opened with Cmd+P, a double Shift, or the magnifier in the toolbar.
import { useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, Search, TextSearch, Zap } from "lucide-react";
import { call } from "./api.js";

/** Scores how well `query` matches `text` as a subsequence; null when it does not. Earlier and adjacent letters score higher. */
export function fuzzy(query, text) {
  const q = query.toLowerCase(), t = text.toLowerCase();
  if (!q) return 0;
  let score = 0, at = -1;
  for (const ch of q) {
    const next = t.indexOf(ch, at + 1);
    if (next < 0) return null;
    score += next === at + 1 ? 3 : 1;
    if (next === 0 || "/_.- ".includes(t[next - 1])) score += 2;
    at = next;
  }
  const name = t.lastIndexOf("/") + 1;
  if (t.indexOf(q, name) >= name) score += 6;         // the whole query is in the file's name
  return score - t.length / 200;
}

const TABS = [["all", "All"], ["files", "Files"], ["actions", "Actions"], ["text", "Text"]];

export default function Palette({ files, actions, start, onOpen, close }) {
  const [tab, setTab] = useState(start || "all");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState({ for: "", hits: [], more: false });
  const [index, setIndex] = useState(0);
  const input = useRef(null), list = useRef(null);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const q = query.trim();
    if ((tab !== "text" && tab !== "all") || q.length < 2) { setHits({ for: "", hits: [], more: false }); return; }
    const wait = setTimeout(() => {
      call("search_text", { query: q }).then((got) => setHits({ for: q, hits: got?.hits || [], more: !!got?.more }), () => setHits({ for: q, hits: [], more: false }));
    }, 180);
    return () => clearTimeout(wait);
  }, [query, tab]);

  const rows = useMemo(() => {
    const q = query.trim();
    const out = [];
    if (tab === "all" || tab === "files") {
      const found = files.filter((f) => !f.dir).map((f) => ({ f, s: fuzzy(q, f.path) })).filter((x) => x.s !== null).sort((a, b) => b.s - a.s).slice(0, tab === "all" ? 8 : 60);
      for (const { f } of found) out.push({ kind: "file", key: "f:" + f.path, title: f.name, detail: f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "", run: () => onOpen(f.path) });
    }
    if (tab === "all" || tab === "actions") {
      const found = actions.map((a) => ({ a, s: fuzzy(q, a.title) })).filter((x) => x.s !== null && (q || tab === "actions")).sort((a, b) => b.s - a.s).slice(0, tab === "all" ? 6 : 60);
      for (const { a } of found) out.push({ kind: "action", key: "a:" + a.id, title: a.title, keys: a.keys, disabled: a.disabled, run: a.run });
    }
    if ((tab === "all" || tab === "text") && hits.for === q) {
      for (const h of hits.hits.slice(0, tab === "all" ? 8 : 200)) out.push({ kind: "text", key: `t:${h.path}:${h.line}:${h.column}`, title: h.text.trim(), detail: `${h.path}:${h.line}`, run: () => onOpen(h.path, h.line) });
    }
    return out;
  }, [query, tab, files, actions, hits, onOpen]);

  useEffect(() => { setIndex(0); }, [query, tab]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [index]);

  const choose = (row) => { if (!row || row.disabled) return; close(); row.run(); };
  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(rows.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); choose(rows[index]); }
    else if (e.key === "Tab") { e.preventDefault(); const at = TABS.findIndex(([id]) => id === tab); setTab(TABS[(at + (e.shiftKey ? TABS.length - 1 : 1)) % TABS.length][0]); }
  };
  const glyph = { file: <FileCode2 size={15} aria-hidden="true" />, action: <Zap size={15} aria-hidden="true" />, text: <TextSearch size={15} aria-hidden="true" /> };
  const q = query.trim();

  return (
    <div className="modal palette-back" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="palette" role="dialog" aria-label="Search everywhere" onKeyDown={keys}>
        <div className="palette-tabs" role="tablist">
          {TABS.map(([id, name]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => setTab(id)}>{name}</button>)}
          <span className="hint">Tab switches · Esc closes</span>
        </div>
        <div className="palette-input">
          <Search size={16} aria-hidden="true" />
          <input ref={input} type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={rows[index] ? "row-" + index : undefined}
            aria-label="Search files, actions and text" placeholder={tab === "text" ? "Text to find in files" : tab === "actions" ? "An action, like Race" : tab === "files" ? "A file name" : "Files, actions, and text in files"}
            value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} autoComplete="off" />
        </div>
        <div id="palette-list" className="palette-list" role="listbox" ref={list}>
          {rows.map((row, i) => (
            <div key={row.key} id={"row-" + i} role="option" aria-selected={i === index} aria-disabled={row.disabled || undefined} className={"palette-row " + row.kind + (i === index ? " on" : "") + (row.disabled ? " off" : "")}
              onMouseMove={() => setIndex(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(row)}>
              {glyph[row.kind]}
              <span className="t">{row.title}</span>
              {row.detail && <span className="d">{row.detail}</span>}
              {row.keys && <kbd>{row.keys}</kbd>}
            </div>
          ))}
          {rows.length === 0 && <div className="palette-empty">{q.length === 0 ? "Type to search." : (tab === "text" || tab === "all") && q.length < 2 ? "Keep typing to search the text of files." : hits.for !== q && (tab === "text") ? "Searching…" : "Nothing matches."}</div>}
          {hits.more && tab === "text" && hits.for === q && <div className="palette-empty">Only the first 500 lines are shown. Type more to narrow it down.</div>}
        </div>
      </div>
    </div>
  );
}
