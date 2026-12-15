//! The project as an IDE needs it: find in files, git's view of the folder,
//! and making, renaming and removing files.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::State;

use crate::{inside, Answer, App, SKIPPED};

const MOST_HITS: usize = 500;
const LARGEST_FILE: u64 = 1024 * 1024;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Hit {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub text: String,
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SKIPPED.iter().any(|s| name == *s || name.ends_with(".egg-info"))
}

/// Every line under `root` that contains `query`, in the order the project
/// tree shows the files. Large and binary files are passed over.
pub fn search(root: &Path, query: &str, match_case: bool) -> (Vec<Hit>, bool) {
    let mut hits = Vec::new();
    if query.is_empty() {
        return (hits, false);
    }
    let needle = if match_case { query.to_string() } else { query.to_lowercase() };
    let mut folders = vec![root.to_path_buf()];
    let mut files: Vec<PathBuf> = Vec::new();
    while let Some(folder) = folders.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if skipped(&name) {
                continue;
            }
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(entry.path()),
                Ok(kind) if kind.is_file() => files.push(entry.path()),
                _ => {}
            }
        }
        if files.len() > 20_000 {
            break;
        }
    }
    files.sort();
    for file in files {
        if std::fs::metadata(&file).map(|m| m.len() > LARGEST_FILE).unwrap_or(true) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&file) else { continue };     // not UTF-8: not text
        let rel = file.strip_prefix(root).unwrap_or(&file).to_string_lossy().into_owned();
        for (number, line) in text.lines().enumerate() {
            let found = if match_case { line.find(&needle) } else { line.to_lowercase().find(&needle) };
            if let Some(at) = found {
                if hits.len() >= MOST_HITS {
                    return (hits, true);
                }
                let column = line.get(..at).map(|s| s.chars().count()).unwrap_or(0) + 1;
                let shown: String = line.trim_end().chars().take(240).collect();
                hits.push(Hit { path: rel.clone(), line: number + 1, column, text: shown });
            }
        }
    }
    (hits, false)
}

#[derive(Serialize, Debug, Default)]
pub struct Git {
    pub branch: String,
    /// path relative to the folder that is open -> "modified" | "added" | "untracked" | "deleted" | "conflict"
    pub changed: BTreeMap<String, &'static str>,
}

/// The branch and the changed files, or None when the folder is not in a git repository.
pub fn git(root: &Path) -> Option<Git> {
    let run = |args: &[&str]| -> Option<String> {
        let out = Command::new("git").arg("-C").arg(root).args(args).output().ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    };
    let top = PathBuf::from(run(&["rev-parse", "--show-toplevel"])?.trim());
    let top = top.canonicalize().unwrap_or(top);
    let status = run(&["status", "--porcelain=v1", "--branch", "--untracked-files=all"])?;
    let mut found = Git::default();
    for line in status.lines() {
        if let Some(head) = line.strip_prefix("## ") {
            let name = head.split("...").next().unwrap_or(head);
            found.branch = name.strip_prefix("No commits yet on ").unwrap_or(name).to_string();
            continue;
        }
        if line.len() < 4 {
            continue;
        }
        let (code, rest) = line.split_at(2);
        let path = rest.trim_start().rsplit(" -> ").next().unwrap_or("").trim_matches('"');
        let kind = match code {
            "??" => "untracked",
            c if c.contains('U') || c == "AA" || c == "DD" => "conflict",
            c if c.contains('A') => "added",
            c if c.contains('D') => "deleted",
            _ => "modified",
        };
        // git names files from the top of the repository; the tree names them from the open folder
        if let Ok(rel) = top.join(path).strip_prefix(root) {
            found.changed.insert(rel.to_string_lossy().into_owned(), kind);
        }
    }
    Some(found)
}

fn name_ok(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains('/') && !name.contains('\0')
}

// ---- commands -------------------------------------------------------------------

#[tauri::command(async)]
pub fn search_text(query: String, match_case: Option<bool>, state: State<App>) -> Answer<serde_json::Value> {
    let root = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    let (hits, more) = search(&root, &query, match_case.unwrap_or(false));
    Ok(serde_json::json!({ "hits": hits, "more": more }))
}

#[tauri::command(async)]
pub fn git_info(state: State<App>) -> Answer<Option<Git>> {
    let root = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    Ok(git(&root))
}

#[tauri::command(async)]
pub fn make_folder(path: String, state: State<App>) -> Answer<()> {
    let full = inside(&state, &path)?;
    if full.exists() {
        return Err(format!("{path} is already there"));
    }
    std::fs::create_dir(&full).map_err(|e| format!("{path}: {e}"))
}

/// Renames a file or folder in place: `to` is the new name, not a path.
#[tauri::command(async)]
pub fn rename_path(path: String, to: String, state: State<App>) -> Answer<String> {
    if !name_ok(&to) {
        return Err(format!("\"{to}\" is not a file name"));
    }
    let from = inside(&state, &path)?;
    let root = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    if from == root {
        return Err("the open folder itself cannot be renamed here".into());
    }
    let target = from.parent().ok_or("not a path")?.join(&to);
    if target.exists() {
        return Err(format!("{to} is already there"));
    }
    std::fs::rename(&from, &target).map_err(|e| format!("{path}: {e}"))?;
    Ok(target.strip_prefix(&root).unwrap_or(&target).to_string_lossy().into_owned())
}

/// Moves a file or folder to the Trash, where it can be put back.
#[tauri::command(async)]
pub fn trash_path(path: String, state: State<App>) -> Answer<()> {
    let full = inside(&state, &path)?;
    let root = state.root.lock().unwrap().clone().ok_or("no folder is open")?;
    if full == root {
        return Err("the open folder itself cannot be removed here".into());
    }
    trash::delete(&full).map_err(|e| format!("{path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mode-workspace-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    #[test]
    fn search_finds_lines_and_passes_over_what_is_not_the_project() {
        let dir = scratch("search");
        fs::create_dir_all(dir.join("pkg")).unwrap();
        fs::create_dir_all(dir.join(".venv/lib")).unwrap();
        fs::create_dir_all(dir.join("node_modules/x")).unwrap();
        fs::write(dir.join("a.py"), "def fib(n):\n    return Fib(n - 1)\n").unwrap();
        fs::write(dir.join("pkg/b.py"), "x = 1\n# ünï fib here\n").unwrap();
        fs::write(dir.join(".venv/lib/c.py"), "fib\n").unwrap();
        fs::write(dir.join("node_modules/x/d.js"), "fib\n").unwrap();
        fs::write(dir.join("blob.bin"), [0xffu8, 0xfe, b'f', b'i', b'b']).unwrap();

        let (hits, more) = search(&dir, "fib", false);
        assert!(!more);
        let found: Vec<(String, usize, usize)> = hits.iter().map(|h| (h.path.clone(), h.line, h.column)).collect();
        assert_eq!(found, vec![("a.py".into(), 1, 5), ("a.py".into(), 2, 12), ("pkg/b.py".into(), 2, 7)]);
        assert_eq!(hits[1].text, "    return Fib(n - 1)");

        let (exact, _) = search(&dir, "Fib", true);
        assert_eq!(exact.len(), 1);
        assert_eq!((exact[0].line, exact[0].column), (2, 12));
        assert!(search(&dir, "", false).0.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_stops_at_its_limit() {
        let dir = scratch("limit");
        fs::write(dir.join("many.txt"), "needle\n".repeat(MOST_HITS + 50)).unwrap();
        let (hits, more) = search(&dir, "needle", true);
        assert_eq!(hits.len(), MOST_HITS);
        assert!(more);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_reports_the_branch_and_what_changed() {
        let dir = scratch("git");
        assert!(git(&dir).is_none(), "a plain folder is not a repository");
        let run = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap().status.success(), "git {args:?}");
        run(&["init", "-q", "-b", "trunk"]);
        run(&["config", "user.email", "test@example.com"]);
        run(&["config", "user.name", "Test"]);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("kept.py"), "a = 1\n").unwrap();
        fs::write(dir.join("sub/changed.py"), "b = 1\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-q", "-m", "first"]);
        fs::write(dir.join("sub/changed.py"), "b = 2\n").unwrap();
        fs::write(dir.join("new file.py"), "c = 1\n").unwrap();
        fs::write(dir.join("staged.py"), "d = 1\n").unwrap();
        run(&["add", "staged.py"]);

        let found = git(&dir).expect("a repository");
        assert_eq!(found.branch, "trunk");
        assert_eq!(found.changed.get("sub/changed.py"), Some(&"modified"));
        assert_eq!(found.changed.get("new file.py"), Some(&"untracked"));
        assert_eq!(found.changed.get("staged.py"), Some(&"added"));
        assert_eq!(found.changed.get("kept.py"), None);

        // opened on a folder inside the repository: paths are told from that folder
        let inner = git(&dir.join("sub")).expect("still a repository");
        assert_eq!(inner.changed.get("changed.py"), Some(&"modified"));
        assert_eq!(inner.changed.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_that_are_paths_are_refused() {
        assert!(name_ok("fib.py") && name_ok("my file.py"));
        assert!(!name_ok("") && !name_ok("..") && !name_ok("a/b.py") && !name_ok("."));
    }
}
