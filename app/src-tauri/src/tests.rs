//! The engine and the Disco kernel against the fixtures, with a real Python and
//! a real Party: PARTY_MODE_PYTHON and PARTY_MODE_PARTY_PATH choose them
//! (default: python3, and the Party checkout next to this repository).

use crate::engine::*;
use crate::kernel::{Event, Kernel};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}
fn python() -> Python {
    let party = std::env::var("PARTY_MODE_PARTY_PATH").unwrap_or_else(|_| repo().join("../party").to_string_lossy().into_owned());
    Python { path: std::env::var("PARTY_MODE_PYTHON").unwrap_or_else(|_| "python3".into()), party_path: Some(party) }
}
fn fixture(name: &str) -> PathBuf {
    repo().join("test/fixtures").join(name)
}
fn probe() -> PathBuf {
    repo().join("python/mode_probe.py")
}

#[test]
fn environment_and_analysis() {
    let env = probe_env(&python(), &probe()).unwrap();
    assert_eq!(env["recentEnough"], json!(true));
    assert!(env["party"].is_string());
    let a = analyze(&python(), &probe(), &fixture("mixed.py")).unwrap();
    assert_eq!(a["mode"], "hybrid");
    let compiled: Vec<&str> = a["functions"].as_array().unwrap().iter().filter(|f| f["compiled"] == json!(true)).map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(compiled, ["fib", "count_primes"]);
    let w = analyze(&python(), &probe(), &fixture("writer.py")).unwrap();
    assert_eq!(w["race"]["safe"], json!(false));
}

#[test]
fn race_on_a_fresh_build_is_the_same_and_faster() {
    let file = fixture("fib.py");
    let _ = std::fs::remove_file(binary_path(&file)); // a fresh binary: the first start must not be counted
    let s = launch(Kind::Race, python(), file, 60.0, |_| {}).join();
    assert_eq!(s.phase, Phase::Done);
    assert_eq!(s.same, Some(true));
    assert_eq!(s.party.stdout, "832040\n");
    assert!(s.speedup.unwrap() > 2.0, "speedup was {:?}", s.speedup);
    assert!(s.party.memory_mb.unwrap() > 0.0 && s.cpython.memory_mb.unwrap() > s.party.memory_mb.unwrap());
    assert_eq!(s.party.stderr, "");
    println!("fib.py: {} ({} against {})", times(s.speedup.unwrap()), seconds_text(s.party.seconds), seconds_text(s.cpython.seconds));
}

#[test]
fn a_hybrid_program_prints_what_cpython_prints() {
    let s = launch(Kind::Race, python(), fixture("mixed.py"), 60.0, |_| {}).join();
    let build = s.build.unwrap();
    assert!(build.hybrid);
    let mut compiled = build.compiled.clone();
    compiled.sort();
    assert_eq!(compiled, ["count_primes", "fib"]);
    assert_eq!(s.same, Some(true), "party: {}{}", s.party.stdout, s.party.stderr);
}

#[test]
fn a_file_that_does_not_parse_fails_at_the_build() {
    let s = launch(Kind::Run, python(), fixture("broken.py"), 60.0, |_| {}).join();
    assert_eq!(s.phase, Phase::Failed);
    assert!(s.error.unwrap().contains("SyntaxError"));
}

#[test]
fn stop_and_timeout_end_a_program_that_would_not() {
    let handle = launch(Kind::Race, python(), fixture("forever.py"), 60.0, |_| {});
    std::thread::sleep(Duration::from_millis(1500));
    handle.stop();
    let s = handle.join();
    assert_eq!(s.phase, Phase::Stopped);
    assert_eq!((s.party.status, s.cpython.status), (LaneStatus::Stopped, LaneStatus::Stopped));
    let s = launch(Kind::Run, python(), fixture("forever.py"), 1.0, |_| {}).join();
    assert_eq!(s.party.status, LaneStatus::Timeout);
}

fn next(replies: &mpsc::Receiver<Value>) -> Value {
    replies.recv_timeout(Duration::from_secs(60)).expect("the kernel did not answer")
}

#[test]
fn the_disco_kernel_compiles_keeps_state_and_can_be_interrupted() {
    let (send, replies) = mpsc::channel();
    let (out_send, printed) = mpsc::channel();
    let kernel = Kernel::spawn(&python(), &repo().join("python/disco_kernel.py"), &repo(), move |event| match event {
        Event::Message(m) => drop(send.send(m)),
        Event::Stdout(text) => drop(out_send.send(text)),
        _ => {}
    })
    .unwrap();
    assert_eq!(next(&replies)["ready"], json!(true));
    kernel.run(1, "def fib(n):\n    if n < 2:\n        return n\n    return fib(n - 1) + fib(n - 2)\n\nfib(27)").unwrap();
    let r = next(&replies);
    assert_eq!((r["id"].as_u64(), r["result"].as_str()), (Some(1), Some("196418")));
    assert_eq!(r["compiled"], json!(["fib"]));
    kernel.run(2, "x = 21\nprint('hello')").unwrap();
    assert_eq!(next(&replies)["ok"], json!(true));
    assert_eq!(printed.recv_timeout(Duration::from_secs(5)).unwrap(), "hello\n");
    kernel.run(3, "x * 2").unwrap();
    assert_eq!(next(&replies)["result"], "42");
    kernel.run(4, "while True:\n    pass").unwrap();
    std::thread::sleep(Duration::from_millis(500));
    kernel.interrupt();
    assert_eq!(next(&replies)["ename"], "KeyboardInterrupt");
    kernel.run(5, "x + 1").unwrap();
    assert_eq!(next(&replies)["result"], "22");
}

// ---- the terminal ---------------------------------------------------------------

use crate::terminal::{self, Terminal};

/// A new, empty folder for one test, by its real path (as `open_folder` keeps it).
fn scratch(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("mode-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder.canonicalize().unwrap()
}

/// Everything the terminal prints until `wanted` shows up in it.
fn printed_until(events: &mpsc::Receiver<terminal::Event>, wanted: &str) -> String {
    let mut all = Vec::new();
    loop {
        match events.recv_timeout(Duration::from_secs(30)) {
            Ok(terminal::Event::Output(bytes)) => all.extend_from_slice(&bytes),
            Ok(terminal::Event::Exited(code)) => panic!("the shell ended ({code:?}) before printing {wanted:?}: {}", String::from_utf8_lossy(&all)),
            Err(_) => panic!("the terminal never printed {wanted:?}: {}", String::from_utf8_lossy(&all)),
        }
        let text = String::from_utf8_lossy(&all);
        if text.contains(wanted) {
            return text.into_owned();
        }
    }
}

#[test]
fn a_terminal_runs_the_login_shell_in_the_folder() {
    let folder = scratch("terminal");
    let state = crate::App::default();
    *state.root.lock().unwrap() = Some(folder.clone());
    let setup = terminal::setup(&folder, &crate::candidates(&state), Some(&folder.join("zsh-files")));
    assert_eq!(setup.var("TERM"), Some("xterm-256color"));
    let (send, events) = mpsc::channel();
    let shell = Terminal::spawn(&setup, 200, 24, move |event| drop(send.send(event))).unwrap();
    // The line as typed holds "$((40 + 2))": only what echo prints holds "42".
    shell.write(b"echo \"mode-$((40 + 2))-ok in $PWD on $TERM\"\r".to_vec());
    printed_until(&events, &format!("mode-42-ok in {} on xterm-256color", folder.display()));
    // Bytes that are not ASCII come back whole, however the chunks were cut.
    shell.write("printf '\\360\\237\\216\\211 caf\\303\\251\\n'\r".as_bytes().to_vec());
    printed_until(&events, "\u{1F389} caf\u{e9}");
    shell.resize(91, 17);
    shell.write(b"stty size\r".to_vec());
    printed_until(&events, "17 91");
    shell.write(b"exit\r".to_vec());
    loop {
        match events.recv_timeout(Duration::from_secs(30)).expect("the shell did not end") {
            terminal::Event::Exited(code) => break assert_eq!(code, Some(0)),
            terminal::Event::Output(_) => {}
        }
    }
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_terminal_has_the_folders_venv_and_party_on_its_paths() {
    use std::os::unix::fs::PermissionsExt;
    let folder = scratch("venv");
    let bin = folder.join(".venv/bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(folder.join(".venv/pyvenv.cfg"), "home = /usr/bin\n").unwrap();
    std::fs::write(bin.join("python"), "#!/bin/sh\necho the-venv-python\n").unwrap();
    std::fs::set_permissions(bin.join("python"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let party = folder.join("party-checkout");
    std::fs::create_dir_all(&party).unwrap();

    // The same choice of Python and of Party that Run makes.
    let state = crate::App::default();
    *state.root.lock().unwrap() = Some(folder.clone());
    state.settings.lock().unwrap().party_path = party.to_string_lossy().into_owned();
    let pythons = crate::candidates(&state);
    assert_eq!(pythons[0].path, bin.join("python").to_string_lossy());
    let setup = terminal::setup(&folder, &pythons, Some(&folder.join("zsh-files")));
    let (venv, bin, party) = (folder.join(".venv").display().to_string(), bin.display().to_string(), party.display().to_string());
    assert_eq!(setup.var("VIRTUAL_ENV"), Some(venv.as_str()));
    assert!(setup.var("PATH").unwrap().starts_with(&format!("{bin}:")), "PATH is {:?}", setup.var("PATH"));
    assert_eq!(setup.var("PYTHONPATH").unwrap().split(':').next(), Some(party.as_str()));
    assert!(setup.unset.contains(&"PYTHONHOME"));

    // And in the shell itself, after the user's own startup files have had their say.
    let (send, events) = mpsc::channel();
    let shell = Terminal::spawn(&setup, 250, 24, move |event| drop(send.send(event))).unwrap();
    shell.write(b"echo \"venv=$VIRTUAL_ENV\"; echo \"party=${PYTHONPATH%%:*}\"; echo \"first=${PATH%%:*}\"; echo \"runs=$(python)\"; echo \"zdotdir=${ZDOTDIR:-$HOME}\"; echo \"end-$((40 + 2))\"\r".to_vec());
    let text = printed_until(&events, "end-42");
    assert!(text.contains(&format!("venv={venv}")), "{text}");
    assert!(text.contains(&format!("party={party}")), "{text}");
    // Only zsh is led back to the venv after a login shell's files rebuilt PATH.
    if setup.shell.ends_with("/zsh") {
        assert!(text.contains(&format!("first={bin}")), "{text}");
        assert!(text.contains("runs=the-venv-python"), "{text}");
        // zsh reads the user's own files again from here on.
        let users = std::env::var("ZDOTDIR").or_else(|_| std::env::var("HOME")).unwrap();
        assert!(text.contains(&format!("zdotdir={users}\r")), "{text}");
    }

    // A folder without a virtual environment is left alone.
    let plain = scratch("plain");
    *state.root.lock().unwrap() = Some(plain.clone());
    let setup = terminal::setup(&plain, &crate::candidates(&state), Some(&plain.join("zsh-files")));
    assert_eq!((setup.var("VIRTUAL_ENV"), setup.var("PATH"), setup.var("ZDOTDIR")), (None, None, None));
    assert_eq!(setup.var("PYTHONPATH").unwrap().split(':').next(), Some(party.as_str()));
    drop(shell);
    let _ = std::fs::remove_dir_all(&folder);
    let _ = std::fs::remove_dir_all(&plain);
}

#[test]
fn closing_a_terminal_ends_the_shell_and_the_program_in_front() {
    let folder = scratch("closing");
    let setup = terminal::setup(&folder, &[], None);
    let (send, events) = mpsc::channel();
    let shell = Terminal::spawn(&setup, 120, 24, move |event| drop(send.send(event))).unwrap();
    shell.write(b"echo \"shell=$$ end-$((40 + 2))\"; sh -c 'echo \"front=$$ end-$((41 + 2))\"; exec sleep 300'\r".to_vec());
    let text = printed_until(&events, "end-43");
    let pid = |label: &str| -> i32 { text.split(label).last().unwrap().split(' ').next().unwrap().parse().unwrap() };
    let (shell_pid, front_pid) = (pid("shell="), pid("front="));
    // SAFETY: signal 0 only asks whether the process is there.
    let alive = |pid: i32| unsafe { libc::kill(pid, 0) == 0 };
    assert!(alive(shell_pid) && alive(front_pid));
    while events.recv_timeout(Duration::from_millis(300)).is_ok() {} // the rest of that line
    drop(shell);
    let until = std::time::Instant::now() + Duration::from_secs(5);
    while (alive(shell_pid) || alive(front_pid)) && std::time::Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(!alive(shell_pid), "the shell outlived its terminal");
    assert!(!alive(front_pid), "sleep outlived its terminal");
    assert!(events.recv_timeout(Duration::from_secs(1)).is_err(), "a closed terminal reports nothing more");
    let _ = std::fs::remove_dir_all(&folder);
}

// ---- run configurations -----------------------------------------------------------

fn project() -> PathBuf {
    repo().join("test/fixtures/project")
}
fn spec(on: On, args: &[&str]) -> Spec {
    Spec { args: args.iter().map(|a| a.to_string()).collect(), on, timeout: None, root: Some(project()) }
}

#[test]
fn a_run_takes_arguments_and_keeps_both_streams_in_order() {
    let s = launch_with(Kind::Run, python(), project().join("serve.py"), spec(On::Python, &["one", "two words", "--flag=3"]), |_| {}).join();
    assert_eq!(s.phase, Phase::Done, "{s:?}");
    assert_eq!(s.on, On::Python);
    assert!(s.build.is_none(), "a run on Python builds nothing");
    assert_eq!(s.party.exit, Some(0));
    // stderr arrives inside the one text, between the lines of stdout that were written around it
    assert_eq!(s.party.stdout, "args: ['one', 'two words', '--flag=3']\nto stderr\nbusiest: 307 guarded: False\n");
    assert_eq!(s.party.stderr, "");
}

#[test]
fn a_boosted_run_compiles_the_modules_of_the_project() {
    let s = launch_with(Kind::Run, python(), project().join("serve.py"), spec(On::Boost, &[]), |_| {}).join();
    assert_eq!(s.phase, Phase::Done, "{s:?}");
    assert_eq!(s.on, On::Boost);
    assert!(s.party.stdout.contains("busiest: 307 guarded: True"), "{}", s.party.stdout);
    let report = s.party.stdout.lines().find(|l| l.starts_with("[party] ")).unwrap_or_else(|| panic!("no report from Party in:\n{}", s.party.stdout));
    assert!(report.starts_with("[party] shop/pricing.py: compiled ") && report.contains("busiest") && report.contains("collatz"), "{report}");
}

#[test]
fn a_run_on_a_party_build_takes_arguments_too() {
    let s = launch_with(Kind::Run, python(), project().join("serve.py"), spec(On::Party, &["a", "b"]), |_| {}).join();
    assert_eq!(s.phase, Phase::Done, "{s:?}");
    assert!(s.build.as_ref().is_some_and(|b| b.ok));
    assert!(s.party.stdout.contains("args: ['a', 'b']"), "{}", s.party.stdout);
    assert!(s.party.stdout.contains("busiest: 307"), "{}", s.party.stdout);
}

#[test]
fn a_run_goes_on_until_it_is_stopped() {
    let (tell, told) = mpsc::channel();
    let handle = launch_with(Kind::Run, python(), project().join("serve.py"), spec(On::Boost, &["forever"]), move |s| {
        if s.party.stdout.contains("listening at") {
            let _ = tell.send(s.party.stdout.clone());
        }
    });
    // it says where it listens while it is still running: the text comes as it is written
    let seen = told.recv_timeout(Duration::from_secs(60)).expect("the program never said it was listening");
    assert!(seen.contains("http://127.0.0.1:8123/"));
    std::thread::sleep(Duration::from_millis(1200));     // longer than any old one-second limit would have allowed a test to notice
    handle.stop();
    let s = handle.join();
    assert_eq!(s.phase, Phase::Stopped);
    assert_eq!(s.party.status, LaneStatus::Stopped);
}
