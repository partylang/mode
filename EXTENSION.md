# Party Mode

[Party](https://github.com/partylang/party) compiles Python to native ARM64
code. This extension brings it into VS Code and Cursor: you see what Party
compiles, run it, and race it against CPython, without changing your code.

Needs a Mac with Apple silicon, Python 3.12 or newer, and Apple's command line
tools (`xcode-select --install`).

## What you get

- **Badges above every function.** "assembly" when Party compiles it, "CPython"
  when it does not, with the reason and the line.
- **Run.** The play button above a Python file, or the Mode view in the
  secondary side bar.
- **Run configurations.** "Arguments and more…" keeps, for each file, the
  arguments it is started with and what it runs on:
  - *A Party build*: the file is compiled and the binary runs.
  - *Python, with Party for its modules*: your program runs on your Python, and
    Party compiles what it can of the project's own modules as they are
    imported. This is the one for Django, FastAPI, Flask and anything else built
    on a framework. The panel lists what was compiled.
  - *Python alone*: for comparison.

  A run goes on until the program ends or you stop it, so servers work.
- **Race.** Party and CPython run the same file side by side. You get the
  speedup, whether both printed the same, and peak memory. A race that Party
  wins can be saved as a share card.
- **Show Assembly.** The ARM64 listing of the file, beside it.
- **Disco.** A kernel for `.ipynb` notebooks: cells run on your Python, and
  Party compiles the functions that loop or recurse. `race(fn, args)` in a cell
  times a compiled function against plain Python.
- **Packages.** What the file imports, which of it is installed, and a button
  that installs what is missing with pip.

## Start

1. Open a folder with Python in it.
2. Run **Mode: Set Up This Folder for Party** from the Command Palette. It
   makes a `.venv` in the folder and installs Party into it from
   github.com/partylang/party.
3. Open a Python file and press **Run with Party** or **Race against CPython**.

To use another Python, run **Mode: Select Python for Party**. For a notebook,
choose the kernel **Disco (Python + Party)**.

## Settings

| Setting | What it does |
|---|---|
| `partyMode.pythonPath` | The Python that Party builds with. Empty: the one the Python extension has selected, then `.venv` in the folder, then `python3`. |
| `partyMode.partyPath` | A folder that holds the `party` package, for a checkout of Party that is not installed in that Python. |
| `partyMode.raceTimeout` | Seconds after which a race is stopped. A run has no limit. |
| `partyMode.badges` | Show the badges above each function. |

## What it does not do

- It runs on macOS with Apple silicon only: Party writes ARM64 assembly.
- Party compiles the Python that loops and computes. Time spent inside a
  library that is already native code, such as NumPy or PyTorch, stays as it is.
- A workspace must be trusted: the extension builds and runs the code in it.

Party and this extension are free software under the GPL, version 3.
