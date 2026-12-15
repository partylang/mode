// The bar along the bottom: where you are, and what the file runs on.
import { GitBranch } from "lucide-react";

const MODES = { assembly: ["assembly", "The whole program compiles to native code."], hybrid: ["Python + assembly", "Runs on CPython, with the functions Party can compile as native code."], syntax: ["syntax error", "Python cannot parse this file."], noparty: ["no Party", "Party is not available in this Python."], error: ["error", "Party could not look at this file."] };

export default function StatusBar({ root, path, cursor, git, env, analysis, dirty, kernel, onEnv, onProblems, onCrumb }) {
  const project = root ? root.split("/").pop() : "";
  const parts = path ? path.split("/") : [];
  const problems = analysis ? (analysis.reason ? 1 : 0) + (analysis.functions || []).filter((f) => f.compiled === false).length : 0;
  const mode = analysis && MODES[analysis.mode];
  return (
    <footer className="statusbar">
      <nav className="crumbs" aria-label="Path">
        <button onClick={() => onCrumb("")} title={root}>{project}</button>
        {parts.map((p, i) => <span key={i}><span className="sep" aria-hidden="true">›</span>{i === parts.length - 1 ? <b>{p}{dirty ? " •" : ""}</b> : <button onClick={() => onCrumb(parts.slice(0, i + 1).join("/"))}>{p}</button>}</span>)}
      </nav>
      <span className="grow" />
      {git?.branch && <span className="cell" title={`git branch ${git.branch}`}><GitBranch size={12} aria-hidden="true" />{git.branch}</span>}
      {kernel && <span className="cell" title="The Disco kernel of this notebook">{kernel}</span>}
      {mode && <button className="cell" title={mode[1]} onClick={onProblems}><span className={"dot " + analysis.mode} aria-hidden="true" />{mode[0]}{problems > 0 ? ` · ${problems} ${problems === 1 ? "note" : "notes"}` : ""}</button>}
      {cursor && path && <span className="cell" title="Line and column">{cursor.line}:{cursor.column}{cursor.selected ? ` (${cursor.selected} selected)` : ""}</span>}
      {path && <span className="cell">UTF-8</span>}
      {path?.endsWith(".py") && <span className="cell">4 spaces</span>}
      <button className="cell" onClick={onEnv} title={env?.python?.path ? `${env.python.path}. Click to choose another Python.` : "Choose a Python"}>
        {env ? (env.env ? `Python ${env.env.python}${env.env.venv ? " (venv)" : ""}${env.env.party ? " · Party " + env.env.party : " · no Party"}` : "Python not found") : "Looking for Python…"}
      </button>
    </footer>
  );
}
