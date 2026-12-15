# Mode

The editor for [Party](https://github.com/partylang/party), the compiler that turns Python into native ARM64 code.

- **Badges** on every function: compiled to assembly, or left to CPython, with the reason.
- **Run** builds the file with Party and runs the binary.
- **Run configurations**: each file keeps its arguments and what it runs on. A run goes on until the program ends or you stop it, so servers work, and an address the program prints (`http://127.0.0.1:8000/`) gets an Open button.
- **Party for a whole project**: "Python, with Party for its modules" runs your program on your Python through Party's `python -m party.boost`, which compiles what it can of the project's own modules as they are imported, in the program and in every process it starts. A Django view that spent 1.8 s in a plain-Python loop answered in 0.07 s this way. Nothing outside the project is touched.
- **Race** runs Party and CPython side by side and shows the speedup, whether the outputs match, and memory.
- **Disco** is the notebook. Cells run on your Python; Party compiles the functions that loop or recurse. `race(fn, args)` in a cell times a compiled function against plain Python. MLX, PyTorch, NumPy and matplotlib work as they do in any notebook.
- **An IDE around it**, laid out like PyCharm: a project tree with git's colours, Search Everywhere (Cmd+P, or Shift twice), Find in Files, a terminal in the folder's virtual environment, tool windows you can resize and hide, a menu bar with shortcuts, and a status bar.
- **A first launch that teaches**: a welcome that checks your Python and Party, seven themes (Party Light and Dark, Confetti, Paper, Disco, Midnight, Sunset, or match the system), and Learn Mode, a twelve-step tour you do in the real editor on a small example project.
- **Packages**: Party has no package manager. An import is compiled from Party's own library or from a file next to the program; anything else runs on the Python that Mode uses, so you install it with pip into that environment.

## Run it

Needs macOS on Apple silicon, Python 3.12 or later, Rust and Node.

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
```

The package installs `Mode.app` in `/Applications`. The app carries its own copy of Party, taken from the `party` checkout next to this repository, so it works on a Mac where Party is not installed.

## The VS Code extension

The same features inside VS Code (and Cursor): badges above each function, a Mode view in the secondary side bar with Run and Race, a Packages view, and Disco as a kernel for `.ipynb` notebooks.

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
| `python/mode_probe.py` | Asks Party what it will compile in a file |
| `python/disco_kernel.py` | The Disco kernel |
| `src/`, `media/`, `package.json` | The VS Code extension |
| `test/` | Tests for the Python and Node engines |

## Tests

```
PYTHONPATH=../party python3 test/test_kernel.py
cd app/src-tauri && cargo test
node --test test/core.test.mjs
npm run test:vscode        # the extension, inside VS Code's extension host
```
