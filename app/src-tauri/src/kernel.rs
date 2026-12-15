//! A Disco kernel: `mode/python/disco_kernel.py` running on the project's
//! Python. Requests go in on its stdin, one JSON object per line; replies come
//! back on file descriptor 3, so that what cells print (and what compiled code
//! or C libraries write) stays on stdout and stderr.

use crate::engine::{kill_group, Python};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::FromRawFd;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{ChildStdin, Stdio};
use std::sync::Mutex;
use std::thread;

pub enum Event {
    /// The kernel's hello, or the answer to a cell.
    Message(Value),
    Stdout(String),
    Stderr(String),
    /// The process is gone.
    Exited,
}

pub struct Kernel {
    pid: i32,
    stdin: Mutex<ChildStdin>,
}

fn forward<R: Read + Send + 'static, F: Fn(Event) + Send + 'static>(mut from: R, on: F, wrap: fn(String) -> Event) {
    thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        let mut held: Vec<u8> = Vec::new(); // a character cut in half waits for the rest
        loop {
            match from.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    held.extend_from_slice(&chunk[..n]);
                    let upto = match std::str::from_utf8(&held) {
                        Ok(_) => held.len(),
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        Err(_) => held.len(),
                    };
                    if upto > 0 {
                        on(wrap(String::from_utf8_lossy(&held[..upto]).into_owned()));
                        held.drain(..upto);
                    }
                }
            }
        }
    });
}

impl Kernel {
    /// Starts a kernel in `cwd`. `on` is called from other threads with what it says.
    pub fn spawn<F>(python: &Python, script: &Path, cwd: &Path, on: F) -> Result<Kernel, String>
    where
        F: Fn(Event) + Send + Sync + Clone + 'static,
    {
        let mut fds = [0i32; 2];
        // SAFETY: plain system calls on descriptors this function owns.
        unsafe {
            if libc::pipe(fds.as_mut_ptr()) != 0 {
                return Err("cannot make a pipe for the kernel".into());
            }
            libc::fcntl(fds[0], libc::F_SETFD, libc::FD_CLOEXEC);
            libc::fcntl(fds[1], libc::F_SETFD, libc::FD_CLOEXEC);
        }
        let (read_end, write_end) = (fds[0], fds[1]);
        let mut cmd = python.command();
        cmd.arg("-u").arg(script).current_dir(cwd);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).process_group(0);
        // SAFETY: only async-signal-safe calls between fork and exec.
        unsafe {
            cmd.pre_exec(move || {
                if write_end == 3 {
                    libc::fcntl(3, libc::F_SETFD, 0);
                } else if libc::dup2(write_end, 3) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let spawned = cmd.spawn();
        // SAFETY: the write end belongs to the child now.
        unsafe { libc::close(write_end) };
        let mut child = match spawned {
            Ok(child) => child,
            Err(e) => {
                unsafe { libc::close(read_end) };
                return Err(format!("cannot start {}: {e}", python.path));
            }
        };
        let pid = child.id() as i32;
        forward(child.stdout.take().unwrap(), on.clone(), Event::Stdout);
        forward(child.stderr.take().unwrap(), on.clone(), Event::Stderr);
        // SAFETY: the read end is ours alone and is closed when the File drops.
        let replies = unsafe { File::from_raw_fd(read_end) };
        let on_reply = on.clone();
        thread::spawn(move || {
            for line in BufReader::new(replies).lines() {
                let Ok(line) = line else { break };
                if let Ok(message) = serde_json::from_str::<Value>(&line) {
                    on_reply(Event::Message(message));
                }
            }
        });
        let stdin = child.stdin.take().unwrap();
        thread::spawn(move || {
            let _ = child.wait();
            on(Event::Exited);
        });
        Ok(Kernel { pid, stdin: Mutex::new(stdin) })
    }

    pub fn run(&self, id: u64, code: &str) -> Result<(), String> {
        let mut stdin = self.stdin.lock().unwrap();
        writeln!(stdin, "{}", json!({ "id": id, "code": code })).and_then(|_| stdin.flush()).map_err(|e| format!("the kernel is gone: {e}"))
    }

    /// What Ctrl-C does: the running cell ends with KeyboardInterrupt, the session stays.
    pub fn interrupt(&self) {
        // SAFETY: a signal to the process this kernel started.
        unsafe { libc::kill(self.pid, libc::SIGINT) };
    }
}

impl Drop for Kernel {
    fn drop(&mut self) {
        kill_group(self.pid);
    }
}
