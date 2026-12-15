//! The Terminal tab: the user's login shell on a pseudo-terminal, started in
//! the opened folder. What the shell prints goes to the page as
//! "terminal-output" events (base64 of the raw bytes: a chunk may end in the
//! middle of a character, and xterm.js puts the halves together), and its end
//! as one "terminal-exit" event.

use crate::engine::{kill_group, Python};
use crate::{Answer, App};
use base64::Engine;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use std::collections::HashMap;
use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::os::fd::FromRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, Once};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

// ---- what the shell starts with ------------------------------------------------

/// How a shell starts: which one, where, and what its environment changes in
/// the app's own.
pub struct Setup {
    pub shell: String,
    pub folder: PathBuf,
    pub set: Vec<(String, String)>,
    pub unset: Vec<&'static str>,
}

#[cfg(test)]
impl Setup {
    /// What a variable is set to, for the tests.
    pub fn var(&self, name: &str) -> Option<&str> {
        self.set.iter().rev().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }
}

/// The virtual environment a Python belongs to: `<venv>/bin/python` with a
/// `<venv>/pyvenv.cfg` beside `bin`.
fn venv_of(python: &str) -> Option<PathBuf> {
    let bin = Path::new(python).parent()?;
    let venv = bin.parent()?;
    (bin.file_name()? == "bin" && venv.join("pyvenv.cfg").is_file()).then(|| venv.to_path_buf())
}

/// zsh reads its startup files from the folder ZDOTDIR names. A login shell
/// rebuilds PATH in them (on macOS `/etc/zprofile` moves the system folders to
/// the front, and the user's own files add more), which would bury the virtual
/// environment. So for zsh Mode names a folder with these four files: each
/// runs the user's file of the same name, and the last one puts the virtual
/// environment back in front, as `activate` would have.
const ZSH_FILES: [(&str, &str); 4] = [
    (
        ".zshenv",
        r#"# Written by Mode for its Terminal tab; changes here are overwritten.
MODE_SHIM=$ZDOTDIR
ZDOTDIR=$MODE_USER_ZDOTDIR
if [[ -f $ZDOTDIR/.zshenv && $ZDOTDIR != $MODE_SHIM ]]; then . $ZDOTDIR/.zshenv; fi
MODE_USER_ZDOTDIR=${ZDOTDIR:-$HOME}
ZDOTDIR=$MODE_SHIM
"#,
    ),
    (
        ".zprofile",
        r#"# Written by Mode for its Terminal tab; changes here are overwritten.
ZDOTDIR=$MODE_USER_ZDOTDIR
if [[ -f $ZDOTDIR/.zprofile ]]; then . $ZDOTDIR/.zprofile; fi
ZDOTDIR=$MODE_SHIM
"#,
    ),
    (
        ".zshrc",
        r#"# Written by Mode for its Terminal tab; changes here are overwritten.
ZDOTDIR=$MODE_USER_ZDOTDIR
if [[ ${HISTFILE-} == $MODE_SHIM/* ]]; then HISTFILE=$ZDOTDIR/.zsh_history; fi
if [[ -f $ZDOTDIR/.zshrc ]]; then . $ZDOTDIR/.zshrc; fi
ZDOTDIR=$MODE_SHIM
"#,
    ),
    (
        ".zlogin",
        r#"# Written by Mode for its Terminal tab; changes here are overwritten.
ZDOTDIR=$MODE_USER_ZDOTDIR
if [[ -f $ZDOTDIR/.zlogin ]]; then . $ZDOTDIR/.zlogin; fi
if [[ $ZDOTDIR == $HOME ]]; then unset ZDOTDIR; fi
if [[ -d ${MODE_VENV_BIN-} ]]; then
  path=($MODE_VENV_BIN ${path:#$MODE_VENV_BIN})
  export VIRTUAL_ENV=${MODE_VENV_BIN:h}
  if [[ -z ${VIRTUAL_ENV_DISABLE_PROMPT-} ]]; then PS1="(${VIRTUAL_ENV:t}) $PS1"; fi
fi
unset MODE_SHIM MODE_USER_ZDOTDIR MODE_VENV_BIN
"#,
    ),
];

fn write_zsh_files(folder: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(folder)?;
    for (name, text) in ZSH_FILES {
        let file = folder.join(name);
        if std::fs::read_to_string(&file).ok().as_deref() != Some(text) {
            std::fs::write(&file, text)?;
        }
    }
    Ok(())
}

/// The shell for a terminal in `folder` and its environment. `pythons` are the
/// interpreters Mode would use there, best first (`candidates` in lib.rs): the
/// first that lives in a virtual environment has it activated, and the Party
/// checkout they carry goes on PYTHONPATH, so that `python -m party` runs what
/// the Run button runs. `zsh_files` is a folder Mode may write to.
pub fn setup(folder: &Path, pythons: &[Python], zsh_files: Option<&Path>) -> Setup {
    let var = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    let text = |path: &Path| path.to_string_lossy().into_owned();
    let shell = var("SHELL").filter(|shell| Path::new(shell).is_file()).unwrap_or_else(|| "/bin/zsh".into());
    let mut set: Vec<(String, String)> = [("TERM", "xterm-256color"), ("COLORTERM", "truecolor"), ("TERM_PROGRAM", "Mode"), ("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"))]
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .into();
    // The session of the terminal Mode itself was started from is not this one.
    let mut unset = vec!["TERM_SESSION_ID"];
    // An app started from the Finder has no locale, and a shell without one garbles anything that is not ASCII.
    if ["LC_ALL", "LC_CTYPE", "LANG"].iter().all(|name| var(name).is_none()) {
        set.push(("LANG".into(), "en_US.UTF-8".into()));
    }
    // What Mode gives the Python it runs (the Party checkout on PYTHONPATH), the shell gets too.
    if let Some(python) = pythons.first() {
        for (key, value) in python.command().get_envs() {
            if let Some(value) = value {
                set.push((key.to_string_lossy().into_owned(), value.to_string_lossy().into_owned()));
            }
        }
    }
    if let Some(venv) = pythons.iter().find_map(|python| venv_of(&python.path)) {
        let bin = text(&venv.join("bin"));
        let rest = var("PATH").unwrap_or_else(|| "/usr/bin:/bin:/usr/sbin:/sbin".into());
        set.push(("VIRTUAL_ENV".into(), text(&venv)));
        set.push(("VIRTUAL_ENV_PROMPT".into(), venv.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()));
        set.push(("PATH".into(), format!("{bin}:{rest}")));
        unset.push("PYTHONHOME");
        let zsh = Path::new(&shell).file_name().is_some_and(|name| name == "zsh");
        if let Some(files) = zsh_files.filter(|files| zsh && write_zsh_files(files).is_ok()) {
            let users = var("ZDOTDIR").or_else(|| var("HOME")).unwrap_or_default();
            set.push(("MODE_USER_ZDOTDIR".into(), users));
            set.push(("MODE_VENV_BIN".into(), bin));
            set.push(("ZDOTDIR".into(), text(files)));
        }
    }
    Setup { shell, folder: folder.to_path_buf(), set, unset }
}

// ---- a running terminal --------------------------------------------------------

pub enum Event {
    /// What the shell and its programs wrote, as it came: not cut at characters.
    Output(Vec<u8>),
    /// The shell is gone; its exit code. Nothing follows.
    Exited(Option<u32>),
}

enum Piece {
    Bytes(Vec<u8>),
    Ended(Option<u32>),
}

/// The most output that may be on its way to a page that has not said it drew
/// it yet. Past this the shell's programs wait, as they would on a slow
/// terminal, so a program that prints without end cannot bury the window.
const WINDOW: usize = 512 * 1024;
/// The most bytes in one Output event.
const CHUNK: usize = 64 * 1024;

struct Shared {
    pid: i32,
    exited: AtomicBool,
    closed: AtomicBool,
    unread: Mutex<usize>,
    room: Condvar,
}

pub struct Terminal {
    master: Box<dyn MasterPty + Send>,
    folder: PathBuf,
    input: mpsc::Sender<Vec<u8>>,
    shared: Arc<Shared>,
    /// Tells this terminal from an earlier one of the same name.
    serial: u64,
}

static SERIAL: AtomicU64 = AtomicU64::new(0);

fn hang_up(pid: i32) {
    if pid > 1 {
        // SAFETY: a signal to a process group this terminal started.
        unsafe {
            if libc::kill(-pid, libc::SIGHUP) != 0 {
                libc::kill(pid, libc::SIGHUP);
            }
        }
    }
}

impl Terminal {
    /// Starts `setup.shell -l` on a new pseudo-terminal of the given size.
    /// `on` is called from another thread with what happens.
    pub fn spawn<F: Fn(Event) + Send + 'static>(setup: &Setup, cols: u16, rows: u16, on: F) -> Result<Terminal, String> {
        let size = PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 };
        let pair = native_pty_system().openpty(size).map_err(|e| format!("cannot open a terminal: {e}"))?;
        let mut reader = pair.master.try_clone_reader().map_err(|e| format!("cannot read from the terminal: {e}"))?;
        // Mode's own handle for typing: the one portable-pty gives types a
        // newline and an end-of-file into the shell when it is dropped, which
        // would run a line the user left half written.
        let fd = pair.master.as_raw_fd().ok_or("cannot write to the terminal")?;
        // SAFETY: a copy of a descriptor this function owns; the File closes the copy.
        let mut writer = unsafe {
            let copy = libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0);
            if copy < 0 {
                return Err(format!("cannot write to the terminal: {}", std::io::Error::last_os_error()));
            }
            File::from_raw_fd(copy)
        };
        let mut cmd = CommandBuilder::new(&setup.shell);
        cmd.arg("-l");
        cmd.cwd(&setup.folder);
        for name in &setup.unset {
            cmd.env_remove(name);
        }
        for (key, value) in &setup.set {
            cmd.env(key, value);
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("cannot start {}: {e}", setup.shell))?;
        drop(pair.slave);
        let shared = Arc::new(Shared {
            pid: child.process_id().map_or(0, |pid| pid as i32),
            exited: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            unread: Mutex::new(0),
            room: Condvar::new(),
        });

        // What is typed goes through a queue, so that a caller never waits for a program that is not reading.
        let (input, typed) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            for bytes in typed {
                if writer.write_all(&bytes).is_err() {
                    break;
                }
            }
        });

        let (pieces, queue) = mpsc::sync_channel::<Piece>(64);
        let read = pieces.clone();
        thread::spawn(move || {
            let mut chunk = vec![0u8; 16384];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        if read.send(Piece::Bytes(chunk[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
        });
        let waiting = shared.clone();
        thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code());
            waiting.exited.store(true, Ordering::SeqCst);
            let _ = pieces.send(Piece::Ended(code));
        });
        let flow = shared.clone();
        thread::spawn(move || {
            let closed = || flow.closed.load(Ordering::SeqCst);
            // Once the shell has ended, what it wrote last is still on its way: a short wait for it.
            let mut ended: Option<(Option<u32>, Instant)> = None;
            loop {
                {
                    let mut unread = flow.unread.lock().unwrap();
                    while *unread > WINDOW && !closed() {
                        unread = flow.room.wait_timeout(unread, Duration::from_millis(250)).unwrap().0;
                    }
                }
                if closed() {
                    return;
                }
                let next = match ended {
                    None => queue.recv().ok(),
                    Some((_, until)) => queue.recv_timeout(until.saturating_duration_since(Instant::now()).min(Duration::from_millis(100))).ok(),
                };
                match next {
                    Some(Piece::Bytes(mut bytes)) => {
                        // Many small reads become one event.
                        while bytes.len() < CHUNK {
                            match queue.recv_timeout(Duration::from_millis(2)) {
                                Ok(Piece::Bytes(more)) => bytes.extend_from_slice(&more),
                                Ok(Piece::Ended(code)) => {
                                    ended = Some((code, Instant::now() + Duration::from_millis(300)));
                                    break;
                                }
                                Err(_) => break,
                            }
                        }
                        if closed() {
                            return;
                        }
                        *flow.unread.lock().unwrap() += bytes.len();
                        on(Event::Output(bytes));
                    }
                    Some(Piece::Ended(code)) => ended = Some((code, Instant::now() + Duration::from_millis(300))),
                    None => break,
                }
            }
            if let (Some((code, _)), false) = (ended, closed()) {
                on(Event::Exited(code));
            }
        });
        Ok(Terminal { master: pair.master, folder: setup.folder.clone(), input, shared, serial: SERIAL.fetch_add(1, Ordering::SeqCst) + 1 })
    }

    /// Types `bytes` into the terminal.
    pub fn write(&self, bytes: Vec<u8>) {
        let _ = self.input.send(bytes);
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        let _ = self.master.resize(PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 });
    }

    /// The page has drawn this many bytes of the output it was sent.
    pub fn read(&self, bytes: usize) {
        let mut unread = self.shared.unread.lock().unwrap();
        *unread = unread.saturating_sub(bytes);
        self.shared.room.notify_all();
    }
}

/// Closing a terminal is what closing its window is: the shell and the program
/// in front are told that the terminal hung up, and a shell that is still
/// there a moment later is killed. Nothing more is reported.
impl Drop for Terminal {
    fn drop(&mut self) {
        let shared = self.shared.clone();
        shared.closed.store(true, Ordering::SeqCst);
        shared.room.notify_all();
        if shared.exited.load(Ordering::SeqCst) {
            return;
        }
        if let Some(front) = self.master.process_group_leader().filter(|front| *front != shared.pid) {
            hang_up(front);
        }
        hang_up(shared.pid);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(1500));
            if !shared.exited.load(Ordering::SeqCst) {
                kill_group(shared.pid);
            }
        });
    }
}

pub type Terminals = Mutex<HashMap<String, Terminal>>;

/// Ends every terminal and waits a moment for the shells to go, for when the app itself is about to.
pub fn end_all(terminals: &Terminals) {
    let all: Vec<Terminal> = terminals.lock().unwrap().drain().map(|(_, terminal)| terminal).collect();
    let shells: Vec<Arc<Shared>> = all.iter().map(|terminal| terminal.shared.clone()).collect();
    drop(all);
    let until = Instant::now() + Duration::from_millis(400);
    let left = |shell: &&Arc<Shared>| !shell.exited.load(Ordering::SeqCst);
    while Instant::now() < until && shells.iter().any(|shell| left(&shell)) {
        thread::sleep(Duration::from_millis(10));
    }
    for shell in shells.iter().filter(left) {
        kill_group(shell.pid);
    }
}

// ---- the page's commands ---------------------------------------------------------
// These answer at once and in the order the page called them: none of them waits for the shell.

/// What has to happen without the page asking: the shells end when the app
/// does, and when the page is loaded again (its terminals are gone with it).
/// Set up when the first terminal opens, so that lib.rs has nothing to add.
fn end_with_the_app(app: &AppHandle) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let plugin = tauri::plugin::Builder::<tauri::Wry>::new("mode-terminal")
            .on_event(|app, event| {
                if let tauri::RunEvent::Exit = event {
                    end_all(&app.state::<App>().terminals);
                }
            })
            .on_page_load(|webview, payload| {
                if payload.event() == tauri::webview::PageLoadEvent::Started {
                    webview.state::<App>().terminals.lock().unwrap().clear();
                }
            })
            .build();
        let _ = app.plugin(plugin);
    });
}

/// Starts a shell for the terminal the page calls `id`, in the opened folder.
/// Terminals of a folder that is no longer the open one end here.
#[tauri::command]
pub fn terminal_open(id: String, cols: u16, rows: u16, app: AppHandle, state: State<App>) -> Answer<()> {
    end_with_the_app(&app);
    let folder = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    state.terminals.lock().unwrap().retain(|_, terminal| terminal.folder == folder);
    let zsh_files = app.path().app_cache_dir().ok().map(|cache| cache.join("terminal-zsh"));
    let setup = setup(&folder, &crate::candidates(&state), zsh_files.as_deref());
    let serial = Arc::new(AtomicU64::new(0));
    let (window, name, mine) = (app.clone(), id.clone(), serial.clone());
    let terminal = Terminal::spawn(&setup, cols, rows, move |event| match event {
        Event::Output(bytes) => {
            let _ = window.emit("terminal-output", json!({ "id": name, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }));
        }
        Event::Exited(code) => {
            let state = window.state::<App>();
            let mut all = state.terminals.lock().unwrap();
            if all.get(&name).is_some_and(|terminal| terminal.serial == mine.load(Ordering::SeqCst)) {
                all.remove(&name);
            }
            drop(all);
            let _ = window.emit("terminal-exit", json!({ "id": name, "code": code }));
        }
    })?;
    serial.store(terminal.serial, Ordering::SeqCst);
    // A terminal that had this name is dropped here, which ends it.
    state.terminals.lock().unwrap().insert(id, terminal);
    Ok(())
}

/// Types into a terminal. `data` is base64, so that any bytes can be sent.
#[tauri::command]
pub fn terminal_write(id: String, data: String, state: State<App>) -> Answer<()> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    if let Some(terminal) = state.terminals.lock().unwrap().get(&id) {
        terminal.write(bytes);
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_resize(id: String, cols: u16, rows: u16, state: State<App>) {
    if let Some(terminal) = state.terminals.lock().unwrap().get(&id) {
        terminal.resize(cols, rows);
    }
}

/// The page has drawn `bytes` more of a terminal's output; see WINDOW.
#[tauri::command]
pub fn terminal_read(id: String, bytes: usize, state: State<App>) {
    if let Some(terminal) = state.terminals.lock().unwrap().get(&id) {
        terminal.read(bytes);
    }
}

#[tauri::command]
pub fn terminal_close(id: String, state: State<App>) {
    state.terminals.lock().unwrap().remove(&id);
}
