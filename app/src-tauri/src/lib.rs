//! Mode: the window's commands. Everything the page can ask for is one of the
//! commands here or in workspace.rs and terminal.rs. There is no local server
//! and no file access outside the folder the user opened; the Terminal tool
//! window is the user's own shell, and what they type there is theirs.

pub mod engine;
pub mod kernel;
mod terminal;
mod workspace;
#[cfg(test)]
mod tests;

use engine::{Kind, Python};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// The Python that Party builds with; empty: `.venv` in the folder, then `python3`.
    #[serde(default)]
    python_path: String,
    /// A folder holding the `party` package, for a checkout that is not installed.
    #[serde(default)]
    party_path: String,
    #[serde(default)]
    timeout_seconds: Option<f64>,
}

#[derive(Default)]
struct App {
    root: Mutex<Option<PathBuf>>,
    settings: Mutex<Settings>,
    stop: Mutex<Option<Arc<AtomicBool>>>,
    runs: AtomicU64,
    kernels: Mutex<HashMap<String, Arc<kernel::Kernel>>>,
    cells: AtomicU64,
    terminals: terminal::Terminals,
}

type Answer<T> = Result<T, String>;

// ---- where things are ---------------------------------------------------------

fn engine_file(app: &AppHandle, name: &str) -> PathBuf {
    if let Ok(found) = app.path().resolve(format!("python/{name}"), tauri::path::BaseDirectory::Resource) {
        if found.is_file() {
            return found;
        }
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/python").join(name)
}

/// The copy of Party inside the app (set once, when the app starts).
static BUNDLED_PARTY: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

/// The folder that holds the `party` package to put on PYTHONPATH: the
/// setting, else PARTY_MODE_PARTY_PATH, else (development builds only) the
/// `party` checkout next to this repository, else the copy inside the app,
/// else what Party's own installer put in /usr/local/lib/party.
fn party_path(settings: &Settings) -> Option<String> {
    if !settings.party_path.trim().is_empty() {
        return Some(settings.party_path.trim().to_string());
    }
    if let Ok(from_env) = std::env::var("PARTY_MODE_PARTY_PATH") {
        if !from_env.is_empty() {
            return Some(from_env);
        }
    }
    if cfg!(debug_assertions) {
        let beside = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../party");
        if beside.join("party/__init__.py").is_file() {
            return beside.canonicalize().ok().map(|p| p.to_string_lossy().into_owned());
        }
    }
    if let Some(Some(inside)) = BUNDLED_PARTY.get() {
        return Some(inside.clone());
    }
    Path::new("/usr/local/lib/party/party/__init__.py").is_file().then(|| "/usr/local/lib/party".to_string())
}

fn candidates(state: &App) -> Vec<Python> {
    let settings = state.settings.lock().unwrap().clone();
    let party = party_path(&settings);
    let make = |path: String| Python { path, party_path: party.clone() };
    if !settings.python_path.trim().is_empty() {
        return vec![make(settings.python_path.trim().to_string())];
    }
    let mut found = Vec::new();
    if let Some(root) = state.root.lock().unwrap().as_ref() {
        for inside in [".venv/bin/python", "venv/bin/python"] {
            let full = root.join(inside);
            if full.is_file() {
                found.push(make(full.to_string_lossy().into_owned()));
            }
        }
    }
    // An app started from the Finder has a short PATH: also look where Homebrew and python.org install.
    for path in ["python3", "/opt/homebrew/bin/python3", "/usr/local/bin/python3"] {
        if path == "python3" || Path::new(path).is_file() {
            found.push(make(path.to_string()));
        }
    }
    found
}

/// The Python to use and what the probe says about it: the one that was chosen
/// in Settings or that the folder has, when it is recent enough; else the first
/// that also runs Party's cups (Apple's own python3 does not); else the first
/// that is recent enough; else the first that answers.
fn find_python(app: &AppHandle, state: &App) -> (Python, Result<Value, String>) {
    let probe = engine_file(app, "mode_probe.py");
    let mut first: Option<(Python, Result<Value, String>)> = None;
    let mut older: Option<(Python, Result<Value, String>)> = None;
    let chosen = !state.settings.lock().unwrap().python_path.trim().is_empty();
    for python in candidates(state) {
        let env = engine::probe_env(&python, &probe);
        if env.as_ref().is_ok_and(|e| e["recentEnough"] == json!(true)) {
            let own = chosen || python.path.ends_with("venv/bin/python");
            if own || env.as_ref().is_ok_and(|e| e["cups"] == json!(true)) {
                return (python, env);
            }
            older.get_or_insert((python, env));
            continue;
        }
        if first.as_ref().is_none_or(|(_, e)| e.is_err() && env.is_ok()) {
            first = Some((python, env));
        }
    }
    older.or(first).unwrap_or((Python { path: "python3".into(), party_path: None }, Err("no Python was found".into())))
}

fn problem(python: &Python, env: &Result<Value, String>) -> Option<String> {
    match env {
        Err(e) => Some(format!("Mode could not start {}: {e}", python.path)),
        Ok(env) if env["recentEnough"] != json!(true) => Some(format!(
            "Party needs Python 3.9 or newer, and {} is Python {}. Choose another Python in Settings.",
            python.path, env["python"].as_str().unwrap_or("?")
        )),
        Ok(env) if env["party"].is_null() => Some(format!(
            "Party is not installed in {} (Python {}). Install it there with pip, or point Settings at a Party checkout.",
            python.path, env["python"].as_str().unwrap_or("?")
        )),
        Ok(_) => None,
    }
}

fn ready_python(app: &AppHandle, state: &App) -> Answer<Python> {
    let (python, env) = find_python(app, state);
    match problem(&python, &env) {
        Some(why) => Err(why),
        None => Ok(python),
    }
}

/// A path the page gave, checked to be inside the opened folder.
fn inside(state: &App, path: &str) -> Answer<PathBuf> {
    let root = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    let given = PathBuf::from(path);
    let full = if given.is_absolute() { given } else { root.join(given) };
    // The file may not exist yet: its folder must.
    let checked = match full.canonicalize() {
        Ok(real) => real,
        Err(_) => {
            let parent = full.parent().ok_or("not a path")?.canonicalize().map_err(|e| format!("{}: {e}", full.display()))?;
            parent.join(full.file_name().ok_or("not a file name")?)
        }
    };
    if checked.starts_with(&root) {
        Ok(checked)
    } else {
        Err(format!("{} is outside the folder that is open", full.display()))
    }
}

// ---- folders and files --------------------------------------------------------

#[tauri::command(async)]
fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog().file().set_title("Open a folder in Mode").blocking_pick_folder().and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
}

/// The folder named on the command line (`mode ~/project`, or a file inside
/// it), so the app can be started on a project without the picker.
#[tauri::command]
fn launch_folder() -> Option<String> {
    let given = std::env::args_os().skip(1).map(PathBuf::from).find(|p| p.exists())?;
    let real = given.canonicalize().ok()?;
    let folder = if real.is_dir() { real } else { real.parent()?.to_path_buf() };
    Some(folder.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn open_folder(path: String, state: State<App>) -> Answer<String> {
    let real = PathBuf::from(&path).canonicalize().map_err(|e| format!("{path}: {e}"))?;
    if !real.is_dir() {
        return Err(format!("{path} is not a folder"));
    }
    state.kernels.lock().unwrap().clear();
    *state.root.lock().unwrap() = Some(real.clone());
    Ok(real.to_string_lossy().into_owned())
}

const SKIPPED: [&str; 9] = ["node_modules", "__pycache__", "target", "dist", "build", "venv", "site-packages", "egg-info", "out"];

fn walk(root: &Path, folder: &Path, depth: usize, into: &mut Vec<Value>) {
    if depth > 6 || into.len() >= 3000 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    let mut found: Vec<(bool, String, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || SKIPPED.iter().any(|s| name == *s || name.ends_with(".egg-info")) {
                return None;
            }
            let kind = e.file_type().ok()?;
            Some((kind.is_dir(), name, e.path()))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    for (is_dir, name, path) in found {
        let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().into_owned();
        into.push(json!({ "path": rel, "name": name, "dir": is_dir, "depth": depth }));
        if is_dir {
            walk(root, &path, depth + 1, into);
        }
    }
}

#[tauri::command(async)]
fn list_files(state: State<App>) -> Answer<Vec<Value>> {
    let root = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    let mut found = Vec::new();
    walk(&root, &root, 0, &mut found);
    Ok(found)
}

#[tauri::command(async)]
fn read_file(path: String, state: State<App>) -> Answer<String> {
    let full = inside(&state, &path)?;
    let size = std::fs::metadata(&full).map_err(|e| format!("{path}: {e}"))?.len();
    if size > 8 * 1024 * 1024 {
        return Err(format!("{path} is too large to open here ({} MB)", size / (1024 * 1024)));
    }
    std::fs::read_to_string(&full).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command(async)]
fn write_file(path: String, text: String, create: Option<bool>, state: State<App>) -> Answer<String> {
    let full = inside(&state, &path)?;
    if create == Some(true) && full.exists() {
        return Err(format!("{path} is already there"));
    }
    std::fs::write(&full, text).map_err(|e| format!("{path}: {e}"))?;
    Ok(full.to_string_lossy().into_owned())
}

// ---- Python and Party -----------------------------------------------------------

#[tauri::command(async)]
fn set_settings(settings: Settings, state: State<App>) {
    *state.settings.lock().unwrap() = settings;
}

#[tauri::command(async)]
fn environment(app: AppHandle, state: State<App>) -> Value {
    let (python, env) = find_python(&app, &state);
    let why = problem(&python, &env);
    json!({ "python": python, "env": env.as_ref().ok(), "problem": why })
}

#[tauri::command(async)]
fn analyze(path: String, app: AppHandle, state: State<App>) -> Answer<Value> {
    let file = inside(&state, &path)?;
    let python = ready_python(&app, &state)?;
    engine::analyze(&python, &engine_file(&app, "mode_probe.py"), &file)
}

#[tauri::command(async)]
fn assembly(path: String, app: AppHandle, state: State<App>) -> Answer<engine::Assembly> {
    let file = inside(&state, &path)?;
    let python = ready_python(&app, &state)?;
    Ok(engine::assembly(&python, &file))
}

/// Builds and runs (or races) a file. Progress arrives as "session" events; the answer is the run's id.
#[tauri::command(async)]
fn start(kind: String, path: String, args: Option<Vec<String>>, on: Option<engine::On>, app: AppHandle, state: State<App>) -> Answer<u64> {
    let file = inside(&state, &path)?;
    let on = on.unwrap_or_default();
    let race = kind == "race";
    // Party has to be there to build and to boost; a run on Python alone only needs a Python.
    let python = if race || on != engine::On::Python { ready_python(&app, &state)? } else { find_python(&app, &state).0 };
    let args = args.unwrap_or_default();
    if args.len() > 200 || args.iter().any(|a| a.contains('\0')) {
        return Err("those are not arguments a program can be given".into());
    }
    let spec = engine::Spec {
        args,
        on,
        // a race is stopped when it takes too long; a run goes on until it ends or is stopped (a server never ends)
        timeout: race.then(|| state.settings.lock().unwrap().timeout_seconds.filter(|s| *s > 0.0).unwrap_or(60.0)),
        root: state.root.lock().unwrap().clone(),
    };
    if let Some(old) = state.stop.lock().unwrap().take() {
        old.store(true, Ordering::SeqCst);
    }
    let id = state.runs.fetch_add(1, Ordering::SeqCst) + 1;
    let window = app.clone();
    let handle = engine::launch_with(if race { Kind::Race } else { Kind::Run }, python, file, spec, move |session| {
        let mut message = serde_json::to_value(session).unwrap_or(Value::Null);
        message["id"] = json!(id);
        let _ = window.emit("session", message);
    });
    *state.stop.lock().unwrap() = Some(handle.stopper());
    Ok(id)
}

/// Whether this build of Mode can update itself: see the setup in run().
#[tauri::command]
fn updates_on(app: tauri::AppHandle) -> bool {
    // A development build does not replace itself with a release, unless it is asked to (to try the updater).
    let wanted = !cfg!(debug_assertions) || std::env::var_os("MODE_UPDATES").is_some();
    wanted && app.config().plugins.0.contains_key("updater")
}

/// Opens an address the program printed in the browser. Only this Mac's own
/// addresses: what a server started here says it listens on.
#[tauri::command(async)]
fn open_url(url: String) -> Answer<()> {
    let rest = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://")).ok_or("not a web address")?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let name = host.rsplit_once(':').map_or(host, |(name, port)| if port.chars().all(|c| c.is_ascii_digit()) { name } else { host });
    if !matches!(name, "127.0.0.1" | "localhost" | "[::1]" | "0.0.0.0") || url.chars().any(|c| c.is_control() || c == ' ') {
        return Err(format!("{url} is not an address on this Mac"));
    }
    std::process::Command::new("/usr/bin/open").arg(url.replace("0.0.0.0", "127.0.0.1")).status().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command(async)]
fn stop(state: State<App>) {
    if let Some(running) = state.stop.lock().unwrap().as_ref() {
        running.store(true, Ordering::SeqCst);
    }
}

fn package_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric()) && name.len() <= 200 && chars.all(|c| c.is_ascii_alphanumeric() || "._-[],=<>~!".contains(c))
}

/// `<python> -m pip install <name>`: one argument, never a shell line.
#[tauri::command(async)]
fn pip_install(name: String, app: AppHandle, state: State<App>) -> Answer<Value> {
    let name = name.trim().to_string();
    if !package_name(&name) {
        return Err("A package name, optionally with a version: mlx, numpy>=2, torch==2.5".into());
    }
    let (python, env) = find_python(&app, &state);
    env?;
    let mut cmd = python.command();
    cmd.args(["-m", "pip", "install", &name]);
    let got = engine::capture(cmd, Duration::from_secs(900), None, 2 * 1024 * 1024);
    if let Some(e) = got.spawn_error {
        return Err(e);
    }
    Ok(json!({ "ok": got.ok(), "output": format!("{}{}", got.stdout, got.stderr) }))
}

const EXAMPLES: [(&str, &str); 7] = [
    ("README.md", include_str!("../../../examples/README.md")),
    ("fib.py", include_str!("../../../examples/fib.py")),
    ("mandelbrot.py", include_str!("../../../examples/mandelbrot.py")),
    ("hybrid.py", include_str!("../../../examples/hybrid.py")),
    ("helpers.py", include_str!("../../../examples/helpers.py")),
    ("collatz.ipynb", include_str!("../../../examples/collatz.ipynb")),
    ("mlx.ipynb", include_str!("../../../examples/mlx.ipynb")),
];

/// A folder of examples to open from the launch screen. It lives with the
/// app's own data; a file the user changed there is not written over.
#[tauri::command(async)]
fn open_examples(app: AppHandle) -> Answer<String> {
    let folder = app.path().app_data_dir().map_err(|e| e.to_string())?.join("Examples");
    std::fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    for (name, text) in EXAMPLES {
        let file = folder.join(name);
        if !file.exists() {
            std::fs::write(&file, text).map_err(|e| format!("{}: {e}", file.display()))?;
        }
    }
    Ok(folder.to_string_lossy().into_owned())
}

const PARTY_SOURCE: &str = "git+https://github.com/partylang/party.git";

/// Makes the open folder ready for Party: a .venv on a Python that is recent
/// enough (made if it is not there), with Party installed into it from GitHub.
#[tauri::command(async)]
fn setup_folder(app: AppHandle, state: State<App>) -> Answer<Value> {
    let root = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    let probe = engine_file(&app, "mode_probe.py");
    let venv = root.join(".venv/bin/python");
    let mut log = String::new();
    let mut step = |title: String, mut cmd: std::process::Command| -> Result<bool, String> {
        cmd.current_dir(&root);
        log.push_str(&format!("$ {title}\n"));
        let got = engine::capture(cmd, Duration::from_secs(900), None, 2 * 1024 * 1024);
        if let Some(e) = got.spawn_error.clone() {
            return Err(e);
        }
        log.push_str(&got.stdout);
        log.push_str(&got.stderr);
        Ok(got.ok())
    };
    if !venv.is_file() {
        let old = "Party needs Python 3.9 or newer and none was found. Install one (for example: brew install python), then try again.";
        let base = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3", "/opt/homebrew/bin/python3.14", "/opt/homebrew/bin/python3.13", "/opt/homebrew/bin/python3.12", "/opt/homebrew/bin/python3.11", "/opt/homebrew/bin/python3.10", "/usr/bin/python3"]
            .into_iter()
            .find(|path| engine::probe_env(&Python { path: path.to_string(), party_path: None }, &probe).is_ok_and(|e| e["recentEnough"] == json!(true)))
            .ok_or(old)?;
        let mut make = std::process::Command::new(base);
        make.args(["-m", "venv", ".venv"]);
        if !step(format!("{base} -m venv .venv"), make)? {
            return Ok(json!({ "ok": false, "output": log }));
        }
    } else if !engine::probe_env(&Python { path: venv.to_string_lossy().into_owned(), party_path: None }, &probe).is_ok_and(|e| e["recentEnough"] == json!(true)) {
        return Err("This folder's .venv is older than Python 3.9, which Party needs. Remove .venv and try again.".into());
    }
    let mut install = std::process::Command::new(&venv);
    install.args(["-m", "pip", "install", PARTY_SOURCE]);
    let ok = step(format!(".venv/bin/python -m pip install {PARTY_SOURCE}"), install)?;
    Ok(json!({ "ok": ok, "output": log }))
}

/// Saves the share card: the page drew it, the user says where it goes.
#[tauri::command(async)]
fn save_card(name: String, png: String, app: AppHandle) -> Answer<Option<String>> {
    use base64::Engine;
    let data = png.strip_prefix("data:image/png;base64,").ok_or("not a PNG")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "-_.".contains(*c)).collect();
    let chosen = app.dialog().file().set_title("Save the share card").add_filter("PNG image", &["png"]).set_file_name(format!("{safe}-race.png")).blocking_save_file();
    let Some(target) = chosen.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    std::fs::write(&target, bytes).map_err(|e| format!("{}: {e}", target.display()))?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

// ---- Disco ----------------------------------------------------------------------

fn kernel_for(notebook: &str, app: &AppHandle, state: &App) -> Answer<Arc<kernel::Kernel>> {
    if let Some(found) = state.kernels.lock().unwrap().get(notebook) {
        return Ok(found.clone());
    }
    let file = inside(state, notebook)?;
    let (python, env) = find_python(app, state);
    let env = env?;
    if env["recentEnough"] != json!(true) {
        return Err(problem(&python, &Ok(env)).unwrap_or_default());
    }
    let window = app.clone();
    let name = notebook.to_string();
    let started = kernel::Kernel::spawn(&python, &engine_file(app, "disco_kernel.py"), file.parent().unwrap_or(Path::new(".")), move |event| {
        let message = match event {
            kernel::Event::Message(m) => json!({ "notebook": name, "message": m }),
            kernel::Event::Stdout(text) => json!({ "notebook": name, "stdout": text }),
            kernel::Event::Stderr(text) => json!({ "notebook": name, "stderr": text }),
            kernel::Event::Exited => {
                window.state::<App>().kernels.lock().unwrap().remove(&name);
                json!({ "notebook": name, "exited": true })
            }
        };
        let _ = window.emit("disco", message);
    })?;
    let started = Arc::new(started);
    state.kernels.lock().unwrap().insert(notebook.to_string(), started.clone());
    Ok(started)
}

/// Runs a cell in the notebook's kernel (started on the first run). What it
/// prints and its answer arrive as "disco" events; the answer carries this id.
#[tauri::command(async)]
fn disco_run(notebook: String, code: String, app: AppHandle, state: State<App>) -> Answer<u64> {
    let kernel = kernel_for(&notebook, &app, &state)?;
    let id = state.cells.fetch_add(1, Ordering::SeqCst) + 1;
    kernel.run(id, &code)?;
    Ok(id)
}

#[tauri::command(async)]
fn disco_interrupt(notebook: String, state: State<App>) {
    if let Some(kernel) = state.kernels.lock().unwrap().get(&notebook) {
        kernel.interrupt();
    }
}

/// Ends the notebook's kernel; the next run starts a fresh one.
#[tauri::command(async)]
fn disco_restart(notebook: String, state: State<App>) {
    state.kernels.lock().unwrap().remove(&notebook);
}

/// The menu bar. Items of Mode's own carry the name of an action in the page
/// (src/App.jsx) as their id; the shortcuts live here so that they show in the menus.
fn menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    // A shortcut this system cannot parse is left off; the item stays.
    let item = |id: &str, text: &str, keys: &str| {
        if keys.is_empty() {
            return MenuItemBuilder::with_id(id, text).build(app);
        }
        MenuItemBuilder::with_id(id, text).accelerator(keys).build(app).or_else(|_| MenuItemBuilder::with_id(id, text).build(app))
    };
    let mode = SubmenuBuilder::new(app, "Mode")
        .about(None)
        .item(&item("check_updates", "Check for Updates…", "")?)
        .separator()
        .item(&item("settings", "Settings…", "CmdOrCtrl+,")?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    let file = SubmenuBuilder::new(app, "File")
        .item(&item("new_python", "New Python File", "CmdOrCtrl+N")?)
        .item(&item("new_notebook", "New Disco Notebook", "CmdOrCtrl+Shift+N")?)
        .item(&item("open_folder", "Open Folder…", "CmdOrCtrl+O")?)
        .separator()
        .item(&item("save", "Save", "CmdOrCtrl+S")?)
        .item(&item("close_tab", "Close Tab", "CmdOrCtrl+W")?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&item("find_in_files", "Find in Files…", "CmdOrCtrl+Shift+F")?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("toggle_project", "Project", "CmdOrCtrl+1")?)
        .item(&item("toggle_packages", "Packages", "CmdOrCtrl+2")?)
        .item(&item("toggle_terminal", "Terminal", "Ctrl+`")?)
        .item(&item("toggle_output", "Output", "CmdOrCtrl+4")?)
        .item(&item("toggle_tools", "Run and Race Panel", "CmdOrCtrl+5")?)
        .item(&item("toggle_problems", "Problems", "CmdOrCtrl+6")?)
        .item(&item("show_assembly", "Assembly", "CmdOrCtrl+7")?)
        .separator()
        .item(&item("search_everywhere", "Search Everywhere", "CmdOrCtrl+P")?)
        .item(&item("go_to_file", "Go to File…", "CmdOrCtrl+Shift+O")?)
        .item(&item("find_action", "Find Action…", "CmdOrCtrl+Shift+A")?)
        .separator()
        .item(&item("theme", "Theme…", "")?)
        .fullscreen()
        .build()?;
    let run = SubmenuBuilder::new(app, "Run")
        .item(&item("run", "Run", "CmdOrCtrl+R")?)
        .item(&item("race", "Race against CPython", "CmdOrCtrl+Shift+R")?)
        .item(&item("stop", "Stop", "CmdOrCtrl+.")?)
        .separator()
        .item(&item("share_card", "Save a Share Card…", "")?)
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .item(&item("next_tab", "Next Tab", "CmdOrCtrl+Shift+]")?)
        .item(&item("prev_tab", "Previous Tab", "CmdOrCtrl+Shift+[")?)
        .build()?;
    let help = SubmenuBuilder::new(app, "Help")
        .item(&item("learn", "Learn Mode", "")?)
        .item(&item("welcome", "Welcome to Mode…", "")?)
        .build()?;
    MenuBuilder::new(app).items(&[&mode, &file, &edit, &view, &run, &window, &help]).build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .manage(App::default())
        .setup(|app| {
            // Mode updates itself only when the build says where from and gives the key that
            // releases are signed with (tauri.conf.json, plugins.updater). A build without
            // them, such as one made from a clone, runs the same and never looks.
            if updates_on(app.handle().clone()) {
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let inside = app.path().resolve("party", tauri::path::BaseDirectory::Resource).ok().filter(|p| p.join("party/__init__.py").is_file());
            let _ = BUNDLED_PARTY.set(inside.map(|p| p.to_string_lossy().into_owned()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pick_folder, launch_folder, open_examples, setup_folder, updates_on, open_url, open_folder, list_files, read_file, write_file, set_settings, environment, analyze, assembly, start, stop,
            pip_install, save_card, disco_run, disco_interrupt, disco_restart,
            terminal::terminal_open, terminal::terminal_write, terminal::terminal_resize, terminal::terminal_read, terminal::terminal_close,
            workspace::search_text, workspace::git_info, workspace::make_folder, workspace::rename_path, workspace::trash_path
        ])
        .menu(menu)
        .on_menu_event(|app, event| {
            // the page knows what each item does: its id is the name of an action there
            let _ = tauri::Emitter::emit(app, "menu", event.id().as_ref());
        })
        .run(tauri::generate_context!())
        .expect("error while running Mode");
}
