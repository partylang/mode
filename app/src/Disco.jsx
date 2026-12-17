// Disco: a notebook. An ordinary Python session keeps the variables between
// cells; Party compiles the functions a cell defines when it can, and each
// cell says what was compiled and what stayed with CPython.
//
// The keys are Jupyter's. A notebook is in one of two modes: in edit mode the
// keys go into the cell, in command mode they act on cells (SHORTCUTS below
// is the whole list, and what H shows). Escape leaves a cell, Enter goes in.
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FileText, Keyboard, Play, Plus, RotateCcw, Square, Trash2 } from "lucide-react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import Editor from "./Editor.jsx";
import { call, on } from "./api.js";
import { seconds } from "./format.js";

let nextKey = 1;
const blank = (type, source = "") => ({ key: nextKey++, type, source, out: null, count: null });

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
const MOD = MAC ? "⌘" : "Ctrl";
/** Every key Disco answers to: [where it works, the keys, what they do]. */
export const SHORTCUTS = [
  ["Both modes", "⇧ Enter", "Run the cell and go to the next one (a new one after the last)"],
  ["Both modes", `${MOD} Enter`, "Run the cell and stay on it"],
  ["Both modes", `${MAC ? "⌥" : "Alt"} Enter`, "Run the cell and add a new one below"],
  ["Both modes", `${MOD} S`, "Save the notebook"],
  ["In a cell", "Esc", "Leave the cell: command mode"],
  ["In a cell", "⌃ ⇧ −", "Cut the cell in two where the cursor is"],
  ["In a cell", "↑   ↓", "On the first line, into the cell above; on the last line, into the cell below"],
  ["In a cell", `${MOD} /`, "Comment the line out, or back in"],
  ["Command mode", "Enter", "Go into the cell: edit mode"],
  ["Command mode", "↑ ↓  or  K J", "The cell above, the cell below"],
  ["Command mode", `${MOD} ↑ ↓  or  Home End`, "The first cell, the last cell"],
  ["Command mode", "⇧ ↑ ↓  or  ⇧ K J", "Take in the cell above or below as well"],
  ["Command mode", `${MOD} A`, "Take in every cell"],
  ["Command mode", "A   B", "A new cell above, a new cell below"],
  ["Command mode", "D D", "Delete the cells"],
  ["Command mode", "Z", "Bring back what was deleted last"],
  ["Command mode", "X   C   V   ⇧ V", "Cut, copy, paste below, paste above"],
  ["Command mode", "M   Y", "Make the cell text (Markdown), make it code"],
  ["Command mode", "1 … 6", "Make the cell a heading of that size"],
  ["Command mode", "⇧ M", "Join the cells taken in, or this one with the one below"],
  ["Command mode", `${MAC ? "⌥" : "Alt"} ↑ ↓`, "Move the cells up or down"],
  ["Command mode", "O   ⇧ O", "Hide or show the cell's output; let a long output grow or scroll"],
  ["Command mode", "L", "Line numbers in the cell, on or off"],
  ["Command mode", "I I", "Interrupt what is running"],
  ["Command mode", "0 0", "Restart the kernel"],
  ["Command mode", "Space   ⇧ Space", "Scroll down, scroll up"],
  ["Command mode", "H  or  ?", "This list"],
  ["Command mode", "Esc", "Take in only the one cell again; close this list"],
];

export const EXAMPLE = JSON.stringify({
  cells: [
    { cell_type: "markdown", metadata: {}, source: ["# Disco\n", "Run a cell with Shift+Enter. Party compiles the functions it can; the line under each cell says which. `race(fn, args)` times a compiled function against plain Python.\n", "\n", "The keys are Jupyter's: Esc leaves a cell, Enter goes back in, and **H** lists them all."] },
    { cell_type: "code", metadata: {}, execution_count: null, outputs: [], source: ["def fib(n):\n", "    if n < 2:\n", "        return n\n", "    return fib(n - 1) + fib(n - 2)\n", "\n", "fib(30)"] },
    { cell_type: "code", metadata: {}, execution_count: null, outputs: [], source: ["race(fib, 30)"] },
  ],
  metadata: { kernelspec: { display_name: "Python + Party", language: "python", name: "party-disco" }, language_info: { name: "python" } },
  nbformat: 4, nbformat_minor: 5,
}, null, 1) + "\n";

const text = (v) => (Array.isArray(v) ? v.join("") : v || "");

export function parse(json) {
  const nb = JSON.parse(json);
  const cells = (nb.cells || []).map((c) => {
    const cell = blank(c.cell_type === "markdown" ? "markdown" : "code", text(c.source));
    if (c.cell_type === "code" && c.outputs?.length) {
      const out = { stdout: "", stderr: "", result: null, html: null, images: [], error: null };
      for (const o of c.outputs) {
        if (o.output_type === "stream") out[o.name === "stderr" ? "stderr" : "stdout"] += text(o.text);
        else if (o.output_type === "error") out.error = { ename: o.ename, evalue: o.evalue, traceback: (o.traceback || []).map((l) => l + "\n") };
        else if (o.data) {
          if (o.data["image/png"]) out.images.push(text(o.data["image/png"]).replace(/\s/g, ""));
          if (o.data["text/html"]) out.html = text(o.data["text/html"]);
          if (o.output_type === "execute_result" && o.data["text/plain"]) out.result = text(o.data["text/plain"]);
        }
      }
      cell.out = out; cell.count = c.execution_count ?? null;
    }
    return cell;
  });
  return { cells: cells.length ? cells : [blank("code")], metadata: nb.metadata || {} };
}

export function serialise(cells, metadata) {
  const lines = (s) => (s === "" ? [] : s.split(/(?<=\n)/));
  return JSON.stringify({
    cells: cells.map((c) => {
      if (c.type === "markdown") return { cell_type: "markdown", metadata: {}, source: lines(c.source) };
      const outputs = [], o = c.out;
      if (o) {
        if (o.stdout) outputs.push({ output_type: "stream", name: "stdout", text: lines(o.stdout) });
        if (o.stderr) outputs.push({ output_type: "stream", name: "stderr", text: lines(o.stderr) });
        for (const png of o.images || []) outputs.push({ output_type: "display_data", data: { "image/png": png }, metadata: {} });
        if (o.result !== null && o.result !== undefined) outputs.push({ output_type: "execute_result", execution_count: c.count, data: { "text/plain": lines(o.result), ...(o.html ? { "text/html": lines(o.html) } : {}) }, metadata: {} });
        if (o.error) outputs.push({ output_type: "error", ename: o.error.ename, evalue: o.error.evalue, traceback: (o.error.traceback || []).map((l) => l.replace(/\n$/, "")) });
      }
      return { cell_type: "code", metadata: {}, execution_count: c.count, outputs, source: lines(c.source) };
    }),
    metadata: { kernelspec: { display_name: "Python + Party", language: "python", name: "party-disco" }, language_info: { name: "python" }, ...metadata },
    nbformat: 4, nbformat_minor: 5,
  }, null, 1) + "\n";
}

function Markdown({ cell, editing, change, edit }) {
  if (editing) return <textarea autoFocus value={cell.source} onChange={(e) => change(e.target.value)} aria-label="Markdown cell" />;
  return <div className="md" onDoubleClick={edit} dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(marked.parse(cell.source || "*An empty text cell: Enter to write in it.*")) }} />;
}

function Shortcuts({ close }) {
  const groups = [...new Set(SHORTCUTS.map((s) => s[0]))];
  const sheet = useRef(null);
  useEffect(() => { sheet.current?.focus({ preventScroll: true }); }, []);      // the keyboard is on the list, and the list starts at its top
  return (
    <div className="modal" role="dialog" aria-label="Disco's keys" onClick={close}>
      <div className="sheet keys" ref={sheet} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>Disco's keys</h2>
        <p className="muted">The same as Jupyter's. <b>Esc</b> leaves a cell, and then keys act on cells; <b>Enter</b> goes back in.</p>
        {groups.map((g) => (
          <div key={g}>
            <h3>{g}</h3>
            <dl>{SHORTCUTS.filter((s) => s[0] === g).map(([, keys, what]) => <div key={keys}><dt>{keys.split(/(\s{2,}or\s{2,}|\s{3})/).map((k, i) => (/^\s/.test(k) ? <span key={i}>{k.trim() || " "}</span> : <kbd key={i}>{k}</kbd>))}</dt><dd>{what}</dd></div>)}</dl>
          </div>
        ))}
        <div className="row" style={{ justifyContent: "flex-end" }}><button className="primary" onClick={close}>Got it</button></div>
      </div>
    </div>
  );
}

const typing = (el) => !!el?.closest?.(".cm-editor, textarea, input, select");

/** The answer to a cell whose kernel went away. */
const STOPPED = { ok: false, ename: "KernelStopped", evalue: "the kernel was stopped", traceback: [], compiled: [], kept: {}, images: [], seconds: 0, buildSeconds: 0 };

export default function Disco({ path, initial, onDirty, onSaved, command, onRan }) {
  const [nb] = useState(() => parse(initial));
  const [cells, setCells] = useState(nb.cells);
  const [focus, setFocus] = useState(nb.cells[0]?.key);
  const [anchor, setAnchor] = useState(null);       // the other end of a run of cells taken in with Shift; null: just `focus`
  const [mode, setMode] = useState("command");      // "edit": keys go into the cell; "command": keys act on cells
  const [running, setRunning] = useState(null);     // key of the cell that runs
  const [kernel, setKernel] = useState(null);       // the kernel's hello
  const [error, setError] = useState("");
  const [help, setHelp] = useState(false);
  const live = useRef({ cells, running: null, waiting: new Map(), early: new Map(), stopped: false, count: 0, focus, anchor, mode });
  Object.assign(live.current, { cells, focus, anchor, mode });
  const views = useRef(new Map());                  // cell key -> its editor
  const nodes = useRef(new Map());                  // cell key -> its element
  const scroller = useRef(null);
  const deleted = useRef([]);                       // [{ at, cells }], newest last: what Z brings back
  const clip = useRef([]);
  const last = useRef({ key: "", at: 0 });          // for the keys that are pressed twice: D D, I I, 0 0

  const patch = (key, change) => setCells((all) => all.map((c) => (c.key === key ? { ...c, ...(typeof change === "function" ? change(c) : change) } : c)));
  const edit = (key, source) => { patch(key, { source }); onDirty(); };

  useEffect(() => on("disco", (e) => {
    if (e.notebook !== path) return;
    const key = live.current.running;
    if (e.stdout || e.stderr) {
      const name = e.stdout ? "stdout" : "stderr";
      if (key) patch(key, (c) => ({ out: { ...(c.out || {}), [name]: ((c.out && c.out[name]) || "") + (e.stdout || e.stderr) } }));
    } else if (e.message?.ready) setKernel(e.message);
    else if (e.message) {
      // a quick cell can be answered before disco_run has told us its number: the answer is kept until it is asked for
      const done = live.current.waiting.get(e.message.id);
      if (done) done(e.message); else live.current.early.set(e.message.id, e.message);
    } else if (e.exited) { setKernel(null); live.current.stopped = true; for (const done of live.current.waiting.values()) done(STOPPED); }
  }), [path]);

  async function run(key) {
    const cell = live.current.cells.find((c) => c.key === key);
    if (!cell || cell.type !== "code" || live.current.running) return;
    live.current.running = key; setRunning(key); setError("");
    patch(key, { hidden: false, out: { stdout: "", stderr: "", result: null, html: null, images: [], error: null } });
    try {
      live.current.stopped = false; live.current.early.clear();
      const id = await call("disco_run", { notebook: path, code: cell.source });
      const reply = live.current.early.get(id) || (live.current.stopped ? STOPPED : await new Promise((resolve) => live.current.waiting.set(id, resolve)));
      live.current.waiting.delete(id);
      live.current.count += 1;
      onRan?.(reply);
      const count = live.current.count;
      // what the cell printed may arrive a moment after its answer
      await new Promise((r) => setTimeout(r, 30));
      patch(key, (c) => ({ count, out: { ...(c.out || {}), result: reply.result ?? null, html: reply.html ?? null, images: reply.images || [], error: reply.ok ? null : { ename: reply.ename, evalue: reply.evalue, traceback: reply.traceback || [] }, foot: { compiled: reply.compiled || [], kept: reply.kept || {}, seconds: reply.seconds, build: reply.buildSeconds } } }));
      onDirty();
      return reply.ok;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      live.current.running = null; setRunning(null);
    }
  }
  async function runAll() {
    for (const c of live.current.cells) if (c.type === "code" && (await run(c.key)) === false) break;
  }

  // ---- which cells, and going between them --------------------------------------------------

  const at = (key) => live.current.cells.findIndex((c) => c.key === key);
  /** The cells taken in: from the anchor to the focused one, in the notebook's order. */
  const taken = () => {
    const all = live.current.cells, f = at(live.current.focus), a = live.current.anchor === null ? f : at(live.current.anchor);
    return f < 0 ? [] : all.slice(Math.min(f, a < 0 ? f : a), Math.max(f, a < 0 ? f : a) + 1);
  };
  const select = (key, next = "command") => { setFocus(key); setAnchor(null); setMode(next); };
  const go = (by, extend = false) => {
    const all = live.current.cells, i = at(live.current.focus), j = Math.min(all.length - 1, Math.max(0, i + by));
    if (extend && live.current.anchor === null) setAnchor(live.current.focus);
    if (!extend) setAnchor(null);
    setFocus(all[j].key); setMode("command");
  };
  const add = (near, type, where = 1, next = "edit") => {
    const cell = blank(type);
    setCells((all) => { const i = all.findIndex((c) => c.key === near); const copy = [...all]; copy.splice(i < 0 ? all.length : i + (where > 0 ? 1 : 0), 0, cell); return copy; });
    select(cell.key, next); onDirty();
    return cell.key;
  };
  const remove = (keys) => {
    const all = live.current.cells, gone = all.filter((c) => keys.includes(c.key));
    if (!gone.length) return;
    const first = all.indexOf(gone[0]), kept = all.filter((c) => !keys.includes(c.key));
    deleted.current.push({ at: first, cells: gone });
    const left = kept.length ? kept : [blank("code")];
    setCells(left); select(left[Math.min(first, left.length - 1)].key); onDirty();
  };
  const restore = () => {
    const back = deleted.current.pop();
    if (!back) return;
    const fresh = back.cells.map((c) => ({ ...c, key: nextKey++ }));
    setCells((all) => { const copy = [...all]; copy.splice(Math.min(back.at, copy.length), 0, ...fresh); return copy; });
    select(fresh[0].key); onDirty();
  };
  const move = (keys, by) => {
    setCells((all) => {
      const i = all.findIndex((c) => c.key === keys[0]), j = all.findIndex((c) => c.key === keys[keys.length - 1]);
      if (i < 0 || (by < 0 ? i === 0 : j === all.length - 1)) return all;
      const copy = [...all];
      if (by < 0) copy.splice(j, 0, copy.splice(i - 1, 1)[0]); else copy.splice(i, 0, copy.splice(j + 1, 1)[0]);
      return copy;
    });
    onDirty();
  };
  const paste = (where) => {
    if (!clip.current.length) return;
    const fresh = clip.current.map((c) => ({ ...c, key: nextKey++, out: c.out, count: null }));
    const group = taken(), near = where > 0 ? group[group.length - 1] : group[0];
    setCells((all) => { const i = all.findIndex((c) => c.key === near?.key); const copy = [...all]; copy.splice(i < 0 ? all.length : i + (where > 0 ? 1 : 0), 0, ...fresh); return copy; });
    select(fresh[fresh.length - 1].key); onDirty();
  };
  const convert = (type, heading = 0) => {
    const keys = taken().map((c) => c.key);
    setCells((all) => all.map((c) => {
      if (!keys.includes(c.key)) return c;
      const source = heading ? "#".repeat(heading) + " " + c.source.replace(/^#{1,6}\s*/, "") : c.source;
      return { ...c, type, source, rev: (c.rev || 0) + 1, out: type === "markdown" ? null : c.out, count: type === "markdown" ? null : c.count };
    }));
    onDirty();
  };
  const merge = () => {
    const all = live.current.cells;
    let group = taken();
    if (group.length < 2) { const i = at(live.current.focus); group = all.slice(i, i + 2); }
    if (group.length < 2) return;
    const joined = { ...group[0], source: group.map((c) => c.source).join("\n"), rev: (group[0].rev || 0) + 1 };
    const rest = group.slice(1).map((c) => c.key);
    setCells(all.filter((c) => !rest.includes(c.key)).map((c) => (c.key === joined.key ? joined : c)));
    select(joined.key); onDirty();
  };
  /** Cuts the cell that is being written in, in two, where its cursor is. */
  const split = (target) => {
    const cell = live.current.cells.find((c) => c.key === live.current.focus);
    if (!cell) return;
    const view = views.current.get(cell.key);
    const where = cell.type === "code" && view ? view.state.selection.main.head : target?.selectionStart;
    if (where === undefined || where === null) return;
    const above = { ...blank(cell.type, cell.source.slice(0, where).replace(/\n$/, "")), out: null };
    const below = { ...cell, source: cell.source.slice(where).replace(/^\n/, ""), rev: (cell.rev || 0) + 1 };
    setCells((all) => all.flatMap((c) => (c.key === cell.key ? [above, below] : [c])));
    select(below.key, "edit"); onDirty();
  };
  const save = async () => { try { await call("write_file", { path, text: serialise(live.current.cells, nb.metadata) }); onSaved(); } catch (e) { setError(String(e)); } };
  const interrupt = () => call("disco_interrupt", { notebook: path });
  const restart = () => { call("disco_restart", { notebook: path }); live.current.count = 0; };

  /** Runs the cells taken in, one after the other; a text cell just closes. Then: stay, go on, or a new cell below. */
  async function runThen(then) {
    const group = taken();
    const lastCell = group[group.length - 1];
    if (!lastCell) return;
    const all = live.current.cells, i = all.indexOf(lastCell);
    if (then === "insert") add(lastCell.key, "code", 1, "edit");
    else if (then === "next") { if (i === all.length - 1) add(lastCell.key, "code", 1, "edit"); else select(all[i + 1].key); }
    else if (live.current.mode === "edit" && lastCell.type === "markdown") setMode("command");
    for (const c of group) if (c.type === "code" && (await run(c.key)) === false) break;
  }

  // the window's menu reaches the notebook through `command`: {name: "save" | "runAll", n}
  const commands = useRef({});
  commands.current = { save, runAll };
  useEffect(() => { if (command?.n) commands.current[command.name]?.(); }, [command]);

  // Where the keyboard is follows the mode: in the cell's editor, or on the cell itself.
  useEffect(() => {
    if (help) return;
    const node = nodes.current.get(focus);
    if (!node) return;
    if (mode === "edit") {
      const view = views.current.get(focus), area = node.querySelector("textarea");
      if (view && !view.hasFocus) view.focus(); else if (!view && area && document.activeElement !== area) area.focus();
    } else if (!node.contains(document.activeElement) || typing(document.activeElement)) node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "nearest" });
  }, [focus, mode, cells.length, help]);

  function keys(e) {
    const mod = e.metaKey || e.ctrlKey, inCell = typing(e.target);
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (help) { if (e.key === "Escape" || e.key === "h" || e.key === "?") { stop(); setHelp(false); } return; }
    if (e.key === "Enter" && (e.shiftKey || mod || e.altKey)) { stop(); runThen(e.shiftKey ? "next" : e.altKey ? "insert" : "stay"); return; }
    if (mod && e.key.toLowerCase() === "s") { stop(); save(); return; }
    if (inCell) {
      if (e.key === "Escape") {
        if (e.target.closest?.(".cm-editor")?.querySelector(".cm-tooltip-autocomplete")) return;     // Escape closes the suggestions first
        stop(); setMode("command");
      } else if (e.ctrlKey && e.shiftKey && (e.code === "Minus" || e.key === "-" || e.key === "_")) { stop(); split(e.target); }
      return;
    }
    if (e.target.closest?.("button, a") && (e.key === "Enter" || e.key === " ")) return;     // a button under the keyboard keeps its own two keys
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const twice = (name) => { const now = Date.now(), again = last.current.key === name && now - last.current.at < 700; last.current = again ? { key: "", at: 0 } : { key: name, at: now }; return again; };
    const group = taken().map((c) => c.key);
    if (mod) {
      if (k === "a") { stop(); const all = live.current.cells; setAnchor(all[0].key); setFocus(all[all.length - 1].key); }
      else if (e.key === "ArrowUp") { stop(); select(live.current.cells[0].key); }
      else if (e.key === "ArrowDown") { stop(); select(live.current.cells[live.current.cells.length - 1].key); }
      return;
    }
    if (e.altKey) {
      if (e.key === "ArrowUp") { stop(); move(group, -1); } else if (e.key === "ArrowDown") { stop(); move(group, 1); }
      return;
    }
    const first = group[0], final = group[group.length - 1];
    const did = (() => {
      switch (k) {
        case "Enter": setAnchor(null); setMode("edit"); return true;
        case "Escape": setAnchor(null); return true;
        case "ArrowUp": case "k": go(-1, e.shiftKey); return true;
        case "ArrowDown": case "j": go(1, e.shiftKey); return true;
        case "Home": select(live.current.cells[0].key); return true;
        case "End": select(live.current.cells[live.current.cells.length - 1].key); return true;
        case "a": add(first, "code", -1, "command"); return true;
        case "b": add(final, "code", 1, "command"); return true;
        case "d": if (twice("d")) remove(group); return true;
        case "z": restore(); return true;
        case "x": clip.current = taken().map((c) => ({ ...c })); remove(group); return true;
        case "c": clip.current = taken().map((c) => ({ ...c })); return true;
        case "v": paste(e.shiftKey ? -1 : 1); return true;
        case "m": if (e.shiftKey) merge(); else convert("markdown"); return true;
        case "y": convert("code"); return true;
        case "1": case "2": case "3": case "4": case "5": case "6": convert("markdown", Number(k)); return true;
        case "o": group.forEach((key) => patch(key, (c) => (e.shiftKey ? { tall: !c.tall } : { hidden: !c.hidden }))); return true;
        case "l": group.forEach((key) => patch(key, (c) => ({ numbers: !c.numbers }))); return true;
        case "i": if (twice("i")) interrupt(); return true;
        case "0": if (twice("0")) restart(); return true;
        case " ": scroller.current?.scrollBy({ top: (e.shiftKey ? -0.85 : 0.85) * scroller.current.clientHeight, behavior: "smooth" }); return true;
        case "h": case "?": setHelp(true); return true;
        default: return false;
      }
    })();
    if (did) stop();
    if (k !== "d" && k !== "i" && k !== "0") last.current = { key: "", at: 0 };
  }

  const inGroup = new Set(taken().map((c) => c.key));
  return (
    <div className="disco" ref={scroller} onKeyDownCapture={keys}>
      <div className="inner">
        <div className="bar">
          <button className="primary" onClick={runAll} disabled={!!running}>Run all</button>
          <button className="secondary" onClick={interrupt} disabled={!running}><Square size={14} aria-hidden="true" /> Interrupt</button>
          <button className="secondary" onClick={restart}><RotateCcw size={14} aria-hidden="true" /> Restart</button>
          <button className="secondary" onClick={save}>Save</button>
          <button className="secondary" onClick={() => setHelp(true)} title="Disco's keys (H)"><Keyboard size={14} aria-hidden="true" /> Keys</button>
          <span className="muted">{kernel ? `Kernel: Python ${kernel.python}${kernel.party ? " + Party " + kernel.party : ", without Party"}` : "The kernel starts with the first cell you run."}</span>
          <span className={"mode " + mode} title={mode === "edit" ? "Keys go into the cell. Esc: command mode." : "Keys act on cells. Enter: write in the cell. H: every key."}>{mode === "edit" ? "Edit" : "Command"}</span>
        </div>
        {error && <pre className="err">{error}</pre>}
        {cells.map((c) => (
          <div key={c.key} ref={(el) => { if (el) nodes.current.set(c.key, el); else nodes.current.delete(c.key); }} tabIndex={-1}
            className={"cell" + (focus === c.key ? " on " + mode : "") + (inGroup.has(c.key) && inGroup.size > 1 ? " taken" : "")}
            onFocus={(e) => { if (focus !== c.key || anchor !== null && typing(e.target)) { setFocus(c.key); setAnchor(null); } setMode(typing(e.target) ? "edit" : "command"); }}
            onMouseDown={(e) => { if (!typing(e.target) && !e.target.closest("button, a")) { if (e.shiftKey && focus !== c.key) { e.preventDefault(); setAnchor(anchor ?? focus); setFocus(c.key); setMode("command"); } else select(c.key); } }}>
            <div className="gutter">
              {c.type === "code" ? <button className="icon" aria-label="Run this cell" onClick={() => run(c.key)} disabled={!!running}><Play size={16} aria-hidden="true" /></button> : <span className="icon" aria-hidden="true"><FileText size={15} /></span>}
              {c.type === "code" && <span>{running === c.key ? "[*]" : `[${c.count ?? " "}]`}</span>}
            </div>
            <div>
              <div className="box">
                {c.type === "markdown"
                  ? <Markdown cell={c} editing={focus === c.key && mode === "edit"} change={(s) => edit(c.key, s)} edit={() => select(c.key, "edit")} />
                  : <Editor small text={c.source} version={c.rev || 0} numbers={!!c.numbers} onChange={(s) => edit(c.key, s)} onSave={save}
                      onView={(v) => { if (v) views.current.set(c.key, v); else views.current.delete(c.key); }}
                      onLeave={(by) => { const i = at(c.key), to = live.current.cells[i + by]; if (!to) return false; select(to.key, "edit"); return true; }} />}
                {c.hidden && c.out && <button className="link hidden-out" onClick={() => patch(c.key, { hidden: false })}>The output is hidden. Show it (O)</button>}
                {!c.hidden && c.out && (c.out.stdout || c.out.stderr || (c.out.result && !c.out.html) || c.out.error) && (
                  <div className={"out" + (c.tall ? " tall" : "")}>
                    {c.out.stdout}{c.out.stderr && <span className="err">{c.out.stderr}</span>}
                    {c.out.result && !c.out.html && <div>{c.out.result}</div>}
                    {c.out.error && <span className="err">{c.out.error.traceback?.length ? c.out.error.traceback.join("") : `${c.out.error.ename}: ${c.out.error.evalue}`}</span>}
                  </div>
                )}
                {!c.hidden && c.out?.html && <div className="html" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(c.out.html) }} />}
                {!c.hidden && c.out?.images?.map((png, i) => <img key={i} className="fig" alt="Figure drawn by this cell" src={"data:image/png;base64," + png} />)}
                {c.out?.foot && (
                  <div className="foot">
                    {c.out.foot.compiled.length > 0 && <><span className="pill">assembly</span><span>{c.out.foot.compiled.join(", ")} compiled by Party in {seconds(c.out.foot.build)}</span></>}
                    {Object.entries(c.out.foot.kept).map(([name, why]) => <span key={name} title={why}><span className="pill grey">CPython</span> {name}: {why}</span>)}
                    <span className="mono">{seconds(c.out.foot.seconds)}</span>
                  </div>
                )}
              </div>
              <div className="tools">
                <button className="icon" aria-label="Add a code cell below" title="Add a code cell (B)" onClick={() => add(c.key, "code")}><Plus size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Add a text cell below" title="Add a text cell" onClick={() => add(c.key, "markdown")}><FileText size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Move up" title={`Move up (${MAC ? "⌥" : "Alt"} ↑)`} onClick={() => move([c.key], -1)}><ArrowUp size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Move down" title={`Move down (${MAC ? "⌥" : "Alt"} ↓)`} onClick={() => move([c.key], 1)}><ArrowDown size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Delete this cell" title="Delete (D D)" onClick={() => remove([c.key])}><Trash2 size={15} aria-hidden="true" /></button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {help && <Shortcuts close={() => setHelp(false)} />}
    </div>
  );
}
