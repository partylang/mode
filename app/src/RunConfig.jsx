// A run configuration: what a file is run with (its arguments) and what it is
// run on. Kept per file, so that Run on manage.py always means the same thing.
import { useEffect, useRef, useState } from "react";

export const ON = [
  ["party", "A Party build", "Build this file with Party and run the binary. Best for a program that is one file, or a few."],
  ["boost", "Python, with Party for its modules", "Run on your Python. Party compiles what it can of the project's own modules as they are imported. For servers and anything built on a framework."],
  ["python", "Python alone", "Run on your Python, without Party."],
];

/** Arguments as a shell would split them: spaces separate, quotes keep together, a backslash takes the next character as it is. */
export function parseArgs(text) {
  const out = [];
  let word = "", quote = null, started = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < text.length) { i += 1; word += text[i]; }
      else word += c;
    } else if (c === '"' || c === "'") { quote = c; started = true; }
    else if (c === "\\" && i + 1 < text.length) { i += 1; word += text[i]; started = true; }
    else if (/\s/.test(c)) { if (started || word) out.push(word); word = ""; started = false; }
    else { word += c; started = true; }
  }
  if (started || word) out.push(word);
  return { args: out, open: quote !== null };
}

/** What a file runs on when nothing was chosen: a Party build, unless Party could compile none of it. */
export function defaultOn(analysis) {
  if (!analysis || analysis.mode === "assembly" || analysis.mode === "syntax") return "party";
  return (analysis.functions || []).some((f) => f.compiled) ? "party" : "boost";
}

export default function RunConfig({ at, file, config, fallback, onChange, onRun, close, opener }) {
  const box = useRef(null), first = useRef(null);
  const [args, setArgs] = useState(config.args || "");
  const on = config.on || fallback;
  useEffect(() => {
    first.current?.focus();
    // A press on the button that opened this is that button's to answer: it closes what it opened.
    const away = (e) => { if (!box.current?.contains(e.target) && !(opener && e.target.closest?.(`[data-opens="${opener}"]`))) close(); };
    const key = (e) => { if (e.key === "Escape") close(); };
    window.addEventListener("mousedown", away); window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", key); };
  }, [close]);
  const parsed = parseArgs(args);
  const keep = (text) => { setArgs(text); onChange({ ...config, args: text }); };
  const move = (e) => {
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = ON[(ON.findIndex(([id]) => id === on) + step + ON.length) % ON.length][0];
    onChange({ ...config, args, on: next });
    box.current?.querySelector(`[data-on="${next}"]`)?.focus();
  };
  return (
    <div ref={box} className="runconfig" role="dialog" aria-label={`How ${file} runs`} style={{ right: at.right, top: at.top }}>
      <div className="label">Run {file}</div>
      <label>Arguments
        <input ref={first} type="text" value={args} placeholder="runserver 8000" spellCheck={false} autoComplete="off" onChange={(e) => keep(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !parsed.open) { e.preventDefault(); close(); onRun(); } }} />
        <span>{parsed.open ? "A quote is still open." : parsed.args.length === 0 ? "None. Quotes keep words together." : `${parsed.args.length} ${parsed.args.length === 1 ? "argument" : "arguments"}: ${parsed.args.map((a) => JSON.stringify(a)).join(" ")}`}</span>
      </label>
      <div role="radiogroup" aria-label="Run on" onKeyDown={move}>
        <div className="label" style={{ margin: "2px 0 4px" }}>Run on</div>
        {ON.map(([id, name, text]) => (
          <button key={id} type="button" role="radio" aria-checked={on === id} data-on={id} tabIndex={on === id ? 0 : -1} className={"on-choice" + (on === id ? " on" : "")} onClick={() => onChange({ ...config, args, on: id })}>
            <b>{name}{!config.on && id === fallback ? <small> (chosen for this file)</small> : null}</b><span>{text}</span>
          </button>
        ))}
      </div>
      <p className="muted">A run goes on until the program ends or you stop it. A race always uses a Party build against CPython, with the same arguments.</p>
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="secondary" onClick={close}>Done</button>
        <button className="primary" disabled={parsed.open} onClick={() => { close(); onRun(); }}>Run</button>
      </div>
    </div>
  );
}
