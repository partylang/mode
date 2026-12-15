//! The parts of Mode that do not need a window: finding out about a Python,
//! asking Party about a file, building, running and racing. A port of
//! `mode/src/core.ts`, with the same meaning for every field. The tests in
//! `tests.rs` run this on the fixtures with a real Python and a real Party.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// Characters (bytes) of a program's output that are kept.
pub const LIMIT_OUTPUT: usize = 200_000;

/// The interpreter to run, and a folder holding the `party` package when
/// Party is not installed in that interpreter.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Python {
    pub path: String,
    pub party_path: Option<String>,
}

/// When Party runs from inside Mode.app, Python must not write its bytecode
/// cache next to the source: that would change a signed app. This is where
/// the cache goes instead; None when Party is somewhere ordinary.
pub fn cache_outside_the_app(party: &str) -> Option<String> {
    if !party.contains(".app/Contents/") {
        return None;
    }
    let home = std::env::var("HOME").ok()?;
    Some(format!("{home}/Library/Caches/org.partylang.mode/pycache"))
}

impl Python {
    /// The environment a Party or Python process gets: the user's, plus the
    /// Party checkout if one is configured.
    pub fn apply_env(&self, cmd: &mut Command) {
        if let Some(party) = self.party_path.as_deref().filter(|p| !p.is_empty()) {
            let value = match std::env::var("PYTHONPATH") {
                Ok(old) if !old.is_empty() => format!("{party}:{old}"),
                _ => party.to_string(),
            };
            cmd.env("PYTHONPATH", value);
            if let Some(cache) = cache_outside_the_app(party) {
                cmd.env("PYTHONPYCACHEPREFIX", cache);
            }
        }
    }

    pub fn command(&self) -> Command {
        let mut cmd = Command::new(&self.path);
        self.apply_env(&mut cmd);
        cmd
    }
}

// ---- running a process to its end ------------------------------------------

pub struct Captured {
    /// The exit code; None when the process could not start or a signal ended it.
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
    /// Set when the process could not be started at all.
    pub spawn_error: Option<String>,
}

impl Captured {
    pub fn ok(&self) -> bool {
        self.code == Some(0) && !self.timed_out && !self.cancelled
    }
}

/// Ends a whole process group: the program and everything it started.
pub fn kill_group(pid: i32) {
    if pid > 1 {
        unsafe {
            if libc::kill(-pid, libc::SIGKILL) != 0 {
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }
}

fn read_all<R: Read + Send + 'static>(mut from: R, limit: usize) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut all = Vec::new();
        let mut chunk = [0u8; 16384];
        loop {
            match from.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if all.len() < limit {
                        all.extend_from_slice(&chunk[..n]);
                    }
                }
            }
        }
        all
    })
}

/// Runs a command in a process group of its own and waits for it, at most
/// `timeout`; `cancel` ends it early. Everything it started dies with it.
pub fn capture(mut cmd: Command, timeout: Duration, cancel: Option<&AtomicBool>, limit: usize) -> Captured {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).process_group(0);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            return Captured { code: None, stdout: String::new(), stderr: String::new(), timed_out: false, cancelled: false,
                              spawn_error: Some(format!("cannot start {}: {e}", cmd.get_program().to_string_lossy())) }
        }
    };
    let pid = child.id() as i32;
    let out = read_all(child.stdout.take().unwrap(), limit);
    let err = read_all(child.stderr.take().unwrap(), limit);
    let began = Instant::now();
    let (mut timed_out, mut cancelled) = (false, false);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(_) => break None,
        }
        if !timed_out && !cancelled {
            if began.elapsed() > timeout {
                timed_out = true;
                kill_group(pid);
            } else if cancel.is_some_and(|c| c.load(Ordering::SeqCst)) {
                cancelled = true;
                kill_group(pid);
            }
        }
        thread::sleep(Duration::from_millis(2));
    };
    kill_group(pid); // what the program left behind must not hold the pipes open
    let stdout = String::from_utf8_lossy(&out.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&err.join().unwrap_or_default()).into_owned();
    Captured { code: status.and_then(|s| s.code()), stdout, stderr, timed_out, cancelled, spawn_error: None }
}

fn json(python: &Python, args: &[&str], cwd: Option<&Path>, timeout: Duration) -> Result<Value, String> {
    let mut cmd = python.command();
    cmd.args(args);
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    let got = capture(cmd, timeout, None, 16 * 1024 * 1024);
    if let Some(e) = got.spawn_error {
        return Err(e);
    }
    if got.timed_out {
        return Err(format!("{} did not answer in {} seconds", python.path, timeout.as_secs()));
    }
    if got.stdout.trim().is_empty() {
        let said = got.stderr.trim();
        return Err(if said.is_empty() { format!("{} gave no answer", python.path) } else { said.to_string() });
    }
    serde_json::from_str(got.stdout.trim()).map_err(|_| {
        format!("unexpected answer from {}: {}", python.path, got.stdout.chars().take(200).collect::<String>())
    })
}

/// `mode_probe.py env`: which Python this is and whether it has Party.
pub fn probe_env(python: &Python, probe: &Path) -> Result<Value, String> {
    json(python, &[&probe.to_string_lossy(), "env"], None, Duration::from_secs(20))
}

/// `mode_probe.py analyze FILE`: how the file builds, function by function.
pub fn analyze(python: &Python, probe: &Path, file: &Path) -> Result<Value, String> {
    json(python, &[&probe.to_string_lossy(), "analyze", &file.to_string_lossy()], file.parent(), Duration::from_secs(60))
}

// ---- building ---------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Build {
    pub ok: bool,
    pub binary: String,
    pub seconds: f64,
    /// True when the program could not be compiled whole and runs on the Python inside the binary.
    pub hybrid: bool,
    /// For a hybrid binary: the functions Party compiled into it.
    pub compiled: Vec<String>,
    /// What Party said: the error when the build failed, its notes otherwise.
    pub notes: String,
}

fn temp_root() -> PathBuf {
    std::env::temp_dir().join("party-mode-app")
}

/// Where the binary of a source file goes: a folder of its own under the
/// system's temporary directory, named after the path of the source.
pub fn build_folder(file: &Path) -> PathBuf {
    let mut hash: u64 = 0xcbf29ce484222325; // FNV-1a
    for byte in file.to_string_lossy().as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    temp_root().join(format!("{hash:016x}"))
}

pub fn binary_path(file: &Path) -> PathBuf {
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).filter(|s| !s.is_empty());
    build_folder(file).join(stem.unwrap_or_else(|| "program".into()))
}

// macOS checks a new binary the first time it starts, which takes 100 to 400 ms
// and would be counted as the program's time (a 5 ms program would look slower
// than CPython). So a fresh binary is started once before it is timed, WITHOUT
// running the program: a library inserted into it leaves the process before
// `main` begins. The check happens, nothing the user wrote runs, nothing is
// printed, no file is touched.
const LEAVE_C: &str = "#include <unistd.h>\n__attribute__((constructor)) static void leave(void) { _exit(0); }\n";

fn leave_library() -> Option<PathBuf> {
    // One at a time: two builds finishing together must not both write the library.
    static MAKING: Mutex<()> = Mutex::new(());
    let _one = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    let folder = temp_root();
    let lib = folder.join("leave.dylib");
    if lib.is_file() {
        return Some(lib);
    }
    std::fs::create_dir_all(&folder).ok()?;
    let source = folder.join(format!("leave.{}.c", std::process::id()));
    std::fs::write(&source, LEAVE_C).ok()?;
    let staged = folder.join(format!("leave.dylib.{}.tmp", std::process::id()));
    let mut cc = Command::new("cc");
    cc.arg("-dynamiclib").arg("-o").arg(&staged).arg(&source);
    let made = capture(cc, Duration::from_secs(60), None, 65536);
    let _ = std::fs::remove_file(&source);
    if !made.ok() {
        let _ = std::fs::remove_file(&staged);
        return None;
    }
    std::fs::rename(&staged, &lib).ok()?;
    Some(lib)
}

/// Lets macOS check a fresh binary without running the program in it.
pub fn warm_up(binary: &Path, python: &Python) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let Some(lib) = leave_library() else { return };
    let mut cmd = Command::new(binary);
    python.apply_env(&mut cmd);
    cmd.env("DYLD_INSERT_LIBRARIES", lib);
    capture(cmd, Duration::from_secs(15), None, 4096);
}

/// `<python> -m party <file> -o <temp folder>/<stem>`, in the file's folder.
pub fn build(python: &Python, file: &Path, cancel: Option<&AtomicBool>) -> Build {
    let binary = binary_path(file);
    let _ = std::fs::create_dir_all(binary.parent().unwrap());
    let _ = std::fs::remove_file(&binary); // a failed build must not leave an old binary to run
    let mut cmd = python.command();
    cmd.arg("-m").arg("party").arg(file).arg("-o").arg(&binary);
    if let Some(folder) = file.parent() {
        cmd.current_dir(folder);
    }
    let began = Instant::now();
    let got = capture(cmd, Duration::from_secs(120), cancel, 4 * 1024 * 1024);
    let seconds = began.elapsed().as_secs_f64();
    let stderr = got.stderr.as_str();
    let ok = got.ok() && binary.is_file();
    if ok {
        warm_up(&binary, python);
    }
    let compiled = stderr
        .lines()
        .find_map(|l| l.split_once("used when the argument types fit:").map(|(_, names)| names))
        .map(|names| names.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();
    let mut notes = stderr.trim().to_string();
    if notes.is_empty() {
        if let Some(e) = &got.spawn_error {
            notes = e.clone();
        } else if got.timed_out {
            notes = "Party did not finish building in 120 seconds.".into();
        } else if !ok && !got.cancelled {
            notes = format!("Party ended with exit code {}.", got.code.map_or("?".into(), |c| c.to_string()));
        }
    }
    if notes.len() > 4000 {
        let mut at = notes.len() - 4000;
        while !notes.is_char_boundary(at) {
            at += 1;
        }
        notes = notes[at..].to_string();
    }
    Build {
        ok,
        binary: binary.to_string_lossy().into_owned(),
        seconds,
        hybrid: stderr.contains("this binary will run on CPython"),
        compiled,
        notes,
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Assembly {
    pub ok: bool,
    pub text: String,
}

/// The assembly Party writes for a file, or its error.
pub fn assembly(python: &Python, file: &Path) -> Assembly {
    let mut cmd = python.command();
    cmd.arg("-m").arg("party").arg("-S").arg("-o").arg("-").arg(file);
    if let Some(folder) = file.parent() {
        cmd.current_dir(folder);
    }
    let got = capture(cmd, Duration::from_secs(120), None, 64 * 1024 * 1024);
    if got.ok() {
        Assembly { ok: true, text: got.stdout }
    } else {
        let said = got.stderr.trim();
        let text = match (&got.spawn_error, said.is_empty()) {
            (Some(e), _) => e.clone(),
            (None, false) => said.to_string(),
            (None, true) => "Party wrote no assembly for this file.".to_string(),
        };
        Assembly { ok: false, text }
    }
}

// ---- running ------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LaneStatus {
    Waiting,
    Running,
    Finished,
    Failed,
    Timeout,
    Stopped,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lane {
    pub status: LaneStatus,
    pub seconds: f64,
    pub exit: Option<i32>,
    pub memory_mb: Option<f64>,
    pub stdout: String,
    pub stderr: String,
}

impl Default for Lane {
    fn default() -> Self {
        Lane { status: LaneStatus::Waiting, seconds: 0.0, exit: None, memory_mb: None, stdout: String::new(), stderr: String::new() }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Run,
    Race,
}

/// What a run runs on. A race is always a Party build against CPython.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum On {
    /// Build the file with Party and run the binary.
    #[default]
    Party,
    /// Run the file on Python; Party compiles what it can of the project's modules as they are imported.
    Boost,
    /// Run the file on Python, without Party.
    Python,
}

/// How to run a file: a run configuration.
#[derive(Clone, Debug, Default)]
pub struct Spec {
    /// The program's arguments, one string each: never a shell line.
    pub args: Vec<String>,
    pub on: On,
    /// Seconds after which the programs are stopped; None lets them run until they end or are stopped.
    pub timeout: Option<f64>,
    /// The project: the modules under it are the ones a boosted run compiles.
    pub root: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Building,
    Running,
    Done,
    Failed,
    Stopped,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub kind: Kind,
    /// How the run was asked for: on a Party build, on Python with Party for the modules it imports, or on Python alone.
    pub on: On,
    pub args: Vec<String>,
    pub file: String,
    pub phase: Phase,
    pub build: Option<Build>,
    pub party: Lane,
    pub cpython: Lane,
    /// Race only, once both have ended: did they print the same and exit the same way?
    pub same: Option<bool>,
    /// Race only: how many times faster the Party binary was.
    pub speedup: Option<f64>,
    pub error: Option<String>,
}

/// `/usr/bin/time -l` adds its report to the end of stderr: take the peak
/// memory out of it and drop it.
pub fn split_time_report(stderr: &str) -> (String, Option<f64>) {
    let lines: Vec<&str> = stderr.split('\n').collect();
    let is_number = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || c == '.');
    let at = lines.iter().position(|l| {
        let w: Vec<&str> = l.split_whitespace().collect();
        l.starts_with(char::is_whitespace) && w.len() == 6 && w[1] == "real" && w[3] == "user" && w[5] == "sys"
            && is_number(w[0]) && is_number(w[2]) && is_number(w[4])
    });
    let Some(at) = at else { return (stderr.to_string(), None) };
    let mut memory = None;
    for l in &lines[at..] {
        if let Some(before) = l.trim().strip_suffix("maximum resident set size") {
            if let Ok(bytes) = before.trim().parse::<f64>() {
                memory = Some(bytes / (1024.0 * 1024.0));
            }
        }
    }
    // what the program wrote ended with the newline that the report's first line came after
    let mut text = lines[..at].join("\n");
    if at > 0 {
        text.push('\n');
    }
    (text, memory)
}

/// Text of what has arrived so far. While the program still runs, a character
/// cut in half at the end waits for its other half.
fn decode(bytes: &[u8], ended: bool) -> String {
    let mut end = bytes.len();
    if !ended {
        let mut back = 0;
        while back < 3 && back < end && (bytes[end - 1 - back] & 0xC0) == 0x80 {
            back += 1;
        }
        if back < end {
            let lead = bytes[end - 1 - back];
            let needs = if lead >= 0xF0 { 4 } else if lead >= 0xE0 { 3 } else if lead >= 0xC0 { 2 } else { 1 };
            if needs > back + 1 {
                end -= back + 1;
            }
        }
    }
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

struct Running {
    pid: i32,
    began: Instant,
    out: Arc<Mutex<Vec<u8>>>,
    err: Arc<Mutex<Vec<u8>>>,
    /// When the process ended and its exit code, set by the thread that waits for it.
    exited: Arc<Mutex<Option<(Instant, Option<i32>)>>>,
    readers: Arc<Mutex<u8>>, // how many of the two pipes are still open
    ended: Option<LaneStatus>,
    measured: bool,
    /// stderr goes down the same pipe as stdout, so the two stay in the order they were written.
    merged: bool,
    finished: bool,
}

/// Reads a pipe to its end. `tail` keeps the newest output when there is too
/// much (a server that logs for hours); otherwise the first LIMIT_OUTPUT bytes
/// are kept, so that the two lanes of a race are cut at the same place.
fn pump<R: Read + Send + 'static>(mut from: R, into: Arc<Mutex<Vec<u8>>>, open: Arc<Mutex<u8>>, tail: bool) {
    thread::spawn(move || {
        let mut chunk = [0u8; 16384];
        loop {
            match from.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut all = into.lock().unwrap();
                    if tail {
                        all.extend_from_slice(&chunk[..n]);
                        if all.len() > LIMIT_OUTPUT {
                            // drop the oldest half, from the start of a line
                            let cut = all.len() - LIMIT_OUTPUT / 2;
                            let cut = all[cut..].iter().position(|b| *b == b'\n').map_or(cut, |i| cut + i + 1);
                            all.drain(..cut);
                        }
                    } else if all.len() < LIMIT_OUTPUT {
                        all.extend_from_slice(&chunk[..n]);
                    }
                }
            }
        }
        *open.lock().unwrap() -= 1;
    });
}

/// One pipe whose write end can be given to a child as both stdout and stderr.
fn one_pipe() -> std::io::Result<(std::fs::File, std::fs::File)> {
    use std::os::fd::FromRawFd;
    let mut ends = [0i32; 2];
    if unsafe { libc::pipe(ends.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    for end in ends {
        unsafe { libc::fcntl(end, libc::F_SETFD, libc::FD_CLOEXEC) };       // only the copies made for the child reach it
    }
    Ok(unsafe { (std::fs::File::from_raw_fd(ends[0]), std::fs::File::from_raw_fd(ends[1])) })
}

/// Starts a program for a lane. `env` is added to what Mode gives every
/// Python. With `merged`, stderr and stdout arrive as one text, in order, in
/// `lane.stdout`, and only the newest output is kept.
fn start(program: &Path, args: &[String], cwd: &Path, python: &Python, lane: &mut Lane, env: &[(String, String)], merged: bool) -> Option<Running> {
    let measured = cfg!(target_os = "macos") && Path::new("/usr/bin/time").is_file();
    let mut cmd = if measured {
        let mut c = Command::new("/usr/bin/time");
        c.arg("-l").arg(program);
        c
    } else {
        Command::new(program)
    };
    cmd.args(args).current_dir(cwd);
    python.apply_env(&mut cmd);
    for (key, value) in env {
        cmd.env(key, value);
    }
    // A group of its own, so that stopping reaches the program behind /usr/bin/time too.
    cmd.stdin(Stdio::null()).process_group(0);
    let mut both = None;
    if merged {
        match one_pipe().and_then(|(read, write)| Ok((read, write.try_clone()?, write))) {
            Ok((read, out, err)) => {
                cmd.stdout(Stdio::from(out)).stderr(Stdio::from(err));
                both = Some(read);
            }
            Err(_) => {
                cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
            }
        }
    } else {
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    }
    let merged = both.is_some();
    let began = Instant::now();
    let spawned = cmd.spawn();
    drop(cmd);      // with it go this side's copies of the pipe's write end, or the pipe would never end
    let mut child = match spawned {
        Ok(child) => child,
        Err(e) => {
            lane.status = LaneStatus::Failed;
            lane.stderr = format!("cannot start {}: {e}", program.display());
            return None;
        }
    };
    lane.status = LaneStatus::Running;
    let running = Running {
        pid: child.id() as i32,
        began,
        out: Arc::default(),
        err: Arc::default(),
        exited: Arc::default(),
        readers: Arc::new(Mutex::new(if merged { 1 } else { 2 })),
        ended: None,
        measured,
        merged,
        finished: false,
    };
    match both {
        Some(read) => pump(read, running.out.clone(), running.readers.clone(), true),
        None => {
            pump(child.stdout.take().unwrap(), running.out.clone(), running.readers.clone(), false);
            pump(child.stderr.take().unwrap(), running.err.clone(), running.readers.clone(), false);
        }
    }
    let exited = running.exited.clone();
    thread::spawn(move || {
        let status = child.wait().ok();
        *exited.lock().unwrap() = Some((Instant::now(), status.and_then(|s| s.code())));
    });
    Some(running)
}

impl Running {
    fn kill(&mut self, why: LaneStatus) {
        if self.ended.is_none() && self.exited.lock().unwrap().is_none() {
            self.ended = Some(why);
            kill_group(self.pid);
        }
    }

    /// Brings the lane up to date. Returns true once the process has ended and
    /// all it wrote has been read.
    fn update(&mut self, lane: &mut Lane) -> bool {
        if self.finished {
            return true;
        }
        let exited = *self.exited.lock().unwrap();
        let drained = *self.readers.lock().unwrap() == 0;
        // A program that left something running which still holds the pipes: do not wait for that for ever.
        let over = exited.is_some_and(|(at, _)| drained || at.elapsed() > Duration::from_millis(500));
        let stdout = decode(&self.out.lock().unwrap(), over);
        let stderr = decode(&self.err.lock().unwrap(), over);
        // The report of /usr/bin/time ends stderr, which with `merged` is the same text as stdout: never show it.
        let (with_report, other) = if self.merged { (stdout, String::new()) } else { (stderr, stdout) };
        let (text, memory) = if self.measured { split_time_report(&with_report) } else { (with_report, None) };
        if self.merged {
            lane.stdout = text;
        } else {
            lane.stdout = other;
            lane.stderr = text;
        }
        if !over {
            lane.seconds = exited.map_or(self.began.elapsed(), |(at, _)| at - self.began).as_secs_f64();
            return false;
        }
        let (at, code) = exited.unwrap();
        kill_group(self.pid);
        lane.seconds = (at - self.began).as_secs_f64();
        lane.exit = code;
        lane.memory_mb = memory;
        lane.status = self.ended.unwrap_or(if code == Some(0) { LaneStatus::Finished } else { LaneStatus::Failed });
        self.finished = true;
        true
    }
}

/// A build and run (or race) that is under way.
pub struct Handle {
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<Session>>,
}

impl Handle {
    /// Ends the build or the programs, with everything they started.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    pub fn stopper(&self) -> Arc<AtomicBool> {
        self.stop.clone()
    }

    /// Waits for the end and returns the session as it ended.
    pub fn join(mut self) -> Session {
        self.thread.take().unwrap().join().expect("the session thread panicked")
    }
}

/// Builds a file with Party and runs the binary; for a race, CPython runs the
/// source at the same time. `changed` is called whenever the session has news,
/// and about twenty times a second while something runs.
pub fn launch<F>(kind: Kind, python: Python, file: PathBuf, timeout_seconds: f64, changed: F) -> Handle
where
    F: Fn(&Session) + Send + 'static,
{
    launch_with(kind, python, file, Spec { timeout: Some(timeout_seconds), ..Spec::default() }, changed)
}

/// `launch` with a run configuration: arguments for the program, what a run
/// runs on, and whether it is ever stopped for taking too long. A run's
/// stdout and stderr come as one text in `party.stdout`.
pub fn launch_with<F>(kind: Kind, python: Python, file: PathBuf, spec: Spec, changed: F) -> Handle
where
    F: Fn(&Session) + Send + 'static,
{
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let thread = thread::spawn(move || {
        let on = if kind == Kind::Race { On::Party } else { spec.on };
        let mut session = Session {
            kind,
            on,
            args: spec.args.clone(),
            file: file.to_string_lossy().into_owned(),
            phase: if on == On::Party { Phase::Building } else { Phase::Running },
            build: None,
            party: Lane::default(),
            cpython: Lane::default(),
            same: None,
            speedup: None,
            error: None,
        };
        changed(&session);
        let cwd = file.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
        let timeout = spec.timeout.map(|seconds| Duration::from_secs_f64(seconds.max(0.05)));
        let run = kind == Kind::Run;
        // A run shows what the program writes as it writes it; in a race Python keeps its own buffering, as it would in a terminal pipe.
        let env: Vec<(String, String)> = if run { vec![("PYTHONUNBUFFERED".into(), "1".into())] } else { Vec::new() };
        let mut party;
        if on == On::Party {
            let built = build(&python, &file, Some(&stopped));
            session.build = Some(built.clone());
            if stopped.load(Ordering::SeqCst) {
                session.phase = Phase::Stopped;
                changed(&session);
                return session;
            }
            if !built.ok {
                session.phase = Phase::Failed;
                session.error = Some(if built.notes.is_empty() { "Party could not build this file.".into() } else { built.notes });
                changed(&session);
                return session;
            }
            session.phase = Phase::Running;
            party = start(Path::new(&built.binary), &spec.args, &cwd, &python, &mut session.party, &env, run);
        } else {
            // Boosted: `python -m party.boost --root PROJECT file args`. Party's own module does the rest: it compiles
            // the project's modules as they are imported, in this process and in every Python the program starts.
            let mut args = Vec::new();
            if on == On::Boost {
                args.extend(["-m".to_string(), "party.boost".to_string()]);
                if let Some(root) = &spec.root {
                    args.extend(["--root".to_string(), root.to_string_lossy().into_owned()]);
                }
            }
            args.push(file.to_string_lossy().into_owned());
            args.extend(spec.args.iter().cloned());
            // On Python alone, Party stays off the path: the program runs as it would outside Mode.
            let plain = Python { path: python.path.clone(), party_path: None };
            party = start(Path::new(&python.path), &args, &cwd, if on == On::Python { &plain } else { &python }, &mut session.party, &env, true);
        }
        let mut cpython = match kind {
            Kind::Race => {
                let mut args = vec![file.to_string_lossy().into_owned()];
                args.extend(spec.args.iter().cloned());
                start(Path::new(&python.path), &args, &cwd, &python, &mut session.cpython, &env, false)
            }
            Kind::Run => None,
        };
        changed(&session);
        let began = Instant::now();
        let mut told = Instant::now();
        let mut shown = (0usize, 0usize);
        loop {
            // quick at first, for short programs and close races; easier on the machine once something has run for a while
            let long = began.elapsed() > Duration::from_secs(10);
            thread::sleep(Duration::from_millis(if long { 25 } else { 2 }));
            let stop_now = stopped.load(Ordering::SeqCst);
            let mut all_over = true;
            for (running, lane) in [(&mut party, &mut session.party), (&mut cpython, &mut session.cpython)] {
                let Some(running) = running else { continue };
                if stop_now {
                    running.kill(LaneStatus::Stopped);
                } else if timeout.is_some_and(|limit| running.began.elapsed() > limit) {
                    running.kill(LaneStatus::Timeout);
                }
                let before = lane.status;
                let over = running.update(lane);
                if lane.status != before {
                    told = Instant::now() - Duration::from_secs(1); // one lane has ended: say so at once
                }
                all_over &= over;
            }
            if all_over {
                break;
            }
            // twenty times a second at first; later, when there is something new, and once a second for the clock
            let now = (session.party.stdout.len() + session.party.stderr.len(), session.cpython.stdout.len() + session.cpython.stderr.len());
            let due = if !long { Duration::from_millis(50) } else if now != shown { Duration::from_millis(200) } else { Duration::from_secs(1) };
            if told.elapsed() >= due {
                told = Instant::now();
                shown = now;
                changed(&session);
            }
        }
        if stopped.load(Ordering::SeqCst) && [&session.party, &session.cpython].iter().any(|l| l.status == LaneStatus::Stopped) {
            session.phase = Phase::Stopped;
        } else {
            session.phase = Phase::Done;
            let timed_out = session.party.status == LaneStatus::Timeout || session.cpython.status == LaneStatus::Timeout;
            if kind == Kind::Race && !timed_out {
                session.same = Some(session.party.stdout == session.cpython.stdout && session.party.exit == session.cpython.exit);
                if session.party.seconds > 0.0 {
                    session.speedup = Some(session.cpython.seconds / session.party.seconds);
                }
            }
        }
        changed(&session);
        session
    });
    Handle { stop, thread: Some(thread) }
}

/// A speedup the way people say it: 17×, 2.4×, 1.05×.
pub fn times(speedup: f64) -> String {
    if speedup >= 10.0 {
        format!("{}×", speedup.round() as i64)
    } else if speedup >= 1.1 {
        format!("{speedup:.1}×")
    } else {
        format!("{speedup:.2}×")
    }
}

pub fn seconds_text(seconds: f64) -> String {
    if seconds < 0.01 {
        format!("{:.1} ms", seconds * 1000.0)
    } else if seconds < 1.0 {
        format!("{seconds:.3} s")
    } else {
        format!("{seconds:.2} s")
    }
}
