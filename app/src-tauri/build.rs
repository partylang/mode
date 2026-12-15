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

fn main() {
    copy_engine();
    tauri_build::build()
}
