// The Find tool window: text in every file of the project, grouped by file.
import { useEffect, useRef, useState } from "react";
import { CaseSensitive } from "lucide-react";
import { call } from "./api.js";

export default function Find({ onOpen, focusKey }) {
  const [query, setQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [found, setFound] = useState(null);       // {for, hits, more} | null
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [focusKey]);
  useEffect(() => {
    const q = query;
    if (q.trim().length < 2) { setFound(null); setBusy(false); return; }
    setBusy(true);
    let stale = false;
    const wait = setTimeout(() => {
      call("search_text", { query: q, matchCase }).then((got) => { if (!stale) { setFound({ for: q, hits: got?.hits || [], more: !!got?.more }); setBusy(false); } }, () => { if (!stale) { setFound({ for: q, hits: [], more: false }); setBusy(false); } });
    }, 200);
    return () => { stale = true; clearTimeout(wait); };
  }, [query, matchCase]);

  const groups = [];
  for (const h of found?.hits || []) {
    if (groups.at(-1)?.path !== h.path) groups.push({ path: h.path, hits: [] });
    groups.at(-1).hits.push(h);
  }
  const mark = (h) => {
    const text = h.text, at = h.column - 1, lead = text.length - text.trimStart().length;
    const from = Math.max(lead, at - 30);
    return <>{from > lead ? "…" : ""}{text.slice(from, at)}<mark>{text.slice(at, at + found.for.length)}</mark>{text.slice(at + found.for.length, at + found.for.length + 80)}</>;
  };
  return (
    <div className="find">
      <div className="find-box">
        <input ref={input} type="text" aria-label="Find in files" placeholder="Find in files" value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
        <button className={"icon" + (matchCase ? " on" : "")} aria-pressed={matchCase} aria-label="Match case" title="Match case" onClick={() => setMatchCase(!matchCase)}><CaseSensitive size={17} aria-hidden="true" /></button>
      </div>
      <div className="find-sum muted" aria-live="polite">
        {query.trim().length < 2 ? "Type two letters or more." : busy ? "Searching…" : found ? (found.hits.length === 0 ? "Nothing found." : `${found.hits.length}${found.more ? "+" : ""} ${found.hits.length === 1 ? "line" : "lines"} in ${groups.length} ${groups.length === 1 ? "file" : "files"}`) : ""}
      </div>
      <div className="find-list">
        {groups.map((g) => (
          <div key={g.path}>
            <div className="find-file" title={g.path}>{g.path} <span className="muted">{g.hits.length}</span></div>
            {g.hits.map((h) => (
              <button key={h.line + ":" + h.column} className="find-hit" onClick={() => onOpen(h.path, h.line)} title={`${h.path}:${h.line}`}>
                <span className="n">{h.line}</span><span className="x">{mark(h)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
