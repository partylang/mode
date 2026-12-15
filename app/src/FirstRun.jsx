// The first time Mode opens: say hello, pick a theme, check the machine, and
// offer the tour. Shown over the launch screen; Help > Welcome brings it back.
import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CircleAlert, FolderOpen, GraduationCap, LoaderCircle } from "lucide-react";
import { ThemeGrid } from "./Themes.jsx";
import { call } from "./api.js";

function Check3({ state, title, text }) {
  return (
    <div className={"setup-row " + state}>
      {state === "ok" ? <Check size={18} aria-hidden="true" /> : state === "wait" ? <LoaderCircle size={18} aria-hidden="true" className="spin" /> : <CircleAlert size={18} aria-hidden="true" />}
      <div><b>{title}</b><span>{text}</span></div>
    </div>
  );
}

export default function FirstRun({ theme, onTheme, onTour, onOpen, close }) {
  const [at, setAt] = useState(0);
  const [env, setEnv] = useState(null);
  useEffect(() => { call("environment").then(setEnv, () => setEnv({ env: null, python: { path: "python3" } })); }, []);
  const found = env?.env;
  const arm = found?.machine ? /aarch64|arm64/.test(found.machine) : null;
  const pages = [
    <div key="hello" className="first-page hello">
      <p className="its"><img src="/popper.svg" alt="" />It's Party</p>
      <h2 className="mode">Mode</h2>
      <p>Mode is the editor for Party, the compiler that turns Python into native code. You write ordinary Python. Mode shows you what became machine code, races it against CPython, and gives you notebooks where the loops are compiled.</p>
      <p className="quiet">Three quick things, then you are in.</p>
    </div>,
    <div key="theme" className="first-page">
      <h2>Pick a look</h2>
      <p>You can change it any time from the toolbar.</p>
      <ThemeGrid value={theme} onPick={onTheme} />
    </div>,
    <div key="setup" className="first-page">
      <h2>Your setup</h2>
      <p>Party builds with the Python you already have. Here is what Mode found on this Mac.</p>
      <div className="setup">
        <Check3 state={!env ? "wait" : found ? (found.recentEnough ? "ok" : "warn") : "warn"} title={!env ? "Looking for Python…" : found ? `Python ${found.python}` : "No Python found"}
          text={!env ? "" : found ? (found.recentEnough ? found.executable : "Party needs Python 3.12 or newer. Install one, for example with: brew install python") : "Install Python 3.12 or newer, for example with: brew install python"} />
        <Check3 state={!env ? "wait" : found?.party ? "ok" : "warn"} title={!env ? "Looking for Party…" : found?.party ? `Party ${found.party}` : "Party is not in that Python yet"}
          text={!env ? "" : found?.party ? "Ready to compile." : "No problem: when you open a folder, Mode offers to set Party up in the folder's own .venv."} />
        {arm !== null && <Check3 state={arm ? "ok" : "warn"} title={arm ? "Apple silicon" : "Not an ARM64 Python"} text={arm ? "Party writes ARM64 code, which is what this Mac runs." : "Party writes ARM64 code. Use a native Python on an Apple silicon Mac."} />}
      </div>
    </div>,
    <div key="go" className="first-page hello">
      <GraduationCap size={54} aria-hidden="true" className="cap" />
      <h2>Take the five-minute tour?</h2>
      <p>Learn Mode opens a small example project and walks you through it in the real editor: run a program, race it, read the assembly, and try a notebook.</p>
      <div className="row" style={{ justifyContent: "center", marginTop: 6 }}>
        <button className="hot" onClick={onTour}><GraduationCap size={18} aria-hidden="true" />Start the tour</button>
        <button className="ghost" onClick={onOpen}><FolderOpen size={17} aria-hidden="true" />Open my own folder</button>
      </div>
      <button className="later" onClick={close}>Not now, just look around</button>
    </div>,
  ];
  const last = at === pages.length - 1;
  return (
    <div className="first" role="dialog" aria-modal="true" aria-label="Welcome to Mode" onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
      <div className="first-card">
        {pages[at]}
        <footer>
          <button className="ghost small" onClick={() => setAt(at - 1)} disabled={at === 0}><ArrowLeft size={15} aria-hidden="true" />Back</button>
          <div className="first-dots" aria-label={`Page ${at + 1} of ${pages.length}`}>{pages.map((_, i) => <i key={i} className={i === at ? "on" : ""} />)}</div>
          {last ? <button className="ghost small" onClick={close}>Close</button> : <button className="hot small" autoFocus onClick={() => setAt(at + 1)}>Next<ArrowRight size={15} aria-hidden="true" /></button>}
        </footer>
      </div>
    </div>
  );
}
