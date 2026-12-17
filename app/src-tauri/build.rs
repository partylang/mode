use std::fs;
use std::path::Path;

/// Writes a file only if it is not there already with these bytes. `tauri dev` watches this
/// folder: a build that touched what it copies would start the next build.
fn put(to: &Path, bytes: &[u8]) {
    if fs::read(to).map(|have| have != bytes).unwrap_or(true) {
        fs::write(to, bytes).unwrap_or_else(|e| panic!("cannot write {}: {e}", to.display()));
    }
}

fn put_copy(from: &Path, to: &Path) {
    let bytes = fs::read(from).unwrap_or_else(|e| panic!("cannot read {}: {e}", from.display()));
    put(to, &bytes);
}

/// The two Python files of the engine live in `mode/python`; the app ships
/// copies of them as resources. They are copied here at build time and never
/// edited.
fn copy_engine() {
    let from = Path::new("../../python");
    let to = Path::new("resources/python");
    fs::create_dir_all(to).expect("cannot create resources/python");
    for name in ["mode_probe.py", "disco_kernel.py"] {
        let source = from.join(name);
        println!("cargo:rerun-if-changed={}", source.display());
        if source.is_file() {
            put_copy(&source, &to.join(name));
        } else if !to.join(name).is_file() {
            panic!("{} is missing and there is no earlier copy of it", source.display());
        }
    }}

/// Party itself is Python source and, for its cups, ARM64 assembly (MIT). The app carries a copy, so that Mode
/// works on a Mac where Party is not installed anywhere. It is taken from the
/// `party` checkout next to this repository; without one, an earlier copy is
/// kept, and without that the app is built without Party and says so.
fn copy_party() {
    let from = Path::new("../../../party");
    let to = Path::new("resources/party");
    fs::create_dir_all(to).expect("cannot create resources/party");
    put(&to.join("README.txt"), b"The Party compiler, as shipped inside Mode. https://github.com/partylang/party\n");
    println!("cargo:rerun-if-changed={}", from.join("party").display());
    if !from.join("party/__init__.py").is_file() {
        if !to.join("party/__init__.py").is_file() {
            println!("cargo:warning=no Party checkout at ../../../party: this build of Mode does not carry Party");
        }
        return;
    }
    fn copy(from: &Path, to: &Path) {
        fs::create_dir_all(to).unwrap_or_else(|e| panic!("cannot create {}: {e}", to.display()));
        let mut kept = Vec::new();
        for entry in fs::read_dir(from).unwrap_or_else(|e| panic!("cannot read {}: {e}", from.display())).flatten() {
            let path = entry.path();
            let name = entry.file_name();
            if path.is_dir() {
                if name != "__pycache__" {
                    copy(&path, &to.join(&name));
                    kept.push(name);
                }
            } else if path.extension().is_some_and(|x| x == "py" || x == "s") {
                println!("cargo:rerun-if-changed={}", path.display());
                put_copy(&path, &to.join(&name));
                kept.push(name);
            }
        }
        // what is no longer in Party goes from the copy too
        for entry in fs::read_dir(to).into_iter().flatten().flatten() {
            if !kept.contains(&entry.file_name()) {
                let path = entry.path();
                let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
            }
        }
    }
    copy(&from.join("party"), &to.join("party"));
    for name in ["LICENSE", "THIRD-PARTY-NOTICES.md"] {
        if from.join(name).is_file() {
            put_copy(&from.join(name), &to.join(name));
        }
    }
}

fn main() {
    copy_engine();
    copy_party();
    tauri_build::build()
}
