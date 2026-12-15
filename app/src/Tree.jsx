// The Project tool window: the folder as a tree, with git's colours, and the
// file actions on a right click (or the keyboard: F2 renames, Delete removes).
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, File, FileCode2, FileText, Folder, FolderOpen, NotebookPen } from "lucide-react";

const GIT = { modified: "M", added: "A", untracked: "U", deleted: "D", conflict: "!" };
const GIT_WORD = { modified: "modified", added: "added", untracked: "not in git yet", deleted: "deleted", conflict: "in conflict" };

function icon(name) {
  if (name.endsWith(".py")) return <FileCode2 size={15} aria-hidden="true" className="ic py" />;
  if (name.endsWith(".ipynb")) return <NotebookPen size={15} aria-hidden="true" className="ic nb" />;
  if (/\.(md|txt|toml|json|ya?ml|cfg|ini)$/.test(name)) return <FileText size={15} aria-hidden="true" className="ic" />;
  return <File size={15} aria-hidden="true" className="ic" />;
}

export function Menu({ at, items, close, opener }) {
  const box = useRef(null);
  useEffect(() => {
    // A press on the button that opened this is that button's to answer: it closes what it opened.
    const away = (e) => { if (!box.current?.contains(e.target) && !(opener && e.target.closest?.(`[data-opens="${opener}"]`))) close(); };
    const key = (e) => { if (e.key === "Escape") close(); };
    window.addEventListener("mousedown", away); window.addEventListener("keydown", key);
    box.current?.querySelector("button")?.focus();
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", key); };
  }, [close]);
  const move = (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...box.current.querySelectorAll("button")];
    const next = all.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1);
    all[(next + all.length) % all.length]?.focus();
  };
  const x = Math.min(at.x, window.innerWidth - 230), y = Math.min(at.y, window.innerHeight - items.length * 30 - 16);
  return (
    <div ref={box} className="menu" role="menu" style={{ left: x, top: y }} onKeyDown={move}>
      {items.map((it, i) => it === "-" ? <hr key={i} /> : (
        <button key={it.label} role="menuitem" className={it.danger ? "danger" : ""} onClick={() => { close(); it.run(); }}>
          <span>{it.label}</span>{it.keys && <kbd>{it.keys}</kbd>}
        </button>
      ))}
    </div>
  );
}

export default function Tree({ root, files, active, git, onOpen, onCreate, onRename, onTrash }) {
  const [closed, setClosed] = useState(() => new Set());
  const [menu, setMenu] = useState(null);          // {x, y, file | null}
  const [naming, setNaming] = useState(null);      // {path, value} renaming; {parent, kind, value} creating
  const [focus, setFocus] = useState(null);
  const list = useRef(null);
  useEffect(() => { setClosed(new Set()); setNaming(null); }, [root]);

  // a folder is marked when something inside it changed
  const dirty = useMemo(() => {
    const marked = new Set();
    for (const path of Object.keys(git?.changed || {})) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i += 1) marked.add(parts.slice(0, i).join("/"));
    }
    return marked;
  }, [git]);

  const rows = useMemo(() => {
    const shown = [];
    let hiddenBelow = null;
    for (const f of files) {
      if (hiddenBelow !== null && f.path.startsWith(hiddenBelow + "/")) continue;
      hiddenBelow = null;
      shown.push(f);
      if (f.dir && closed.has(f.path)) hiddenBelow = f.path;
    }
    return shown;
  }, [files, closed]);

  const toggle = (path) => setClosed((old) => { const next = new Set(old); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  const parentOf = (f) => (f ? (f.dir ? f.path : f.path.split("/").slice(0, -1).join("/")) : "");
  const begin = (kind, f) => { const parent = parentOf(f); if (parent) setClosed((old) => { const next = new Set(old); next.delete(parent); return next; }); setNaming({ parent, kind, value: "" }); };
  const commit = async () => {
    const n = naming; setNaming(null);
    const value = n?.value.trim();
    if (!n || !value) return;
    if (n.path) { if (value !== n.path.split("/").pop()) await onRename(n.path, value); return; }
    const name = n.kind === "python" && !/\.\w+$/.test(value) ? value + ".py" : n.kind === "notebook" && !value.endsWith(".ipynb") ? value + ".ipynb" : value;
    await onCreate(n.kind, (n.parent ? n.parent + "/" : "") + name);
  };
  const items = (f) => [
    { label: "New Python File", run: () => begin("python", f) },
    { label: "New Disco Notebook", run: () => begin("notebook", f) },
    { label: "New File", run: () => begin("file", f) },
    { label: "New Folder", run: () => begin("folder", f) },
    ...(f ? ["-", { label: "Rename…", keys: "F2", run: () => setNaming({ path: f.path, value: f.name }) }, { label: "Move to Trash", keys: "⌫", danger: true, run: () => onTrash(f) }] : []),
  ];
  const keys = (e) => {
    if (naming) return;
    const at = rows.findIndex((r) => r.path === focus);
    const f = rows[at];
    const go = (i) => { const r = rows[Math.max(0, Math.min(rows.length - 1, i))]; if (r) { setFocus(r.path); list.current?.querySelector(`[data-path="${CSS.escape(r.path)}"]`)?.focus(); } };
    if (e.key === "ArrowDown") { e.preventDefault(); go(at + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); go(at - 1); }
    else if (e.key === "ArrowRight" && f?.dir) { e.preventDefault(); if (closed.has(f.path)) toggle(f.path); else go(at + 1); }
    else if (e.key === "ArrowLeft" && f) { e.preventDefault(); if (f.dir && !closed.has(f.path)) toggle(f.path); else { const p = parentOf({ path: f.path }); if (p) go(rows.findIndex((r) => r.path === p)); } }
    else if (e.key === "F2" && f) { e.preventDefault(); setNaming({ path: f.path, value: f.name }); }
    else if ((e.key === "Backspace" || e.key === "Delete") && f) { e.preventDefault(); onTrash(f); }
  };
  const field = (depth) => (
    <div className="tree-row naming" style={{ paddingLeft: 10 + depth * 14 }}>
      <input type="text" autoFocus aria-label={naming.path ? "New name" : "Name"} value={naming.value} placeholder={naming.kind === "folder" ? "folder name" : naming.kind === "notebook" ? "notebook name" : "file name"}
        onChange={(e) => setNaming({ ...naming, value: e.target.value })} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } else if (e.key === "Escape") { e.preventDefault(); setNaming(null); } e.stopPropagation(); }} />
    </div>
  );
  const creatingAt = naming && !naming.path ? naming.parent : null;
  const depthOf = (parent) => (parent ? parent.split("/").length : 0);

  return (
    <div className="tree" ref={list} role="tree" aria-label="Project files" onKeyDown={keys}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, file: null }); }}>
      {creatingAt === "" && field(0)}
      {rows.map((f) => {
        const state = git?.changed?.[f.path];
        const open = f.dir && !closed.has(f.path);
        if (naming?.path === f.path) return <div key={f.path}>{field(f.depth)}</div>;
        return (
          <div key={f.path}>
            <button role="treeitem" aria-expanded={f.dir ? open : undefined} aria-selected={active === f.path} data-path={f.path} tabIndex={focus === f.path || (!focus && rows[0] === f) ? 0 : -1}
              className={"tree-row" + (active === f.path ? " on" : "") + (state ? " git-" + state : "") + (f.dir && dirty.has(f.path) ? " git-inside" : "")}
              style={{ paddingLeft: 10 + f.depth * 14 }} title={state ? `${f.path} (${GIT_WORD[state]})` : f.path}
              onFocus={() => setFocus(f.path)} onClick={() => (f.dir ? toggle(f.path) : onOpen(f.path))}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setFocus(f.path); setMenu({ x: e.clientX, y: e.clientY, file: f }); }}>
              {f.dir ? (open ? <ChevronDown size={13} aria-hidden="true" className="tw" /> : <ChevronRight size={13} aria-hidden="true" className="tw" />) : <span className="tw" />}
              {f.dir ? (open ? <FolderOpen size={15} aria-hidden="true" className="ic dir" /> : <Folder size={15} aria-hidden="true" className="ic dir" />) : icon(f.name)}
              <span className="nm">{f.name}</span>
              {state && <span className="gs" aria-hidden="true">{GIT[state]}</span>}
            </button>
            {creatingAt === f.path && f.dir && field(f.depth + 1)}
          </div>
        );
      })}
      {creatingAt && !rows.some((r) => r.path === creatingAt) && field(depthOf(creatingAt))}
      {files.length === 0 && !naming && <p className="muted" style={{ padding: "6px 12px" }}>This folder is empty. Right-click to make a file.</p>}
      {menu && <Menu at={menu} items={items(menu.file)} close={() => setMenu(null)} />}
    </div>
  );
}
