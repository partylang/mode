// Mode's window, laid out like an IDE: a toolbar in the title bar, tool
// windows on the left (Project, Find, Packages), at the bottom (Terminal,
// Output, Problems, Assembly) and on the right (Run, Race), the editor in the
// middle, and a status bar.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, FilePlus, Flag, Folder, FolderOpen, FolderTree, GitBranch, GraduationCap, ListX, Minus, Palette as PaletteIcon, ScrollText, NotebookPen, Package, Play, Search, Settings, Share2, Square, SquareTerminal, TextSearch, X, Zap } from "lucide-react";
import Editor, { languageOf } from "./Editor.jsx";
import Disco, { EXAMPLE } from "./Disco.jsx";
import Find from "./Find.jsx";
import FirstRun from "./FirstRun.jsx";
import { Coach, LESSONS } from "./Learn.jsx";
import ThemeSheet from "./Themes.jsx";
import { applyTheme, AUTO, themeOf, watchSystem } from "./themes.js";
import Palette from "./Palette.jsx";
import RunConfig, { defaultOn, parseArgs } from "./RunConfig.jsx";
import StatusBar from "./StatusBar.jsx";
import Tree, { Menu } from "./Tree.jsx";
import Welcome from "./Welcome.jsx";
import { RaceTool, RunTool, saveCard } from "./Tools.jsx";
import { call, isApp, on } from "./api.js";
import { useUpdater } from "./updater.js";
import UpdateNotice from "./UpdateNotice.jsx";
import { basename, dirname } from "./format.js";

const Terminal = lazy(() => import("./Terminal.jsx"));

const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const TIER = { party: "Party's own module", local: "a file next to the program", cpython: "runs on CPython", missing: "not installed" };
const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._\-[\],=<>~!]*$/;
const BOTTOM = [["terminal", "Terminal"], ["output", "Output"], ["problems", "Problems"], ["assembly", "Assembly"]];

function SettingsSheet({ settings, save, close }) {
  const [draft, setDraft] = useState(settings);
  const field = (key, label, hint, placeholder) => (
    <label>{label}<span>{hint}</span><input type="text" value={draft[key] ?? ""} placeholder={placeholder} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} /></label>
  );
  return (
    <div className="modal" role="dialog" aria-label="Settings" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="sheet">
        <h2>Settings</h2>
        {field("pythonPath", "Python", "The Python that Party builds with. Empty: .venv in the folder, then python3. Party needs 3.12 or newer.", "/path/to/python")}
        {field("partyPath", "Party checkout", "A folder that holds the party package, when Party is not installed in that Python.", "/path/to/party")}
        {field("timeoutSeconds", "Race timeout", "Seconds after which a race is stopped. A run goes on until it ends or you stop it.", "60")}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="secondary" onClick={close}>Cancel</button>
          <button className="primary" onClick={() => save({ ...draft, timeoutSeconds: Number(draft.timeoutSeconds) || null })}>Save</button>
        </div>
      </div>
    </div>
  );
}

function Confirm({ title, body, action, run, close }) {
  const ok = useRef(null);
  useEffect(() => { ok.current?.focus(); }, []);
  return (
    <div className="modal" role="alertdialog" aria-label={title} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="sheet" style={{ width: "min(420px, 92vw)" }}>
        <h2>{title}</h2>
        <p className="muted">{body}</p>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="secondary" onClick={close}>Cancel</button>
          <button ref={ok} className="primary" onClick={() => { close(); run(); }}>{action}</button>
        </div>
      </div>
    </div>
  );
}

/** A bar between two panes that is dragged to resize one of them. */
function Divider({ side, value, set, min, max }) {
  const drag = (e) => {
    e.preventDefault();
    const from = side === "bottom" ? e.clientY : e.clientX, start = value;
    const move = (m) => {
      const now = side === "bottom" ? m.clientY : m.clientX;
      const delta = side === "left" ? now - from : from - now;
      set(Math.max(min, Math.min(max, start + delta)));
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); document.body.classList.remove("dragging"); };
    document.body.classList.add("dragging");
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  const step = (e) => {
    const grow = side === "bottom" ? e.key === "ArrowUp" : side === "left" ? e.key === "ArrowRight" : e.key === "ArrowLeft";
    const shrink = side === "bottom" ? e.key === "ArrowDown" : side === "left" ? e.key === "ArrowLeft" : e.key === "ArrowRight";
    if (grow || shrink) { e.preventDefault(); set(Math.max(min, Math.min(max, value + (grow ? 16 : -16)))); }
  };
  return <div className={"divider " + side} role="separator" tabIndex={0} aria-orientation={side === "bottom" ? "horizontal" : "vertical"} aria-label={`Resize the ${side} panel`} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} onPointerDown={drag} onKeyDown={step} />;
}

export default function App() {
  const [theme, setTheme] = useState(() => stored("mode.theme", AUTO));       // a theme id, or "auto"
  const [look, setLook] = useState(() => themeOf(theme).id);                  // the theme that is on the page now
  const [showThemes, setShowThemes] = useState(false);
  const [learn, setLearn] = useState(() => ({ on: false, step: 0, done: [], small: false, ...stored("mode.learn", {}) }));
  const [first, setFirst] = useState(() => !stored("mode.onboarded", false));
  const [configs, setConfigs] = useState(() => stored("mode.run", {}));       // run configurations, by folder and file
  const [showConfig, setShowConfig] = useState(null);                          // where the popover hangs: {right, top}
  const [settings, setSettings] = useState(() => stored("mode.settings", { pythonPath: "", partyPath: "", timeoutSeconds: null }));
  const [recents, setRecents] = useState(() => stored("mode.recents", []));
  const [layout, setLayout] = useState(() => ({ left: "project", leftWidth: 260, right: true, rightWidth: 340, bottom: null, bottomHeight: 260, ...stored("mode.layout", {}) }));
  const [root, setRoot] = useState(null);
  const [files, setFiles] = useState([]);
  const [git, setGit] = useState(null);
  const [env, setEnv] = useState(null);
  const [tabs, setTabs] = useState([]);              // {path, text, dirty}
  const [active, setActive] = useState(null);
  const [analyses, setAnalyses] = useState({});
  const [session, setSession] = useState(null);
  const [tool, setTool] = useState("run");
  const [asm, setAsm] = useState(null);              // {path, ok, text}
  const [pip, setPip] = useState(null);              // {name, asking, running, output}
  const [wanted, setWanted] = useState("");          // the package name typed into Packages
  const [jump, setJump] = useState(null);            // {path, line, n}
  const [cursor, setCursor] = useState(null);
  const [palette, setPalette] = useState(null);      // "all" | "files" | "actions" | "text"
  const [findKey, setFindKey] = useState(0);
  const [command, setCommand] = useState(null);      // for the notebook that is open: {path, name, n}
  const [projectMenu, setProjectMenu] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const upd = useUpdater();
  const [said, setSaid] = useState("");              // the answer to "Check for Updates…" when there is nothing to install
  const tabsNow = useRef(tabs); tabsNow.current = tabs;
  const [showSettings, setShowSettings] = useState(false);
  const [terminalEver, setTerminalEver] = useState(false);
  const [error, setError] = useState("");
  const texts = useRef({});
  const pane = useRef(null);
  const saved = useRef({});             // what is on disk, to know whether a tab has changes

  useEffect(() => {
    setLook(applyTheme(theme).id); keep("mode.theme", theme);
    return theme === AUTO ? watchSystem(() => setLook(applyTheme(AUTO).id)) : undefined;
  }, [theme]);
  useEffect(() => { keep("mode.learn", learn); }, [learn]);
  useEffect(() => { keep("mode.run", configs); }, [configs]);
  /** Tells the tour that something happened; if it is what the current step waits for, the step is done. */
  const note = useCallback((name) => setLearn((l) => {
    const lesson = LESSONS[l.step];
    return l.on && lesson && lesson.event === name ? { ...l, done: [...new Set([...l.done, lesson.id])], step: l.step + 1 } : l;
  }), []);
  useEffect(() => { document.documentElement.classList.toggle("in-app", isApp); }, []);
  useEffect(() => { keep("mode.layout", layout); }, [layout]);
  useEffect(() => on("session", (s) => setSession((old) => (!old || s.id >= old.id ? s : old))), []);

  const tab = tabs.find((t) => t.path === active) || null;
  const isPython = !!tab && tab.path.endsWith(".py");
  const isNotebook = !!tab && tab.path.endsWith(".ipynb");
  const analysis = tab ? analyses[tab.path] : null;
  const can = isPython && env && !env.problem;
  const busy = session?.phase === "building" || session?.phase === "running";
  const busyNow = useRef(busy); busyNow.current = busy;
  const configKey = tab ? root + "\n" + tab.path : null;
  const config = (configKey && configs[configKey]) || {};                      // {args: text, on} as the user set them
  const runOn = config.on || defaultOn(analysis);
  const runArgs = parseArgs(config.args || "").args;
  const bottom = layout.bottom;
  const set = (change) => setLayout((old) => ({ ...old, ...change }));
  const showBottom = useCallback((name) => { if (name === "terminal") setTerminalEver(true); setLayout((old) => ({ ...old, bottom: name })); }, []);
  const toggleBottom = (name) => { note("bottom:" + name); if (bottom === name) set({ bottom: null }); else showBottom(name); };
  const toggleLeft = (name) => set({ left: layout.left === name ? null : name });
  useEffect(() => { if (bottom === "terminal") setTerminalEver(true); }, [bottom]);

  const refreshEnv = useCallback(async () => { setEnv(await call("environment")); }, []);
  const refreshFiles = useCallback(async () => {
    try { setFiles((await call("list_files")) || []); } catch { /* no folder yet */ }
    try { setGit((await call("git_info")) || null); } catch { setGit(null); }
  }, []);
  const analyze = useCallback(async (path) => {
    if (!path.endsWith(".py")) return null;
    try { const a = await call("analyze", { path }); setAnalyses((all) => ({ ...all, [path]: a })); return a; } catch (e) { setAnalyses((all) => ({ ...all, [path]: { mode: "error", reason: { line: 1, message: String(e) }, functions: [], imports: [], race: { safe: true, unsafe: [], differs: [] } } })); return null; }
  }, []);

  // what is on disk can change behind the window: look again when it comes back to the front, and after a run
  useEffect(() => {
    if (!root) return undefined;
    const look = () => refreshFiles();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [root, refreshFiles]);
  useEffect(() => {
    if (session?.phase !== "done") return;
    if (session.kind === "run" && session.party?.status === "finished") note("ran");
    if (session.kind === "race" && session.same) note("raced");
  }, [session?.phase, session?.id, note]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (palette) note("palette"); }, [palette, note]);
  useEffect(() => { if (root && session && (session.phase === "done" || session.phase === "failed")) refreshFiles(); }, [root, session?.phase, session?.id, refreshFiles]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function openFolder(path) {
    try {
      setError("");
      await call("set_settings", { settings });
      const real = await call("open_folder", { path });
      setLayout((l) => ({ ...l, left: "project" }));
      setRoot(real); setTabs([]); setActive(null); setAnalyses({}); setSession(null); setAsm(null); setGit(null); setCursor(null);
      const next = [real, ...recents.filter((p) => p !== real)].slice(0, 8);
      setRecents(next); keep("mode.recents", next);
      await refreshFiles();
      refreshEnv();
    } catch (e) { setError(String(e)); }
  }
  const launched = useRef(false);
  useEffect(() => {
    if (launched.current) return;
    launched.current = true;
    call("launch_folder").then((path) => { if (path) openFolder(path); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pickFolder = async () => { const path = await call("pick_folder"); if (path) openFolder(path); };
  const openExamples = async (file = "fib.py") => { try { await openFolder(await call("open_examples")); if (file) openFile(file); return true; } catch (e) { setError(String(e)); return false; } };
  const onboarded = () => { keep("mode.onboarded", true); setFirst(false); };
  const startTour = async () => { onboarded(); setLearn({ on: true, step: 0, done: [], small: false }); await openExamples(null); };
  /** What a button in the tour asks for: an example file (opening the examples first if this is another project), or the folder picker. */
  const tourAct = async (what) => {
    if (what.folder) { pickFolder(); return; }
    if (files.some((f) => f.path === what.open)) openFile(what.open);
    else await openExamples(what.open);
  };
  const pickTheme = (id) => { setTheme(id); note("theme"); };
  async function setupFolder() {
    setPip({ name: "Party", setup: true, running: true, output: "" }); showBottom("output");
    try { const got = await call("setup_folder"); setPip({ name: "Party", setup: true, done: true, ok: got.ok, output: got.output }); await refreshEnv(); await refreshFiles(); setAnalyses({}); if (tab) analyze(tab.path); } catch (e) { setPip({ name: "Party", setup: true, done: true, ok: false, output: String(e) }); }
  }
  const saveSettings = async (next) => { setSettings(next); keep("mode.settings", next); setShowSettings(false); await call("set_settings", { settings: next }); await refreshEnv(); setAnalyses({}); if (tab) analyze(tab.path); };

  async function openFile(path, line) {
    if (!tabs.some((t) => t.path === path)) {
      try {
        const text = await call("read_file", { path });
        texts.current[path] = text; saved.current[path] = text;
        setTabs((all) => (all.some((t) => t.path === path) ? all : [...all, { path, text, dirty: false }]));
      } catch (e) { setError(String(e)); return; }
    }
    setActive(path); setCursor(null); note("opened:" + basename(path));
    if (line) setJump({ path, line, n: Date.now() });
    if (!analyses[path]) analyze(path);
  }
  const closeTab = (path) => { setTabs((all) => all.filter((t) => t.path !== path)); delete texts.current[path]; if (active === path) setActive(tabs.filter((t) => t.path !== path).at(-1)?.path ?? null); };
  const markDirty = (path, dirty) => setTabs((all) => all.map((t) => (t.path === path && t.dirty !== dirty ? { ...t, dirty } : t)));
  async function save(path) {
    try { const text = texts.current[path]; await call("write_file", { path, text }); saved.current[path] = text; markDirty(path, texts.current[path] !== text); await analyze(path); refreshFiles(); return true; } catch (e) { setError(String(e)); return false; }
  }
  const saveActive = () => { if (!tab) return; if (isNotebook) setCommand({ path: tab.path, name: "save", n: Date.now() }); else save(tab.path); };

  /** Makes a file or a folder. Without a path it picks a free name at the top of the project. */
  async function create(kind, path) {
    let name = path;
    if (!name) {
      const taken = new Set(files.map((f) => f.path));
      let n = 1;
      do { name = kind === "notebook" ? `disco-${n}.ipynb` : `untitled-${n}.py`; n += 1; } while (taken.has(name));
    }
    try {
      if (kind === "folder") { await call("make_folder", { path: name }); await refreshFiles(); return; }
      const text = name.endsWith(".ipynb") ? EXAMPLE : name.endsWith(".py") && !path ? 'print("Hello from Party")\n' : "";
      await call("write_file", { path: name, text, create: true });
      await refreshFiles();
      openFile(name);
    } catch (e) { setError(String(e)); }
  }
  async function rename(path, to) {
    try {
      const next = await call("rename_path", { path, to });
      const moved = (p) => (p === path ? next : p.startsWith(path + "/") ? next + p.slice(path.length) : p);
      for (const store of [texts.current, saved.current]) for (const old of Object.keys(store)) { const now = moved(old); if (now !== old) { store[now] = store[old]; delete store[old]; } }
      setTabs((all) => all.map((t) => ({ ...t, path: moved(t.path) })));
      setActive((a) => (a ? moved(a) : a));
      setAnalyses({});
      await refreshFiles();
      const now = active ? moved(active) : null;
      if (now) analyze(now);
    } catch (e) { setError(String(e)); }
  }
  const trash = (f) => setConfirm({
    title: `Move ${f.name} to the Trash?`, body: f.dir ? "The folder and everything in it go to the Trash. You can put them back from there." : "You can put it back from the Trash.", action: "Move to Trash",
    run: async () => {
      try {
        await call("trash_path", { path: f.path });
        for (const t of tabs) if (t.path === f.path || t.path.startsWith(f.path + "/")) closeTab(t.path);
        await refreshFiles();
      } catch (e) { setError(String(e)); }
    },
  });

  async function launch(kind, force) {
    if (isNotebook && kind === "run") { setCommand({ path: tab.path, name: "runAll", n: Date.now() }); return; }
    if (!can) return;
    setTool(kind); set({ right: true });
    if (tab.dirty && !(await save(tab.path))) return;
    if (kind === "race" && !force) {
      const a = (await analyze(tab.path)) || analysis;
      if (a && !a.race.safe) { setSession(null); return; }   // the panel lists why, and offers "Race anyway"
    }
    showBottom("output");
    try { await call("start", { kind, path: tab.path, args: runArgs, on: kind === "race" ? "party" : runOn }); } catch (e) { setError(String(e)); }
  }
  const stop = () => call("stop");

  // ---- updates of Mode itself ---------------------------------------------
  /** Before an update is installed and Mode starts again: every file with changes is saved, and the running program is stopped. */
  upd.before = async () => {
    for (const t of tabsNow.current.filter((x) => x.dirty)) {
      if (t.path.endsWith(".ipynb")) setCommand({ path: t.path, name: "save", n: Date.now() });   // the notebook writes itself
      else if (!(await save(t.path))) throw new Error(`${basename(t.path)} could not be saved`);
    }
    for (let i = 0; i < 40 && tabsNow.current.some((x) => x.dirty); i += 1) await new Promise((r) => setTimeout(r, 100));
    const left = tabsNow.current.filter((x) => x.dirty);
    if (left.length) throw new Error(`${basename(left[0].path)} could not be saved`);
    if (busyNow.current) await stop();
  };
  const checkUpdates = async () => {
    setSaid("Looking for a newer Mode…");
    const answer = await upd.checkNow();
    setSaid(answer === "none" ? "Mode is up to date." : answer === "off" ? "This build of Mode does not update itself." : answer === "error" ? "Mode could not look for an update. Are you online?" : "");
  };
  useEffect(() => { if (!said || said.endsWith("…")) return undefined; const t = setTimeout(() => setSaid(""), 6000); return () => clearTimeout(t); }, [said]);
  const reveal = (line) => tab && setJump({ path: tab.path, line, n: Date.now() });

  useEffect(() => {
    if (bottom !== "assembly" || !isPython || (asm && asm.path === tab.path && asm.stamp === tab.dirty)) return undefined;
    let stale = false;
    setAsm({ path: tab.path, stamp: tab.dirty, loading: true });
    call("assembly", { path: tab.path }).then((a) => !stale && setAsm({ path: tab.path, stamp: tab.dirty, ...a }), (e) => !stale && setAsm({ path: tab.path, stamp: tab.dirty, ok: false, text: String(e) }));
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bottom, active, analysis]);

  async function install(name) {
    setPip({ name, running: true, output: "" }); showBottom("output");
    try { const got = await call("pip_install", { name }); setPip({ name, done: true, ok: got.ok, output: got.output }); await refreshEnv(); if (tab) analyze(tab.path); } catch (e) { setPip({ name, done: true, ok: false, output: String(e) }); }
  }

  // the Output window follows what is being written, unless the reader has scrolled up to look at something
  const follow = useRef(true);
  useEffect(() => {
    const el = pane.current;
    if (!el) return undefined;
    const scrolled = () => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
    el.addEventListener("scroll", scrolled);
    return () => el.removeEventListener("scroll", scrolled);
  }, [bottom]);
  useEffect(() => { const el = pane.current; if (el && follow.current && bottom === "output") el.scrollTop = el.scrollHeight; }, [session?.party?.stdout, bottom]);

  const marks = useMemo(() => (analysis?.functions || []).map((f) => ({ line: f.line, compiled: f.compiled, why: f.why })), [analysis]);
  const problems = useMemo(() => (analysis?.reason && !analysis.reason.file ? [{ line: analysis.reason.line, message: analysis.reason.message, severity: analysis.mode === "syntax" ? "error" : "info" }] : []), [analysis]);
  const notes = analysis ? (analysis.reason ? 1 : 0) + (analysis.functions || []).filter((f) => f.compiled === false).length : 0;
  const done = session?.kind === "race" && session.phase === "done" && session.same && session.speedup >= 1;
  const share = () => saveCard(session, basename(session.file)).catch((e) => setError(String(e)));
  const step = (by) => { if (tabs.length < 2) return; const at = tabs.findIndex((t) => t.path === active); setActive(tabs[(at + by + tabs.length) % tabs.length].path); };

  // ---- actions: the menu bar, the shortcuts and Search Everywhere all run these ----
  const actions = [
    { id: "run", title: isNotebook ? "Run All Cells" : "Run with Party", keys: "⌘R", run: () => launch("run"), disabled: !(can || isNotebook) },
    { id: "race", title: "Race against CPython", keys: "⇧⌘R", run: () => launch("race"), disabled: !can },
    { id: "stop", title: "Stop", keys: "⌘.", run: stop, disabled: !busy },
    { id: "run_config", title: "Arguments and What to Run On…", run: () => setShowConfig({ right: 54, top: 46 }), disabled: !isPython },
    { id: "new_python", title: "New Python File", keys: "⌘N", run: () => create("python") },
    { id: "new_notebook", title: "New Disco Notebook", keys: "⇧⌘N", run: () => create("notebook") },
    { id: "open_folder", title: "Open Folder…", keys: "⌘O", run: pickFolder },
    { id: "save", title: "Save", keys: "⌘S", run: saveActive, disabled: !tab },
    { id: "close_tab", title: "Close Tab", keys: "⌘W", run: () => tab && closeTab(tab.path), disabled: !tab },
    { id: "next_tab", title: "Next Tab", keys: "⇧⌘]", run: () => step(1) },
    { id: "prev_tab", title: "Previous Tab", keys: "⇧⌘[", run: () => step(-1) },
    { id: "search_everywhere", title: "Search Everywhere", keys: "⌘P", run: () => setPalette("all") },
    { id: "go_to_file", title: "Go to File…", keys: "⇧⌘O", run: () => setPalette("files") },
    { id: "find_action", title: "Find Action…", keys: "⇧⌘A", run: () => setPalette("actions") },
    { id: "find_in_files", title: "Find in Files…", keys: "⇧⌘F", run: () => { set({ left: "find" }); setFindKey(Date.now()); } },
    { id: "toggle_project", title: "Project", keys: "⌘1", run: () => toggleLeft("project") },
    { id: "toggle_packages", title: "Packages", keys: "⌘2", run: () => toggleLeft("packages") },
    { id: "toggle_terminal", title: "Terminal", keys: "⌃`", run: () => toggleBottom("terminal") },
    { id: "toggle_output", title: "Output", keys: "⌘4", run: () => toggleBottom("output") },
    { id: "toggle_problems", title: "Problems", keys: "⌘6", run: () => toggleBottom("problems") },
    { id: "show_assembly", title: "Assembly", keys: "⌘7", run: () => toggleBottom("assembly") },
    { id: "toggle_tools", title: "Run and Race Panel", keys: "⌘5", run: () => set({ right: !layout.right }) },
    { id: "share_card", title: "Save a Share Card", run: share, disabled: !done },
    { id: "settings", title: "Settings…", keys: "⌘,", run: () => setShowSettings(true) },
    { id: "check_updates", title: "Check for Updates…", run: checkUpdates },
    { id: "theme", title: "Theme…", run: () => setShowThemes(true) },
    { id: "learn", title: "Learn Mode (the tour)", run: () => { if (root) setLearn((l) => ({ ...l, on: true, small: false, ...(l.step >= LESSONS.length ? { step: 0, done: [] } : {}) })); else startTour(); } },
    { id: "welcome", title: "Welcome to Mode…", run: () => setFirst(true) },
  ];
  const latest = useRef(actions);
  latest.current = actions;
  const act = (id) => { const a = latest.current.find((x) => x.id === id); if (a && !a.disabled) a.run(); };
  useEffect(() => on("menu", (id) => act(id)), []);          // the native menu bar (and its shortcuts), inside the app
  useEffect(() => {
    let lastShift = 0;
    const down = (e) => {
      if (e.key === "Shift" && !e.repeat) { const now = Date.now(); if (now - lastShift < 350) { lastShift = 0; setPalette("all"); } else lastShift = now; return; }
      lastShift = 0;
      if (isApp) return;                                       // there the menu bar owns the shortcuts
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      const hit = (id) => { e.preventDefault(); act(id); };
      if (e.ctrlKey && e.key === "`") hit("toggle_terminal");
      else if (!mod) return;
      else if (e.shiftKey && k === "f") hit("find_in_files");
      else if (e.shiftKey && k === "o") hit("go_to_file");
      else if (e.shiftKey && k === "a") hit("find_action");
      else if (e.shiftKey && k === "r") hit("race");
      else if (k === "p") hit("search_everywhere");
      else if (k === "r") hit("run");
      else if (k === ".") hit("stop");
      else if (k === "1") hit("toggle_project");
      else if (k === "2") hit("toggle_packages");
      else if (k === ",") hit("settings");
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);

  if (!root) return <>
    <Welcome recents={recents} open={openFolder} pick={pickFolder} examples={() => openExamples()} tour={startTour} error={error} covered={first || showThemes} forget={(p) => { const next = recents.filter((x) => x !== p); setRecents(next); keep("mode.recents", next); }} />
    {first && <FirstRun theme={theme} onTheme={pickTheme} onTour={startTour} onOpen={() => { onboarded(); pickFolder(); }} close={onboarded} />}
    {showThemes && <ThemeSheet value={theme} onPick={pickTheme} close={() => setShowThemes(false)} />}
  </>;

  const lane = session?.party;
  const hint = learn.on && !learn.small ? LESSONS[learn.step]?.hint : undefined;
  const stripe = (name, label, keys, Icon, on, click) => (
    <button className={"icon" + (on ? " on" : "")} data-tour={name} aria-label={label} aria-pressed={on} title={keys ? `${label} (${keys})` : label} onClick={click}><Icon size={18} aria-hidden="true" /></button>
  );
  const columns = `40px ${layout.left ? layout.leftWidth + "px 1px" : ""} minmax(0, 1fr) ${layout.right ? "1px " + layout.rightWidth + "px" : ""} 40px`;

  return (
    <div className="app" data-hint={hint}>
      <header className="toolbar" data-tauri-drag-region>
        <img src="/popper-flat.svg" alt="" />
        <button className="chip-button" data-opens="project" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setProjectMenu((open) => (open ? null : { x: r.left, y: r.bottom + 4 })); }} title={root} aria-haspopup="menu">
          <b>{basename(root)}</b><ChevronDown size={13} aria-hidden="true" />
        </button>
        {git?.branch && <span className="branch" title={`git branch ${git.branch}`}><GitBranch size={13} aria-hidden="true" />{git.branch}</span>}
        <span className="grow" data-tauri-drag-region />
        <div className="runner" role="group" aria-label="Run">
          <button className="target mono" data-tour="config" data-opens="config" disabled={!isPython} aria-haspopup="dialog" title="Arguments, and what this file runs on"
            onClick={(e) => { const r = e.currentTarget.closest(".runner").getBoundingClientRect(); setShowConfig((open) => (open ? null : { right: Math.max(8, window.innerWidth - r.right), top: r.bottom + 6 })); }}>
            {tab ? basename(tab.path) : "no file"}{isPython && runArgs.length > 0 && <span className="args"> {runArgs.join(" ")}</span>}<ChevronDown size={12} aria-hidden="true" />
          </button>
          {busy
            ? <button className="go stop" onClick={stop} title="Stop (⌘.)"><Square size={13} aria-hidden="true" />Stop</button>
            : <button className="go" data-tour="run" disabled={!(can || isNotebook)} onClick={() => launch("run")} title={isNotebook ? "Run all cells (⌘R)" : "Run with Party (⌘R)"}><Play size={13} aria-hidden="true" />Run</button>}
          <button className="go race" data-tour="race" disabled={!can || busy} onClick={() => launch("race")} title="Race against CPython (⇧⌘R)"><Flag size={13} aria-hidden="true" />Race</button>
        </div>
        <button className="icon" data-tour="search" aria-label="Search everywhere" title="Search Everywhere (⌘P, or Shift twice)" onClick={() => setPalette("all")}><Search size={17} aria-hidden="true" /></button>
        <button className="icon" aria-label="Settings" title="Settings (⌘,)" onClick={() => setShowSettings(true)}><Settings size={17} aria-hidden="true" /></button>
        <button className="icon" data-tour="theme" aria-label="Theme" title="Theme" onClick={() => setShowThemes(true)}><PaletteIcon size={17} aria-hidden="true" /></button>
        <button className={"icon" + (learn.on ? " on" : "")} aria-label="Learn Mode" aria-pressed={learn.on} title="Learn Mode: the tour" onClick={() => setLearn((l) => (l.on ? { ...l, on: false } : { ...l, on: true, small: false, ...(l.step >= LESSONS.length ? { step: 0, done: [] } : {}) }))}><GraduationCap size={17} aria-hidden="true" /></button>
      </header>

      <div className="body" style={{ gridTemplateColumns: columns }}>
        <nav className="stripe" aria-label="Tool windows">
          {stripe("project", "Project", "⌘1", FolderTree, layout.left === "project", () => toggleLeft("project"))}
          {stripe("find", "Find in Files", "⇧⌘F", TextSearch, layout.left === "find", () => { if (layout.left === "find") set({ left: null }); else act("find_in_files"); })}
          {stripe("packages", "Packages", "⌘2", Package, layout.left === "packages", () => toggleLeft("packages"))}
          <span className="grow" />
          {stripe("terminal", "Terminal", "⌃`", SquareTerminal, bottom === "terminal", () => toggleBottom("terminal"))}
          {stripe("output", "Output", "⌘4", ScrollText, bottom === "output", () => toggleBottom("output"))}
          {stripe("problems", "Problems", "⌘6", ListX, bottom === "problems", () => toggleBottom("problems"))}
          {stripe("assembly", "Assembly", "⌘7", Zap, bottom === "assembly", () => toggleBottom("assembly"))}
        </nav>

        {layout.left && (
          <aside className="left" aria-label={layout.left}>
            {layout.left === "project" && (<>
              <div className="head"><span className="label">Project</span><span>
                <button className="icon small" aria-label="New Python file" title="New Python file (⌘N)" onClick={() => create("python")}><FilePlus size={15} aria-hidden="true" /></button>
                <button className="icon small" aria-label="New Disco notebook" title="New Disco notebook" onClick={() => create("notebook")}><NotebookPen size={15} aria-hidden="true" /></button>
                <button className="icon small" aria-label="Hide the Project window" title="Hide" onClick={() => set({ left: null })}><Minus size={15} aria-hidden="true" /></button>
              </span></div>
              <Tree root={root} files={files} active={active} git={git} onOpen={(p) => openFile(p)} onCreate={create} onRename={rename} onTrash={trash} />
            </>)}
            {layout.left === "find" && (<>
              <div className="head"><span className="label">Find in Files</span><button className="icon small" aria-label="Hide the Find window" title="Hide" onClick={() => set({ left: null })}><Minus size={15} aria-hidden="true" /></button></div>
              <Find onOpen={openFile} focusKey={findKey} />
            </>)}
            {layout.left === "packages" && (<>
              <div className="head"><span className="label">Packages</span><button className="icon small" aria-label="Hide the Packages window" title="Hide" onClick={() => set({ left: null })}><Minus size={15} aria-hidden="true" /></button></div>
              <div className="packages">
                <p className="muted">{env?.env ? `Installed with pip into Python ${env.env.python}${env.env.venv ? " (a virtual environment)" : " (not a virtual environment)"}.` : "No Python yet."}</p>
                <form className="find-box" onSubmit={(e) => { e.preventDefault(); const name = wanted.trim(); if (PACKAGE_NAME.test(name)) { setWanted(""); install(name); } }}>
                  <input type="text" aria-label="Package to install" placeholder="mlx, numpy, torch…" value={wanted} onChange={(e) => setWanted(e.target.value)} spellCheck={false} />
                  <button className="secondary" type="submit" disabled={!PACKAGE_NAME.test(wanted.trim()) || pip?.running}>Install</button>
                </form>
                <div className="label" style={{ marginTop: 6 }}>{isPython ? `${basename(tab.path)} imports` : "Imports"}</div>
                {!isPython && <p className="muted">Open a Python file to see where its imports come from.</p>}
                {isPython && (analysis?.imports || []).map((i) => (
                  <div key={i.name} className={"pkg " + i.tier}>
                    <b>{i.name}</b><span>{TIER[i.tier]}</span>
                    {i.tier === "missing" && (pip?.name === i.name && pip.asking
                      ? <div className="row" style={{ marginTop: 4 }}><button className="primary" onClick={() => install(i.name)}>pip install {i.name}</button><button className="secondary" onClick={() => setPip(null)}>Cancel</button></div>
                      : <div style={{ marginTop: 4 }}><button className="link" onClick={() => setPip({ name: i.name, asking: true })}>Install…</button></div>)}
                  </div>
                ))}
                {isPython && analysis && analysis.imports.length === 0 && <p className="muted">This file imports nothing.</p>}
              </div>
            </>)}
          </aside>
        )}
        {layout.left && <Divider side="left" value={layout.leftWidth} set={(v) => set({ leftWidth: v })} min={180} max={520} />}

        <main className="centre" style={{ gridTemplateRows: `minmax(0, 1fr) ${bottom ? "1px " + layout.bottomHeight + "px" : ""}` }}>
          <section className="editors">
            <div className="tabs" role="tablist">
              {tabs.map((t) => (
                <div key={t.path} className={"tab" + (t.path === active ? " on" : "")} title={t.path} onAuxClick={(e) => e.button === 1 && closeTab(t.path)}>
                  <button role="tab" aria-selected={t.path === active} onClick={() => { setActive(t.path); setCursor(null); }}>{basename(t.path)}{t.dirty ? " •" : ""}</button>
                  <button className="x" aria-label={"Close " + basename(t.path)} onClick={() => closeTab(t.path)}><X size={13} aria-hidden="true" /></button>
                </div>
              ))}
            </div>
            {(error || env?.problem || isPython || isNotebook) && (
              <div className="status">
                {error && <><span className="pill grey">Problem</span><span style={{ color: "var(--bad)" }}>{error}</span><button className="link" onClick={() => setError("")}>Dismiss</button></>}
                {!error && env?.problem && <><span className="pill grey">Setup</span><span>{env.problem}</span>{env.env?.party === null && <button className="link" disabled={pip?.running} onClick={setupFolder}>Set up Party in this folder</button>}<button className="link" onClick={() => setShowSettings(true)}>Settings</button></>}
                {!error && !env?.problem && isPython && !analysis && <span className="muted">Asking Party about this file…</span>}
                {!error && !env?.problem && isPython && analysis?.mode === "assembly" && <><span className="pill">assembly</span><span>The whole program compiles to native code.</span></>}
                {!error && !env?.problem && isPython && analysis?.mode === "hybrid" && <><span className="pill grey">CPython</span><span>Runs on CPython, with {analysis.functions.filter((f) => f.compiled).length} of {analysis.functions.length} functions compiled.</span><button className="link" onClick={() => reveal(analysis.reason.line)}>Line {analysis.reason.line}: {analysis.reason.message}</button></>}
                {!error && !env?.problem && isPython && (analysis?.mode === "syntax" || analysis?.mode === "error") && <button className="link" onClick={() => reveal(analysis.reason.line)}>Line {analysis.reason.line}: {analysis.reason.message}</button>}
                {!error && !env?.problem && isNotebook && <span className="muted">Disco notebook · Shift+Enter runs a cell · Esc, then H, for every key</span>}
              </div>
            )}
            <div className="stack">
              {tabs.map((t) => (
                <div key={t.path} style={{ display: t.path === active ? "block" : "none", minHeight: 0, height: "100%" }}>
                  {t.path.endsWith(".ipynb")
                    ? <Disco path={t.path} initial={t.text} onDirty={() => markDirty(t.path, true)} onSaved={() => { markDirty(t.path, false); refreshFiles(); }} onRan={(reply) => { if (reply.ok && /faster with Party|slower with Party/.test(reply.html || "")) note("disco:race"); }} command={command?.path === t.path ? command : null} />
                    : <Editor text={t.text} language={languageOf(t.path)} marks={t.path === active ? marks : undefined} problems={t.path === active ? problems : undefined} jump={jump?.path === t.path ? jump : null}
                        onCursor={(c) => t.path === active && setCursor(c)}
                        onChange={(text) => { texts.current[t.path] = text; markDirty(t.path, text !== saved.current[t.path]); }} onSave={() => save(t.path)} onRun={() => t.path.endsWith(".py") && launch("run")} />}
                </div>
              ))}
              {!tab && (
                <div className="empty">
                  <img src="/popper.svg" alt="" />
                  <dl>
                    <dt>Search Everywhere</dt><dd><kbd>⌘P</kbd> or <kbd>⇧</kbd> twice</dd>
                    <dt>Go to File</dt><dd><kbd>⇧⌘O</kbd></dd>
                    <dt>Find in Files</dt><dd><kbd>⇧⌘F</kbd></dd>
                    <dt>New Python File</dt><dd><kbd>⌘N</kbd></dd>
                    <dt>Terminal</dt><dd><kbd>⌃`</kbd></dd>
                    <dt>Run, Race</dt><dd><kbd>⌘R</kbd> <kbd>⇧⌘R</kbd></dd>
                  </dl>
                </div>
              )}
            </div>
          </section>

          {bottom && <Divider side="bottom" value={layout.bottomHeight} set={(v) => set({ bottomHeight: v })} min={120} max={Math.max(160, window.innerHeight - 260)} />}
          <section className="bottom" style={{ display: bottom ? "grid" : "none" }} aria-label="Bottom tool window">
            <div className="bar" role="tablist">
              {BOTTOM.map(([id, name]) => <button key={id} role="tab" aria-selected={bottom === id} className={bottom === id ? "on" : ""} onClick={() => showBottom(id)}>{name}{id === "problems" && notes > 0 ? ` ${notes}` : ""}</button>)}
              <span className="grow" />
              <button className="hide" aria-label="Hide the bottom window" title="Hide" onClick={() => set({ bottom: null })}><Minus size={15} aria-hidden="true" /></button>
            </div>
            <div className="term-host" style={{ display: bottom === "terminal" ? "block" : "none" }}>
              {terminalEver && <Suspense fallback={<div className="pane"><span className="dim">Starting the terminal…</span></div>}><Terminal root={root} theme={look} visible={bottom === "terminal"} /></Suspense>}
            </div>
            {bottom !== "terminal" && (
              <div className="pane" ref={pane}>
                {bottom === "output" && (<>
                  {pip && !pip.asking && <div><span className="gold">{pip.setup ? "Setting up Party in this folder's .venv" : `$ pip install ${pip.name}`}</span>{"\n"}{pip.running ? <span className="dim">{pip.setup ? "making the environment and installing Party from GitHub…" : "installing…"}</span> : <span className={pip.ok ? "" : "err"}>{pip.output}{pip.setup && pip.ok ? "\nParty is ready.\n" : ""}</span>}{"\n"}</div>}
                  {session?.phase === "building" && <span className="dim">building…</span>}
                  {session?.error && <span className="err">{session.error}</span>}
                  {lane?.stdout && lane.stdout.split("\n").map((line, i, all) => <span key={i} className={line.startsWith("[party] ") ? "gold" : undefined}>{line}{i < all.length - 1 ? "\n" : ""}</span>)}{lane?.stderr && <span className="err">{lane.stderr}</span>}
                  {!session && !pip && <span className="dim">What your program prints shows up here.</span>}
                </>)}
                {bottom === "assembly" && (asm && asm.path === tab?.path ? (asm.loading ? <span className="dim">asking Party for the assembly…</span> : <span className={asm.ok ? "" : "err"}>{asm.text}</span>) : <span className="dim">Open a Python file to see its assembly.</span>)}
                {bottom === "problems" && (<>
                  {analysis?.reason && <div><button className="link" onClick={() => reveal(analysis.reason.line)}>line {analysis.reason.line}</button>  {analysis.reason.message}</div>}
                  {(analysis?.functions || []).filter((f) => f.compiled === false).map((f) => <div key={f.name}><button className="link" onClick={() => reveal(f.line)}>line {f.line}</button>  <span className="dim">{f.name} stays with CPython:</span> {f.why}</div>)}
                  {analysis && notes === 0 && <span className="dim">Nothing to report: everything compiles.</span>}
                  {!analysis && <span className="dim">Open a Python file to see what Party makes of it.</span>}
                </>)}
              </div>
            )}
          </section>
        </main>

        {layout.right && <Divider side="right" value={layout.rightWidth} set={(v) => set({ rightWidth: v })} min={260} max={560} />}
        {layout.right && (
          <aside className="right">
            <div className="tool-title"><span><span className="label">{isNotebook ? "Disco" : tool === "race" ? "Race" : "Run"}</span>{(session || tab) && <span className="muted mono">· {basename(isNotebook || !(session && session.kind === tool) ? tab.path : session.file)}</span>}</span>
              <button className="icon small" aria-label="Hide this panel" title="Hide" onClick={() => set({ right: false })}><Minus size={15} aria-hidden="true" /></button></div>
            {isNotebook ? (
              <div className="tool">
                <p>Cells run on {env?.env?.python ? `Python ${env.env.python}` : "Python"}. Party compiles the functions that loop or recurse, and the line under a cell says which.</p>
                <p><code className="mono">race(fn, args)</code> in a cell times a compiled function against plain Python.</p>
                <p className="muted">Race is for Python files. Run here runs every cell.</p>
              </div>
            ) : tool === "race"
              ? <RaceTool session={session} analysis={analysis} can={can} onRace={(force) => launch("race", force)} onStop={stop} onJump={reveal} onShare={share} />
              : <RunTool session={session} can={can} onRun={() => launch("run")} onStop={stop} config={isPython ? { on: runOn, args: runArgs } : null}
                  onConfig={() => setShowConfig((open) => (open ? null : { right: 54, top: 46 }))} />}
          </aside>
        )}
        <nav className="stripe right-stripe" aria-label="Run tools">
          {stripe("tool-run", "Run tool", null, Play, layout.right && tool === "run", () => { if (layout.right && tool === "run") set({ right: false }); else { setTool("run"); set({ right: true }); } })}
          {stripe("tool-race", "Race tool", null, Flag, layout.right && tool === "race", () => { if (layout.right && tool === "race") set({ right: false }); else { setTool("race"); set({ right: true }); } })}
          <button className="icon" aria-label="Save a share card" title="Share card (after a won race)" disabled={!done} onClick={share}><Share2 size={18} aria-hidden="true" /></button>
        </nav>
      </div>

      <StatusBar root={root} path={tab?.path} cursor={isNotebook ? null : cursor} git={git} env={env} analysis={isPython ? analysis : null} dirty={tab?.dirty}
        onEnv={() => setShowSettings(true)} onProblems={() => showBottom("problems")} onCrumb={() => set({ left: "project" })} />

      {projectMenu && <Menu at={projectMenu} opener="project" close={() => setProjectMenu(null)} items={[
        { label: "Open Folder…", keys: "⌘O", run: pickFolder },
        { label: "Open the Examples", run: openExamples },
        ...(recents.filter((p) => p !== root).length ? ["-"] : []),
        ...recents.filter((p) => p !== root).slice(0, 6).map((p) => ({ label: p.replace(/^\/Users\/[^/]+/, "~"), run: () => openFolder(p) })),
      ]} />}
      {palette && <Palette files={files} actions={actions} start={palette} onOpen={openFile} close={() => setPalette(null)} />}
      {confirm && <Confirm {...confirm} close={() => setConfirm(null)} />}
      {showThemes && <ThemeSheet value={theme} onPick={pickTheme} close={() => setShowThemes(false)} />}
      {showConfig && isPython && <RunConfig at={showConfig} file={basename(tab.path)} config={config} fallback={defaultOn(analysis)}
        onChange={(next) => setConfigs((all) => ({ ...all, [configKey]: next }))} onRun={() => launch("run")} close={() => setShowConfig(null)} opener="config" />}
      {learn.on && <Coach learn={learn} set={setLearn} act={tourAct} />}
      {first && <FirstRun theme={theme} onTheme={pickTheme} onTour={startTour} onOpen={() => { onboarded(); pickFolder(); }} close={onboarded} />}
      {showSettings && <SettingsSheet settings={settings} save={saveSettings} close={() => setShowSettings(false)} />}
      <UpdateNotice upd={upd} unsaved={tabs.filter((t) => t.dirty).length} running={busy} />
      {said && !(upd.update && upd.dismissed !== upd.update.version) && <div className="update said" role="status"><span>{said}</span><button className="icon" aria-label="Close" onClick={() => setSaid("")}><X size={16} aria-hidden="true" /></button></div>}
    </div>
  );
}
