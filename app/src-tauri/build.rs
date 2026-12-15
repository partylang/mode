use std::fs;
use std::path::Path;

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
            fs::copy(&source, to.join(name)).unwrap_or_else(|e| panic!("cannot copy {name}: {e}"));
        } else if !to.join(name).is_file() {
            panic!("{} is missing and there is no earlier copy of it", source.display());
        }
    }
}

/// Party itself is Python source (MIT). The app carries a copy, so that Mode
/// works on a Mac where Party is not installed anywhere. It is taken from the
/// `party` checkout next to this repository; without one, an earlier copy is
/// kept, and without that the app is built without Party and says so.
fn copy_party() {
    let from = Path::new("../../../party");
    let to = Path::new("resources/party");
    fs::create_dir_all(to).expect("cannot create resources/party");
    fs::write(to.join("README.txt"), "The Party compiler, as shipped inside Mode. https://github.com/partylang/party\n").expect("cannot write resources/party/README.txt");
    println!("cargo:rerun-if-changed={}", from.join("party").display());
    if !from.join("party/__init__.py").is_file() {
        if !to.join("party/__init__.py").is_file() {
            println!("cargo:warning=no Party checkout at ../../../party: this build of Mode does not carry Party");
        }
        return;
    }
    let _ = fs::remove_dir_all(to.join("party"));
    fn copy(from: &Path, to: &Path) {
        fs::create_dir_all(to).unwrap_or_else(|e| panic!("cannot create {}: {e}", to.display()));
        for entry in fs::read_dir(from).unwrap_or_else(|e| panic!("cannot read {}: {e}", from.display())).flatten() {
            let path = entry.path();
            let name = entry.file_name();
            if path.is_dir() {
                if name != "__pycache__" {
                    copy(&path, &to.join(&name));
                }
            } else if path.extension().is_some_and(|x| x == "py") {
                println!("cargo:rerun-if-changed={}", path.display());
                fs::copy(&path, to.join(&name)).unwrap_or_else(|e| panic!("cannot copy {}: {e}", path.display()));
            }
        }
    }
    copy(&from.join("party"), &to.join("party"));
    if from.join("LICENSE").is_file() {
        fs::copy(from.join("LICENSE"), to.join("LICENSE")).expect("cannot copy Party's LICENSE");
    }
}

fn main() {
    copy_engine();
    copy_party();
    tauri_build::build()
}
