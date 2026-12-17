<div align="center">
  <img src="media/mode-icon.svg" alt="" width="96">
  <h1>Mode</h1>
  <p><b>The Python editor that shows you what became machine code, and races it.</b></p>
  <p>
    <a href="https://github.com/partylang/mode-downloads/raw/main/0.1.0/mode-0.1.0.pkg"><b>Download for macOS</b></a> ·
    <a href="https://discord.gg/vk8fCCYk2M"><b>Join the Discord</b></a> ·
    <a href="https://github.com/partylang/party">Party, the compiler inside</a> ·
    <a href="#the-vs-code-extension">VS Code extension</a>
  </p>
</div>

![A race in Mode, in real time: the Mandelbrot program finishes in 0.038 s with Party while CPython is still running, ends at 17 times faster, and confetti falls](media/readme/race.gif)

You write ordinary Python. [Party](https://github.com/partylang/party) compiles it to native ARM64 code. Press **Race**, and Mode runs your program both ways, side by side. That is a real run, at its real speed.

Apple silicon Macs. Signed, notarized, free and open source (GPL 3). Party comes inside. It uses the Python you have, 3.9 or newer, also the one in Apple's command line tools (`xcode-select --install`), which Party needs anyway.

## Race

![Mode after a race: 17 times faster than CPython, the same output, 1.5 MB of memory against 13.7](media/readme/race.png)

- **A badge on every function**: compiled to assembly, or left to CPython, with the reason.
- **The same output, checked.** A race says how much faster, whether both printed the same and ended the same, and how much memory each took. A program that loses, loses on screen too.
- **The assembly** of your file is one tab away.
- **A share card** of a race that was won.

## Disco, the notebook

![A Disco notebook: a cell that says race(longest, 300000) shows 27.4 times faster with Party](media/readme/disco.png)

Cells run on your own Python, so NumPy, PyTorch, MLX and matplotlib work as they do in any notebook. Party compiles the functions that loop or recurse, and the line under each cell says which and why. `race(fn, args)` times a compiled function against plain Python. The keys are Jupyter's, and the files are `.ipynb`.

## An IDE around it

![Mode's theme picker with System, Party Light, Party Dark, Confetti, Paper, Disco, Midnight and Sunset](media/readme/themes.png)

- **Laid out like the IDEs you know**: a project tree with git's colours, Search Everywhere (Cmd+P, or Shift twice), Find in Files, a terminal in the folder's virtual environment, panes you drag to size.
- **Seven themes**, or whatever the system is on.
- **Learn Mode**: a twelve-step tour in the real editor, on a small example project.
- **Run configurations**: each file keeps its arguments and what it runs on. A server runs until you stop it, and the address it prints gets an Open button.
- **Party for a whole project**: "Python, with Party for its modules" runs your program on your Python through `python -m party.boost`, which compiles what it can of the project's own modules, in the program and in every process it starts. A Django view that spent 1.8 s in a plain-Python loop answered in 0.07 s this way. Nothing outside the project is touched.
- **Packages**: an import is compiled from Party's own library or from a file next to the program; anything else runs on the Python that Mode uses, and the Packages window installs it there with pip.
- **It updates itself**, when you say so.

The times on this page are from an Apple M5 Max with Python 3.15.2.

## Build it yourself

Needs macOS on Apple silicon, Python 3.9 or later, Rust and Node.

```
cd app
npm install
npm run tauri dev
```

A built app opens a folder given on the command line: `open Mode.app --args ~/project`.

Mode uses the `.venv` in the folder you open, then `python3`. Settings lets you pick another Python and a Party checkout. A development build looks for Party in `../party`.

`examples/` has a small program to race and a Disco notebook that uses MLX:

```
cd examples
python3 -m venv .venv
.venv/bin/pip install mlx matplotlib
```

## The installer

```
./osx.sh            # build and sign dist/mode-<version>.pkg; nothing is uploaded
./osx.sh notarize   # the same, then have Apple notarize it and staple the ticket
./osx.sh release    # the same, then publish it as a release of partylang/mode-downloads
```

The package installs `Mode.app` in `/Applications`. The app carries its own copy of Party, taken from the `party` checkout next to this repository, so it works on a Mac where Party is not installed.

## Updates

Mode updates itself. It looks at the newest release of [mode-downloads](https://github.com/partylang/mode-downloads) when it starts, every hour, and when its window comes back to the front; "Check for Updates…" in the Mode menu looks at once. A release is downloaded in the background and checked against the public key in `app/src-tauri/tauri.conf.json` (`plugins.updater`). Nothing is installed until you press "Update and restart": then files with changes are saved, a running program is stopped, the app is replaced and started again. macOS asks for a password, because the installer puts the app in `/Applications` as root.

A build without `plugins.updater`, such as one made from a clone, never looks. A development build looks only when it is started with `MODE_UPDATES=1`.

To release: raise the version in `app/src-tauri/tauri.conf.json`, `app/src-tauri/Cargo.toml` and `app/package.json`, then `NOTES="What is new" ./osx.sh release`. It makes the installer, `Mode.app.tar.gz` (the same notarized app), its signature and `latest.json`, and attaches the four to release `v<version>`. Then commit the installer to mode-downloads as `<version>/mode-<version>.pkg`, and point the download links of its README and of this one at it. The updates are signed with `~/.tauri/mode.key`; a Mode that is installed accepts nothing else, so that key and its password must not be lost.

## The VS Code extension

The same features inside VS Code (and Cursor): badges above each function, a Mode view in the secondary side bar with Run and Race, run configurations ("Arguments and more…": a file's arguments, and whether it runs as a Party build, on Python with Party for its modules, or on Python alone), a Packages view, and Disco as a kernel for `.ipynb` notebooks. `EXTENSION.md` is its page on the Marketplace.

```
npm install
npm run package
code --install-extension party-mode-0.1.0.vsix
```

"Mode: Set Up This Folder for Party" makes a `.venv` in the folder and installs Party into it. "Mode: Select Python for Party" picks another Python. For a notebook, choose the kernel "Disco (Python + Party)".

## Layout

| Path | What it is |
|---|---|
| `app/` | The Mode app: Tauri 2, React, CodeMirror |
| `app/src-tauri/src/engine.rs` | Build, run and race |
| `app/src-tauri/src/kernel.rs` | Talks to the Disco kernel |
| `app/src/updater.js`, `app/src/UpdateNotice.jsx` | Mode updating itself |
| `python/mode_probe.py` | Asks Party what it will compile in a file |
| `python/disco_kernel.py` | The Disco kernel |
| `src/`, `media/`, `package.json` | The VS Code extension |
| `mode-downloads/` | A submodule: the repository whose releases carry the installer and the files Mode updates itself from |
| `test/` | Tests for the Python and Node engines |

## Tests

```
PYTHONPATH=../party python3 test/test_kernel.py
cd app/src-tauri && cargo test
node --test test/core.test.mjs
npm run test:vscode        # the extension, inside VS Code's extension host
```
