// The launch screen: open a folder on the left, and on the right a stage that
// shows what Mode does, one scene at a time. The numbers on the stage were
// measured in Mode itself (see the caption under each scene).
import { useEffect, useMemo, useRef, useState } from "react";
import { Cpu, Flag, Folder, FolderOpen, GraduationCap, NotebookPen, Sparkles, X } from "lucide-react";
import { basename, dirname } from "./format.js";
import "./welcome.css";

const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const COLOURS = ["#e81ca2", "#ffcb4b", "#80dafe", "#9f00e8", "#ff9214", "#ff40bf"];

/** Confetti drifting down behind everything. One still frame when motion is not wanted. */
function Drift() {
  const canvas = useRef(null);
  useEffect(() => {
    const c = canvas.current, ctx = c.getContext("2d");
    let w = 0, h = 0, frame = 0, alive = true;
    const bits = Array.from({ length: 70 }, (_, i) => ({ x: Math.random(), y: Math.random(), s: 4 + Math.random() * 7, v: 0.012 + Math.random() * 0.03, r: Math.random() * 6.3, vr: (Math.random() - 0.5) * 0.02, sway: Math.random() * 6.3, c: COLOURS[i % COLOURS.length], a: 0.25 + Math.random() * 0.45 }));
    const size = () => { const d = window.devicePixelRatio || 1; w = c.clientWidth; h = c.clientHeight; c.width = w * d; c.height = h * d; ctx.setTransform(d, 0, 0, d, 0, 0); };
    const draw = (move) => {
      ctx.clearRect(0, 0, w, h);
      for (const b of bits) {
        if (move) { b.y += b.v / 60; b.r += b.vr; b.sway += 0.01; if (b.y > 1.05) { b.y = -0.05; b.x = Math.random(); } }
        ctx.save(); ctx.globalAlpha = b.a; ctx.translate(b.x * w + Math.sin(b.sway) * 14, b.y * h); ctx.rotate(b.r); ctx.fillStyle = b.c; ctx.fillRect(-b.s / 2, -b.s / 5, b.s, b.s / 2.5); ctx.restore();
      }
    };
    const tick = () => { if (!alive) return; draw(true); frame = requestAnimationFrame(tick); };
    size(); window.addEventListener("resize", size);
    if (still()) draw(false); else frame = requestAnimationFrame(tick);
    return () => { alive = false; cancelAnimationFrame(frame); window.removeEventListener("resize", size); };
  }, []);
  return <canvas ref={canvas} className="drift" aria-hidden="true" />;
}

/** Counts up to `to` while the scene is on stage. */
function useCount(to, on, ms = 1100) {
  const [value, setValue] = useState(still() ? to : 0);
  useEffect(() => {
    if (!on || still()) { setValue(to); return undefined; }
    let frame; const start = performance.now();
    const step = (now) => { const t = Math.min(1, (now - start) / ms); setValue(to * (1 - Math.pow(1 - t, 3))); if (t < 1) frame = requestAnimationFrame(step); };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [to, on, ms]);
  return value;
}

function Race({ on }) {
  const n = useCount(11, on);
  return (
    <div className="scene race">
      <div className="scene-head"><span className="file">fib.py</span><span className="pill-hot">assembly</span></div>
      <div className="big">{n < 10 ? n.toFixed(1) : Math.round(n)}×<small>faster than CPython</small></div>
      <div className="lanes2">
        <div><span>Party</span><i className="track2"><b className="party" style={{ width: on ? "9.7%" : 0 }} /></i><em>0.011 s</em></div>
        <div><span>CPython</span><i className="track2"><b className="cpython" style={{ width: on ? "100%" : 0 }} /></i><em>0.113 s</em></div>
      </div>
      <div className="tiles2">
        <div><b>Same output</b><span>and the same exit code</span></div>
        <div><b>1.4 MB</b><span>of memory; CPython 15.7 MB</span></div>
        <div><b>0.19 s</b><span>to build</span></div>
      </div>
      <p className="measured">fib(30), measured in Mode on Apple silicon with Python 3.14. Your numbers will differ.</p>
    </div>
  );
}

const PY = ["def fib(n):", "    if n < 2:", "        return n", "    return fib(n - 1) + fib(n - 2)"];
// What Party writes for fib, from `python -m party fib.py -S`; grouped by the source line it came from.
const ASM = [
  [1, ["_py_fib:", "    stp x29, x30, [sp, #-16]!", "    mov x19, x0"]],
  [2, ["    cmp x19, #2", "    b.ge L4"]],
  [3, ["    mov x15, x19", "    b L3"]],
  [4, ["L4:", "    subs x14, x19, #1", "    mov x0, x14", "    bl _py_fib", "    mov x20, x0", "    subs x14, x19, #2", "    mov x0, x14", "    bl _py_fib", "    adds x15, x20, x0"]],
];

function Assembly({ on }) {
  const [line, setLine] = useState(2);
  useEffect(() => {
    if (!on || still()) return undefined;
    const timer = setInterval(() => setLine((l) => (l % 4) + 1), 1500);
    return () => clearInterval(timer);
  }, [on]);
  return (
    <div className="scene asm">
      <div className="split heads"><span className="file">fib.py</span><span className="file"><span className="arrow" aria-hidden="true">→ </span>what Party writes (ARM64)</span></div>
      <div className="split">
        <pre aria-label="Python">{PY.map((text, i) => <span key={i} className={i + 1 === line ? "hot" : ""}>{text}{"\n"}</span>)}</pre>
        <pre aria-label="The assembly Party writes for it">{ASM.map(([from, rows]) => <span key={from} className={from === line ? "hot" : ""}>{rows.join("\n")}{"\n"}</span>)}</pre>
      </div>
      <p className="measured">The assembly is what Party writes for this function, shortened: stack and overflow checks are left out here.</p>
    </div>
  );
}

function collatz(n) { let steps = 0; while (n !== 1) { n = n % 2 === 0 ? n / 2 : 3 * n + 1; steps += 1; } return steps; }

function Disco({ on }) {
  // real data: Collatz steps for 1..700 against log n, and the least-squares line through them
  const plot = useMemo(() => {
    const pts = []; let sxy = 0, sxx = 0, sx = 0, sy = 0;
    for (let n = 1; n <= 700; n += 1) { const x = Math.log(n), y = collatz(n); pts.push([x, y]); sx += x; sy += y; sxy += x * y; sxx += x * x; }
    const m = (pts.length * sxy - sx * sy) / (pts.length * sxx - sx * sx), b = (sy - m * sx) / pts.length;
    const X = (x) => 12 + (x / Math.log(700)) * 676, Y = (y) => 104 - (y / 150) * 96;
    return { dots: pts.map(([x, y]) => [X(x), Y(y)]), line: [X(0), Y(b), X(Math.log(700)), Y(m * Math.log(700) + b)] };
  }, []);
  return (
    <div className="scene disco2">
      <div className="scene-head"><span className="file">explore.ipynb</span><span className="pill-hot">Disco</span></div>
      <div className="cell2">
        <pre>race(longest, 300000)</pre>
        <div className="out2">
          <b>longest(300000) · 27.8× faster with Party</b>
          <div className="lanes2 slim">
            <div><span>Party</span><i className="track2"><b className="party" style={{ width: on ? "3.6%" : 0 }} /></i><em>41.4 ms</em></div>
            <div><span>CPython</span><i className="track2"><b className="cpython" style={{ width: on ? "100%" : 0 }} /></i><em>1.15 s</em></div>
          </div>
        </div>
      </div>
      <div className="cell2">
        <pre>{"import mlx.core as mx\nplt.scatter(mx.log(n), steps)"}</pre>
        <svg viewBox="0 0 700 110" preserveAspectRatio="xMidYMid meet" role="img" aria-label="A scatter plot of Collatz steps against log n with a fitted line">
          {plot.dots.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="1.5" fill="#e81ca2" opacity={on ? 0.85 : 0} style={{ transitionDelay: `${i * 1.2}ms` }} />)}
          <line x1={plot.line[0]} y1={plot.line[1]} x2={plot.line[2]} y2={plot.line[3]} stroke="#ffcb4b" strokeWidth="2" strokeLinecap="round" pathLength="1" strokeDasharray="1" strokeDashoffset={on ? 0 : 1} />
        </svg>
      </div>
      <p className="measured">The race was measured in a Disco notebook in Mode. The plot is drawn here from the same Collatz data.</p>
    </div>
  );
}

const SCENES = [
  { id: "race", name: "Race", icon: Flag, title: "Race your Python against CPython", text: "One click builds your file with Party, runs it beside CPython, and checks that both print the same thing.", Scene: Race },
  { id: "assembly", name: "Assembly", icon: Cpu, title: "See the machine code", text: "Every function says whether it became native code, and why not when it did not. The assembly is one tab away.", Scene: Assembly },
  { id: "disco", name: "Disco", icon: NotebookPen, title: "Notebooks with compiled loops", text: "Disco runs your cells on your own Python, so MLX, PyTorch and NumPy just work, and Party compiles the plain loops around them.", Scene: Disco },
];

export default function Welcome({ recents, open, pick, examples, tour, forget, error, covered }) {
  const [at, setAt] = useState(0);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || still()) return undefined;
    const timer = setInterval(() => setAt((i) => (i + 1) % SCENES.length), 7000);
    return () => clearInterval(timer);
  }, [held]);
  const scene = SCENES[at];
  return (
    <div className="launch" data-tauri-drag-region inert={!!covered}>
      <Drift />
      <div className="launch-grid">
        <section className="launch-left">
          <p className="its"><img src="/popper.svg" alt="" />It's Party</p>
          <h1>Mode</h1>
          <p className="tag">Python, compiled to native code.<br />See it, race it, share it.</p>
          {error && <pre className="err">{error}</pre>}
          <div className="launch-actions">
            <button className="hot" onClick={pick}><FolderOpen size={18} aria-hidden="true" />Open a folder<kbd>⌘O</kbd></button>
            <button className="ghost" onClick={examples}><Sparkles size={17} aria-hidden="true" />Try the examples</button>
          </div>
          <button className="tour-link" onClick={tour}><GraduationCap size={15} aria-hidden="true" />New here? Take the five-minute tour</button>
          <div className="launch-recent">
            <div className="label">Recent</div>
            {recents.length === 0 && <p className="none">Folders you open show up here.</p>}
            {recents.map((p) => (
              <div key={p} className="recent-row">
                <button className="recent" onClick={() => open(p)} title={p}><Folder size={16} aria-hidden="true" /><b>{basename(p)}</b><span>{dirname(p).replace(/^\/Users\/[^/]+/, "~")}</span></button>
                <button className="forget" aria-label={"Forget " + basename(p)} title="Forget" onClick={() => forget(p)}><X size={14} aria-hidden="true" /></button>
              </div>
            ))}
          </div>
        </section>

        <section className="stage" aria-roledescription="carousel" aria-label="What Mode does"
          onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
          <div className="stage-tabs" role="tablist" aria-label="Scenes">
            {SCENES.map((s, i) => <button key={s.id} role="tab" aria-selected={i === at} className={i === at ? "on" : ""} onClick={() => setAt(i)}><s.icon size={14} aria-hidden="true" />{s.name}</button>)}
          </div>
          <div className="stage-copy" key={scene.id + "-copy"}>
            <h2>{scene.title}</h2>
            <p>{scene.text}</p>
          </div>
          <div className="stage-window" role="tabpanel" aria-label={scene.name}>
            <div className="lights" aria-hidden="true"><i /><i /><i /></div>
            {SCENES.map((s, i) => <div key={s.id} className={"stage-scene" + (i === at ? " on" : "")} aria-hidden={i !== at}><s.Scene on={i === at} /></div>)}
          </div>
        </section>
      </div>
    </div>
  );
}
