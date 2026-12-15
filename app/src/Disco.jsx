// Disco: a notebook. An ordinary Python session keeps the variables between
// cells; Party compiles the functions a cell defines when it can, and each
// cell says what was compiled and what stayed with CPython.
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FileText, Play, Plus, RotateCcw, Square, Trash2 } from "lucide-react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import Editor from "./Editor.jsx";
import { call, on } from "./api.js";
import { seconds } from "./format.js";

let nextKey = 1;
const blank = (type, source = "") => ({ key: nextKey++, type, source, out: null, count: null });

export const EXAMPLE = JSON.stringify({
  cells: [
    { cell_type: "markdown", metadata: {}, source: ["# Disco\n", "Run a cell with Shift+Enter. Party compiles the functions it can; the line under each cell says which. `race(fn, args)` times a compiled function against plain Python."] },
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

function Markdown({ cell, change }) {
  const [editing, setEditing] = useState(cell.source === "");
  if (editing) return <textarea autoFocus value={cell.source} onChange={(e) => change(e.target.value)} onBlur={() => cell.source && setEditing(false)} aria-label="Markdown cell" />;
  return <div className="md" onDoubleClick={() => setEditing(true)} dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(marked.parse(cell.source)) }} />;
}

export default function Disco({ path, initial, onDirty, onSaved, command, onRan }) {
  const [nb] = useState(() => parse(initial));
  const [cells, setCells] = useState(nb.cells);
  const [focus, setFocus] = useState(nb.cells[0]?.key);
  const [running, setRunning] = useState(null);     // key of the cell that runs
  const [kernel, setKernel] = useState(null);       // the kernel's hello
  const [error, setError] = useState("");
  const live = useRef({ cells, running: null, waiting: new Map(), count: 0 });
  live.current.cells = cells;

  const patch = (key, change) => setCells((all) => all.map((c) => (c.key === key ? { ...c, ...(typeof change === "function" ? change(c) : change) } : c)));
  const edit = (key, source) => { patch(key, { source }); onDirty(); };

  useEffect(() => on("disco", (e) => {
    if (e.notebook !== path) return;
    const key = live.current.running;
    if (e.stdout || e.stderr) {
      const name = e.stdout ? "stdout" : "stderr";
      if (key) patch(key, (c) => ({ out: { ...(c.out || {}), [name]: ((c.out && c.out[name]) || "") + (e.stdout || e.stderr) } }));
    } else if (e.message?.ready) setKernel(e.message);
    else if (e.message) live.current.waiting.get(e.message.id)?.(e.message);
    else if (e.exited) { setKernel(null); for (const done of live.current.waiting.values()) done({ ok: false, ename: "KernelStopped", evalue: "the kernel was stopped", traceback: [], compiled: [], kept: {}, images: [], seconds: 0, buildSeconds: 0 }); }
  }), [path]);

  async function run(key) {
    const cell = live.current.cells.find((c) => c.key === key);
    if (!cell || cell.type !== "code" || live.current.running) return;
    live.current.running = key; setRunning(key); setError("");
    patch(key, { out: { stdout: "", stderr: "", result: null, html: null, images: [], error: null } });
    try {
      const id = await call("disco_run", { notebook: path, code: cell.source });
      const reply = await new Promise((resolve) => live.current.waiting.set(id, resolve));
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
  const add = (after, type) => { const cell = blank(type); setCells((all) => { const i = all.findIndex((c) => c.key === after); const copy = [...all]; copy.splice(i < 0 ? all.length : i + 1, 0, cell); return copy; }); setFocus(cell.key); onDirty(); };
  const remove = (key) => { setCells((all) => (all.length > 1 ? all.filter((c) => c.key !== key) : all)); onDirty(); };
  const move = (key, by) => { setCells((all) => { const i = all.findIndex((c) => c.key === key), j = i + by; if (j < 0 || j >= all.length) return all; const copy = [...all]; [copy[i], copy[j]] = [copy[j], copy[i]]; return copy; }); onDirty(); };
  const save = async () => { try { await call("write_file", { path, text: serialise(live.current.cells, nb.metadata) }); onSaved(); } catch (e) { setError(String(e)); } };
  // the window's menu reaches the notebook through `command`: {name: "save" | "runAll", n}
  const commands = useRef({});
  commands.current = { save, runAll };
  useEffect(() => { if (command?.n) commands.current[command.name]?.(); }, [command]);

  return (
    <div className="disco" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); save(); } }}>
      <div className="inner">
        <div className="bar">
          <button className="primary" onClick={runAll} disabled={!!running}>Run all</button>
          <button className="secondary" onClick={() => call("disco_interrupt", { notebook: path })} disabled={!running}><Square size={14} aria-hidden="true" /> Interrupt</button>
          <button className="secondary" onClick={() => { call("disco_restart", { notebook: path }); live.current.count = 0; }}><RotateCcw size={14} aria-hidden="true" /> Restart</button>
          <button className="secondary" onClick={save}>Save</button>
          <span className="muted">{kernel ? `Kernel: Python ${kernel.python}${kernel.party ? " + Party " + kernel.party : ", without Party"}` : "The kernel starts with the first cell you run."}</span>
        </div>
        {error && <pre className="err">{error}</pre>}
        {cells.map((c) => (
          <div key={c.key} className={"cell" + (focus === c.key ? " on" : "")} onFocus={() => setFocus(c.key)}>
            <div className="gutter">
              {c.type === "code" ? <button className="icon" aria-label="Run this cell" onClick={() => run(c.key)} disabled={!!running}><Play size={16} aria-hidden="true" /></button> : <span className="icon" aria-hidden="true"><FileText size={15} /></span>}
              {c.type === "code" && <span>{running === c.key ? "[*]" : `[${c.count ?? " "}]`}</span>}
            </div>
            <div>
              <div className="box">
                {c.type === "markdown" ? <Markdown cell={c} change={(s) => edit(c.key, s)} /> : <Editor small text={c.source} onChange={(s) => edit(c.key, s)} onRun={() => run(c.key)} onSave={save} />}
                {c.out && (c.out.stdout || c.out.stderr || (c.out.result && !c.out.html) || c.out.error) && (
                  <div className="out">
                    {c.out.stdout}{c.out.stderr && <span className="err">{c.out.stderr}</span>}
                    {c.out.result && !c.out.html && <div>{c.out.result}</div>}
                    {c.out.error && <span className="err">{c.out.error.traceback?.length ? c.out.error.traceback.join("") : `${c.out.error.ename}: ${c.out.error.evalue}`}</span>}
                  </div>
                )}
                {c.out?.html && <div className="html" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(c.out.html) }} />}
                {c.out?.images?.map((png, i) => <img key={i} className="fig" alt="Figure drawn by this cell" src={"data:image/png;base64," + png} />)}
                {c.out?.foot && (
                  <div className="foot">
                    {c.out.foot.compiled.length > 0 && <><span className="pill">assembly</span><span>{c.out.foot.compiled.join(", ")} compiled by Party in {seconds(c.out.foot.build)}</span></>}
                    {Object.entries(c.out.foot.kept).map(([name, why]) => <span key={name} title={why}><span className="pill grey">CPython</span> {name}: {why}</span>)}
                    <span className="mono">{seconds(c.out.foot.seconds)}</span>
                  </div>
                )}
              </div>
              <div className="tools">
                <button className="icon" aria-label="Add a code cell below" title="Add a code cell" onClick={() => add(c.key, "code")}><Plus size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Add a text cell below" title="Add a text cell" onClick={() => add(c.key, "markdown")}><FileText size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Move up" title="Move up" onClick={() => move(c.key, -1)}><ArrowUp size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Move down" title="Move down" onClick={() => move(c.key, 1)}><ArrowDown size={15} aria-hidden="true" /></button>
                <button className="icon" aria-label="Delete this cell" title="Delete" onClick={() => remove(c.key)}><Trash2 size={15} aria-hidden="true" /></button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
