// The Terminal tool window: the user's own login shell in the opened folder,
// drawn by xterm.js. The shell runs in the app (src-tauri/src/terminal.rs) on
// a pseudo-terminal; what it prints arrives as "terminal-output" events and its
// end as "terminal-exit". A terminal keeps its shell and its scrollback while
// the window is hidden, and ends when it is closed or another folder is opened.
import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { call, isApp, listen } from "./api.js";

const encoder = new TextEncoder();
// Bytes travel as base64 in both directions: a key or a program may send any byte.
const toBase64 = (bytes) => { let text = ""; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(text); };
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const tell = (command, args) => call(command, args).catch(() => {});
const note = (text) => `\r\n\x1b[2m${text}\x1b[0m\r\n`;

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
/** xterm's colours, read from the variables of terminal.css and index.css as they are right now. */
function colours(el) {
  const style = getComputedStyle(el);
  const value = (name) => style.getPropertyValue(name).trim();
  // xterm wants plain colours, so the see-through ones are made here from the theme's own: #rrggbb plus an alpha.
  const tint = (name, alpha) => { const hex = value(name); return /^#[0-9a-f]{6}$/i.test(hex) ? hex + alpha : hex; };
  const light = document.documentElement.dataset.scheme === "light";
  const all = {
    background: value("--code"), foreground: value("--code-ink"), cursor: value("--term-cursor"), cursorAccent: value("--code"), selectionBackground: tint("--accent", light ? "47" : "8c"),
    scrollbarSliderBackground: tint("--code-ink", "33"), scrollbarSliderHoverBackground: tint("--code-ink", "66"), scrollbarSliderActiveBackground: tint("--code-ink", "66"),
  };
  for (const name of NAMES) {
    all[name] = value("--term-" + name);
    all["bright" + name[0].toUpperCase() + name.slice(1)] = value("--term-bright-" + name);
  }
  return all;
}

/** One terminal: an xterm screen and, in the app, the shell called `id`. */
function Screen({ id, name, shown, theme }) {
  const host = useRef(null);
  const live = useRef(null);

  useEffect(() => {
    const el = host.current;
    const term = new XTerm({
      fontFamily: getComputedStyle(el).getPropertyValue("--mono").trim() || "Menlo, monospace", fontSize: 12, lineHeight: 1.2,
      cursorBlink: true, scrollback: 5000, macOptionClickForcesSelection: true, theme: colours(el),
    });
    const fitter = new FitAddon();
    term.loadAddon(fitter);
    term.open(el);
    // Fits the rows and columns to the room there is; a hidden window has none, and is left as it was.
    const size = () => { if (el.clientWidth > 0 && el.clientHeight > 0) { try { fitter.fit(); } catch { /* not laid out yet */ } } };
    size();
    live.current = { term, size, paint: () => { term.options.theme = colours(el); } };

    let state = "starting";   // then "running", then "ended"; Enter starts an ended one again
    let gone = false, drawn = 0;
    const start = async () => {
      state = "starting"; drawn = 0;
      const asked = { cols: term.cols, rows: term.rows };
      try {
        await call("terminal_open", { id, ...asked });
        state = "running";
        if (term.cols !== asked.cols || term.rows !== asked.rows) tell("terminal_resize", { id, cols: term.cols, rows: term.rows });
      } catch (e) {
        state = "ended";
        if (!gone) term.write(note(`${e}`) + note("Press Enter to try again."));
      }
    };
    // Cmd+C copies what is selected (xterm fills the clipboard in its "copy" handler); with nothing selected, and for
    // Cmd+V, the key goes on to the Edit menu, whose Copy and Paste reach xterm as the page's own events.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown" || !e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== "c" || !term.hasSelection()) return true;
      if (document.execCommand("copy")) e.preventDefault();
      return false;
    });
    const type = (bytes) => { if (state === "running") tell("terminal_write", { id, data: toBase64(bytes) }); };
    const typed = [
      term.onData((text) => {
        if (state === "ended") { if (text === "\r") { term.reset(); start(); } return; }
        type(encoder.encode(text));
      }),
      term.onBinary((text) => type(Uint8Array.from(text, (c) => c.charCodeAt(0)))),
      term.onResize(({ cols, rows }) => { if (state === "running") tell("terminal_resize", { id, cols, rows }); }),
    ];

    // Listening comes first, so that the shell's first words are not missed.
    const stops = [];
    const opening = (async () => {
      stops.push(await listen("terminal-output", (m) => {
        if (m.id !== id || gone) return;
        const bytes = fromBase64(m.data);
        // The app holds a program back when too much of its output is still undrawn: say what has been drawn.
        term.write(bytes, () => { drawn += bytes.length; if (drawn >= 32768) { tell("terminal_read", { id, bytes: drawn }); drawn = 0; } });
      }));
      stops.push(await listen("terminal-exit", (m) => {
        if (m.id !== id || gone) return;
        state = "ended";
        term.write(note("The shell ended. Press Enter to start a new one."));
      }));
      if (!gone) await start();
    })().catch(() => {});

    let frame = 0;
    const watch = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(size); });
    watch.observe(el);

    return () => {
      gone = true; live.current = null;
      cancelAnimationFrame(frame); watch.disconnect();
      typed.forEach((t) => t.dispose());
      // Closing waits for an opening that is still on its way, so that the shell cannot outlive the screen.
      opening.finally(() => { stops.forEach((stop) => stop()); tell("terminal_close", { id }); });
      term.dispose();
    };
  }, [id]);

  useEffect(() => { if (shown && live.current) { live.current.size(); live.current.term.focus(); } }, [shown]);
  // The page's variables change just after this runs (the app sets the theme in its own effect): read them on the next frame.
  useEffect(() => { const frame = requestAnimationFrame(() => live.current?.paint()); return () => cancelAnimationFrame(frame); }, [theme]);

  return <div ref={host} className={"screen" + (shown ? "" : " behind")} role="tabpanel" aria-label={name} aria-hidden={!shown} />;
}

function Terminals({ theme, visible }) {
  const [list, setList] = useState([]);   // {id, name}
  const [active, setActive] = useState(null);
  const made = useRef(0);

  const add = () => {
    made.current += 1;
    const id = `t${Date.now().toString(36)}-${made.current}`;
    setList((all) => [...all, { id, name: `Shell ${made.current}` }]);
    setActive(id);
  };
  const close = (id) => {
    const at = list.findIndex((t) => t.id === id);
    const rest = list.filter((t) => t.id !== id);
    setList(rest);
    if (active === id) setActive(rest[Math.min(at, rest.length - 1)]?.id ?? null);
  };
  // The first shell starts when the window is first looked at, not before.
  useEffect(() => { if (visible && made.current === 0) add(); }, [visible]);

  return (
    <div className="terminals">
      <div className="screens">
        {list.map((t) => <Screen key={t.id} id={t.id} name={t.name} theme={theme} shown={visible && t.id === active} />)}
        {list.length === 0 && made.current > 0 && (
          <div className="none"><span>No terminal is open.</span><button className="new" autoFocus onClick={add}><Plus size={14} aria-hidden="true" />New terminal</button></div>
        )}
      </div>
      <div className="list">
        <div className="entries" role="tablist" aria-label="Terminals" aria-orientation="vertical">
          {list.map((t) => (
            <div key={t.id} role="presentation" className={"entry" + (t.id === active ? " on" : "")}>
              <button className="name" role="tab" aria-selected={t.id === active} title={t.name} onClick={() => setActive(t.id)}>{t.name}</button>
              <button className="x" aria-label={"Close " + t.name} title={"Close " + t.name} onClick={() => close(t.id)}><X size={13} aria-hidden="true" /></button>
            </div>
          ))}
        </div>
        <button className="new" aria-label="New terminal" title="New terminal" onClick={add}><Plus size={14} aria-hidden="true" />New</button>
      </div>
    </div>
  );
}

/** The app mounts this once and hides it with CSS; `visible` says whether it can be seen. */
export default function Terminal({ root, theme, visible }) {
  if (!isApp) return <div className="pane"><span className="dim">The terminal runs a real shell, so it needs the Mode app. This browser preview has none.</span></div>;
  // Another folder: the terminals of the old one close, and a fresh one starts in the new.
  return <Terminals key={root} theme={theme} visible={visible} />;
}
