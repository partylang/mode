#!/usr/bin/env python3
"""What Party makes of a Python file, as JSON for the editor.

    python mode_probe.py analyze FILE     how the file builds, function by function
    python mode_probe.py env              which Python this is and whether it has Party

Runs on the Python the user picked for the project, because that is the Python
Party would build with: the answer depends on what is installed there.

`analyze` reports:
  mode        "assembly" (the whole program compiles), "hybrid" (it runs on
              CPython, with the functions Party could compile swapped in),
              "syntax" (it does not parse) or "noparty" (Party is not installed)
  reason      for hybrid: the line and the message that kept the program from
              compiling whole
  functions   every top-level function: compiled or not, and why not
  imports     every import: Party's own module, a file next to the program,
              or something that runs on CPython (and whether it is installed)
  race        whether running the program twice looks safe, and what does not
"""
import ast
import importlib.util
import json
import os
import platform
import sys

# Calls that make a second run of a program unsafe or pointless to compare.
UNSAFE_MODULES = {
    "socket": "opens network connections", "requests": "talks to the network", "urllib": "talks to the network",
    "http": "talks to the network", "httpx": "talks to the network", "aiohttp": "talks to the network",
    "subprocess": "starts other programs", "shutil": "copies, moves or deletes files", "smtplib": "sends mail",
    "sqlite3": "writes to a database", "tkinter": "opens windows",
}
UNSAFE_OS = {"remove", "unlink", "rename", "replace", "mkdir", "makedirs", "rmdir", "removedirs", "system", "popen",
             "kill", "chmod", "chown", "truncate", "symlink", "link"}
DIFFERS = {"random": "uses random numbers, so two runs can print different things",
           "time": "reads the clock, so two runs can print different things",
           "datetime": "reads the clock, so two runs can print different things",
           "uuid": "makes unique ids, so two runs print different things"}


def party_or_none():
    try:
        import party
        return party
    except Exception:       # not installed, or installed for another Python
        return None


def env():
    party = party_or_none()
    from sysconfig import get_config_vars
    shared = None
    if party is not None:
        from party import hybrid
        shared = hybrid.library() is not None
    cfg = get_config_vars()
    return {
        "python": ".".join(str(n) for n in sys.version_info[:3]),
        "executable": sys.executable,
        "prefix": sys.prefix,
        "venv": sys.prefix != getattr(sys, "base_prefix", sys.prefix),
        "party": getattr(party, "__version__", None) if party is not None else None,
        "partyPath": os.path.dirname(os.path.abspath(party.__file__)) if party is not None else None,
        "recentEnough": sys.version_info >= (3, 9),
        "cups": sys.version_info >= (3, 11),          # new enough for party.numpy, party.torch and party.yaml
        "sharedLibrary": shared,
        "machine": platform.machine(),
    }


def functions_of(tree):
    return [st for st in tree.body if isinstance(st, ast.FunctionDef)]


def import_tiers(tree, path, party):
    here = os.path.dirname(os.path.abspath(path))
    lib = os.path.join(os.path.dirname(os.path.abspath(party.__file__)), "lib") if party is not None else None
    stdlib = getattr(sys, "stdlib_module_names", frozenset())
    seen, found = set(), []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names = [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            names = [node.module]
        else:
            continue
        for full in names:
            root = full.split(".")[0]
            if root in seen or root == "__future__":
                continue
            seen.add(root)
            rel = root
            if any(os.path.isfile(p) for p in (os.path.join(here, rel + ".py"), os.path.join(here, rel, "__init__.py"))):
                tier, detail = "local", "a file next to the program: compiled with it"
            elif lib and os.path.isfile(os.path.join(lib, root + ".py")):
                tier, detail = "party", "Party's own version: compiled"
            else:
                try:
                    spec = importlib.util.find_spec(root)
                except (ImportError, ValueError):
                    spec = None
                if spec is None:
                    tier, detail = "missing", "not installed in this Python"
                elif root in stdlib:
                    tier, detail = "cpython", "standard library: runs on CPython"
                else:
                    tier, detail = "cpython", "installed package: runs on CPython"
            found.append({"name": root, "line": node.lineno, "tier": tier, "detail": detail})
    return sorted(found, key=lambda i: i["line"])


def race_check(tree):
    """What in the program makes running it twice unsafe (side effects) or
    makes the two outputs differ for reasons that are not Party's (clock, dice)."""
    unsafe, differs = [], []
    modules = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                modules[(a.asname or a.name).split(".")[0]] = a.name.split(".")[0]
        elif isinstance(node, ast.ImportFrom) and node.module:
            root = node.module.split(".")[0]
            if root in UNSAFE_MODULES:
                unsafe.append({"line": node.lineno, "what": f"{root} {UNSAFE_MODULES[root]}"})
            elif root in DIFFERS:
                differs.append({"line": node.lineno, "what": f"{root} {DIFFERS[root]}"})
    for alias, root in modules.items():
        line = next((n.lineno for n in ast.walk(tree) if isinstance(n, ast.Import)
                     and any((a.asname or a.name).split(".")[0] == alias for a in n.names)), 1)
        if root in UNSAFE_MODULES:
            unsafe.append({"line": line, "what": f"{root} {UNSAFE_MODULES[root]}"})
        elif root in DIFFERS:
            differs.append({"line": line, "what": f"{root} {DIFFERS[root]}"})
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        fn = node.func
        if isinstance(fn, ast.Name) and fn.id == "input":
            unsafe.append({"line": node.lineno, "what": "input() waits for typing"})
        elif isinstance(fn, ast.Name) and fn.id == "open":
            mode = node.args[1] if len(node.args) > 1 else next((k.value for k in node.keywords if k.arg == "mode"), None)
            if mode is None:
                continue        # reading
            if not isinstance(mode, ast.Constant) or not isinstance(mode.value, str) or set(mode.value) & set("wax+"):
                unsafe.append({"line": node.lineno, "what": "open() writes a file"})
        elif isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name) and modules.get(fn.value.id) == "os" \
                and fn.attr in UNSAFE_OS:
            unsafe.append({"line": node.lineno, "what": f"os.{fn.attr}() changes files or starts programs"})
    key = lambda i: (i["line"], i["what"])
    return {"safe": not unsafe, "unsafe": sorted(unsafe, key=key), "differs": sorted(differs, key=key)}


def analyze(path):
    with open(path, encoding="utf-8") as f:
        source = f.read()
    out = {"file": os.path.abspath(path)}
    try:
        tree = ast.parse(source, path)
    except SyntaxError as e:
        return dict(out, mode="syntax", reason={"line": e.lineno or 1, "message": e.msg or "invalid syntax"},
                    functions=[], imports=[], race={"safe": False, "unsafe": [], "differs": []})
    party = party_or_none()
    out["imports"] = import_tiers(tree, path, party)
    out["race"] = race_check(tree)
    defs = functions_of(tree)
    if party is None:
        return dict(out, mode="noparty", functions=[{"name": d.name, "line": d.lineno, "compiled": None, "why": ""} for d in defs])
    from party import cli, hybrid
    from party.typesys import CompileError
    try:
        cli.compile_source(source, path)
    except CompileError as e:
        if e.in_runtime:
            message = f"internal error in Party's runtime function {e.in_runtime}(): {e}"
        else:
            message = str(e)
        other = e.path if e.path and os.path.abspath(e.path) != os.path.abspath(path) else None
        out["reason"] = {"line": (e.lineno or 1) if not other else 1, "message": message, "file": other}
    except RecursionError:
        out["reason"] = {"line": 1, "message": "an expression is nested too deeply for Party's compiler"}
    except Exception as e:      # a bug in the compiler must not take the editor's answer with it
        out["reason"] = {"line": 1, "message": f"Party's compiler failed on this file ({type(e).__name__}: {e})"}
    else:
        return dict(out, mode="assembly",
                    functions=[{"name": d.name, "line": d.lineno, "compiled": True, "why": ""} for d in defs])
    # Not compiled whole: the program runs on CPython, and Party compiles the
    # functions that only compute (party/auto.py) into the same binary.
    out["hybridAvailable"] = hybrid.library() is not None
    names, reasons = [], {}
    try:
        from party import auto
        plan = auto.plan(source)
        if plan is not None:
            reasons = dict(plan[2])
            parts = hybrid.compile_parts(source, path)
            if parts is not None:
                names = list(parts[1])
                reasons.update(parts[2])
    except Exception as e:
        reasons = {d.name: f"Party could not look at it ({type(e).__name__})" for d in defs}
    functions = []
    for d in defs:
        if d.name in names:
            functions.append({"name": d.name, "line": d.lineno, "compiled": True, "why": ""})
        else:
            why = reasons.get(d.name) or "it has no loop and does not recurse, so compiling it would not pay"
            functions.append({"name": d.name, "line": d.lineno, "compiled": False, "why": why})
    return dict(out, mode="hybrid", functions=functions)


def main(argv):
    if len(argv) >= 1 and argv[0] == "env":
        result = env()
    elif len(argv) == 2 and argv[0] == "analyze":
        try:
            result = analyze(argv[1])
        except OSError as e:
            result = {"mode": "error", "reason": {"line": 1, "message": str(e)}}
    else:
        sys.stderr.write(__doc__)
        return 2
    json.dump(result, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
