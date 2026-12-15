#!/usr/bin/env python3
"""The Disco kernel: an ordinary Python session that Party speeds up as you go.

The editor starts this file with the project's Python, sends one cell at a
time, and gets back what the cell did. The session keeps its variables between
cells, like any notebook kernel.

What Party adds: before a cell runs, the functions it defines that only
compute (party/auto.py picks them) are compiled to assembly and loaded
(party/accel.py). Each one gets a guard in front (party/autorun.py): the
compiled version runs when the arguments have the types it was compiled for,
and in every other case, or if it raises, the Python function runs. So a cell
behaves as it would without Party, only faster where Party could help.

Protocol: one JSON object per line.
  in  (stdin)   {"id": 1, "code": "..."}            run a cell
                {"id": 2, "op": "shutdown"}
  out (fd 3, or stdout with --proto-stdout)
                {"ready": true, "python": "3.14.1", "party": "0.1.0"}
                {"id": 1, "ok": true, "result": "42" | null, "html": null,
                 "images": ["<base64 PNG>", ...], "seconds": 0.04,
                 "compiled": ["fib"], "kept": {"show": "why"}, "buildSeconds": 0.31}
                {"id": 1, "ok": false, "ename": "ValueError", "evalue": "...",
                 "traceback": ["..."], ...}
What the cell prints goes to the real stdout and stderr, which the editor
reads while the cell runs: compiled code and C libraries write there too.

Machine learning code needs nothing special: MLX, PyTorch and NumPy import
and run here as in any Python session, and Party leaves their calls alone.
Figures a cell draws with matplotlib come back in "images" (the kernel uses
the Agg backend unless MPLBACKEND says otherwise, so no window opens).
"""
import ast
import json
import os
import signal
import sys
import tempfile
import time
import traceback


class Twins(dict):
    """Globals for the plain-Python twins of compiled functions: a twin sees
    the other twins first, then everything else in the notebook."""

    def __init__(self, ns):
        super().__init__()
        self.notebook = ns

    def __missing__(self, key):
        return self.notebook[key]


def _seconds(value):
    if value < 0.001:
        return f"{value * 1e6:.0f} µs"
    if value < 1:
        return f"{value * 1000:.1f} ms"
    return f"{value:.2f} s"


class Race:
    """What race() returns: both times, and whether the results agree."""

    def __init__(self, call, party, python, same, value):
        self.call, self.party, self.python, self.same, self.value = call, party, python, same, value
        self.speedup = python / party if party > 0 else float("inf")

    def headline(self):
        if self.speedup >= 1:
            return f"{self.speedup:.3g}× faster with Party"
        return f"{1 / self.speedup:.3g}× slower with Party"

    def verdict(self):
        return {True: "same result from both", False: "THE RESULTS DIFFER", None: "results not compared"}[self.same]

    def __repr__(self):
        return f"{self.call}: Party {_seconds(self.party)}, CPython {_seconds(self.python)}, {self.headline()}, {self.verdict()}"

    def _repr_html_(self):
        import html
        longest = max(self.party, self.python) or 1.0
        rows = ""
        for label, value, colour in (("Party", self.party, "#e81ca2"), ("CPython", self.python, "#008ee6")):
            rows += (f'<span>{label}</span><div><div style="height:10px;border-radius:4px;min-width:3px;'
                     f'width:{100 * value / longest:.2f}%;background:{colour}"></div></div>'
                     f'<span style="font-variant-numeric:tabular-nums;text-align:right">{_seconds(value)}</span>')
        return ('<div style="max-width:560px;padding:4px 0">'
                f'<div style="font-weight:650;margin-bottom:8px">{html.escape(self.call)} · {self.headline()}</div>'
                f'<div style="display:grid;grid-template-columns:auto 1fr auto;gap:6px 12px;align-items:center">{rows}</div>'
                f'<div style="opacity:.7;margin-top:8px">{self.verdict().capitalize()}.</div></div>')


class Session:
    def __init__(self):
        self.ns = {"__name__": "__main__", "__builtins__": __builtins__}
        self.twins = Twins(self.ns)
        self.kinds = {}
        self.ns["race"] = self.race
        self.count = 0
        self.folder = tempfile.mkdtemp(prefix="party-disco-")
        try:
            from party import accel, auto, autorun
            self.party = (accel, auto, autorun)
            import party
            self.version = party.__version__
        except Exception:
            self.party, self.version = None, None

    # ---- Party ----------------------------------------------------------

    def compile(self, code):
        """Compile what Party can of a cell. Returns ({name: guard maker},
        compiled names, {name: why not}, seconds spent building)."""
        if self.party is None:
            return {}, [], {}, 0.0
        accel, auto, autorun = self.party
        try:
            plan = auto.plan(code)
        except (SyntaxError, RecursionError):
            return {}, [], {}, 0.0
        tree = ast.parse(code)
        defined = [st.name for st in tree.body if isinstance(st, ast.FunctionDef)]
        if plan is None:
            return {}, [], {name: "it uses something outside this cell, or does I/O" for name in defined}, 0.0
        derived, busy, reasons = plan
        kept = dict(reasons)
        for name in defined:
            if name not in busy and name not in kept:
                kept[name] = "it has no loop and does not recurse, so compiling it would not pay"
        if not busy:
            return {}, [], kept, 0.0
        path = os.path.join(self.folder, f"cell_{self.count}.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write(derived)
        start = time.perf_counter()
        try:
            module = accel.load(path)
        except Exception as e:      # AccelError, or the assembler: the cell still runs, on CPython
            for name in busy:
                kept[name] = f"Party could not compile it ({e})".splitlines()[0][:200]
            return {}, [], kept, time.perf_counter() - start
        seconds = time.perf_counter() - start
        specs = module._manifest["functions"]
        fast, compiled = {}, []
        for name in busy:
            if name in specs:
                compiled.append(name)
                fast[name] = (getattr(module, name), specs[name]["types"])
            else:
                kept[name] = module._manifest["skipped"].get(name, "its types cannot cross into compiled code")
        return fast, compiled, kept, seconds

    # ---- race -----------------------------------------------------------

    def race(self, fn, *args):
        """race(fn, *args): time the compiled fn against its plain-Python twin."""
        name = getattr(fn, "__name__", repr(fn))
        twin = self.twins.get(name)
        if twin is None or name not in self.kinds or self.ns.get(name) is not fn:
            raise ValueError(f"{name} was not compiled by Party in this notebook, so there is nothing to race")
        kinds = self.kinds[name]
        fits = self.party[2].fits
        if len(args) != len(kinds) or not all(fits(value, kind) for value, kind in zip(args, kinds)):
            raise ValueError(f"the compiled {name} takes ({', '.join(kinds)}); with these arguments it runs in Python")
        call = f"{name}({', '.join(repr(a) if len(repr(a)) < 40 else type(a).__name__ for a in args)})"
        start = time.perf_counter()
        fast = fn(*args)
        party = time.perf_counter() - start
        start = time.perf_counter()
        slow = twin(*args)
        python = time.perf_counter() - start
        try:
            same = bool(fast == slow)
        except Exception:
            same = None
        return Race(call, party, python, same, fast)

    # ---- figures --------------------------------------------------------

    @staticmethod
    def figures():
        """The matplotlib figures the cell left open, as base64 PNGs; they are closed."""
        plt = sys.modules.get("matplotlib.pyplot")
        if plt is None:
            return []
        found = []
        try:
            import base64
            import io
            for number in plt.get_fignums():
                data = io.BytesIO()
                plt.figure(number).savefig(data, format="png", bbox_inches="tight", dpi=144)
                found.append(base64.b64encode(data.getvalue()).decode("ascii"))
            plt.close("all")
        except Exception:
            pass
        return found

    # ---- running a cell -------------------------------------------------

    def run(self, code):
        self.count += 1
        name = f"<cell {self.count}>"
        reply = {"result": None, "html": None, "images": [], "compiled": [], "kept": {}, "buildSeconds": 0.0}
        try:
            tree = ast.parse(code, name)
        except SyntaxError as e:
            return dict(reply, ok=False, seconds=0.0, ename="SyntaxError", evalue=f"{e.msg} (line {e.lineno})",
                        traceback=traceback.format_exception_only(type(e), e))
        fast, compiled, kept, build = self.compile(code)
        reply.update(compiled=compiled, kept=kept, buildSeconds=round(build, 3))
        for node in tree.body:                # a function defined again without being compiled has no twin
            if isinstance(node, ast.FunctionDef) and node.name not in fast:
                self.kinds.pop(node.name, None)
                self.twins.pop(node.name, None)
        if fast:
            _, _, autorun = self.party

            def party_fast(fn_name):
                def decorate(fn):
                    native, kinds = fast[fn_name]
                    return autorun.guard(fn, native, kinds)
                return decorate

            self.ns["__party_fast__"] = party_fast
            twins = ast.Module([n for n in tree.body if isinstance(n, ast.FunctionDef)], [])
            exec(compile(twins, name, "exec"), self.twins)       # before the guards go on: plain Python
            for fn_name, (_, kinds) in fast.items():
                self.kinds[fn_name] = [str(k) for k in kinds]
            for node in tree.body:
                if isinstance(node, ast.FunctionDef) and node.name in fast:
                    marker = ast.Call(ast.Name("__party_fast__", ast.Load()), [ast.Constant(node.name)], [])
                    node.decorator_list.insert(0, ast.copy_location(marker, node))
            ast.fix_missing_locations(tree)
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):     # the value of a last expression is shown
            last = ast.Expression(tree.body.pop().value)
            ast.fix_missing_locations(last)
        import linecache
        linecache.cache[name] = (len(code), None, code.splitlines(True), name)
        start = time.perf_counter()
        try:
            exec(compile(tree, name, "exec"), self.ns)
            if last is not None:
                value = eval(compile(last, name, "eval"), self.ns)
                if value is not None:
                    self.ns["_"] = value
                    reply["result"] = repr(value)
                    to_html = getattr(value, "_repr_html_", None)
                    if callable(to_html):
                        try:
                            reply["html"] = to_html()
                        except Exception:
                            pass
        except BaseException as e:      # KeyboardInterrupt and SystemExit end the cell, not the kernel
            seconds = time.perf_counter() - start
            tb = e.__traceback__.tb_next if e.__traceback__ is not None else None    # without the kernel's own frame
            lines = traceback.format_exception(type(e), e, tb)
            return dict(reply, ok=False, seconds=round(seconds, 4), ename=type(e).__name__, evalue=str(e), traceback=lines,
                        images=self.figures())
        finally:
            sys.stdout.flush()
            sys.stderr.flush()
        seconds = time.perf_counter() - start
        return dict(reply, ok=True, seconds=round(seconds, 4), images=self.figures())


def main(argv):
    proto = sys.stdout if "--proto-stdout" in argv else os.fdopen(3, "w", encoding="utf-8")
    if "--proto-stdout" in argv:
        sys.stdout = sys.stderr     # test mode: what cells print goes to stderr

    def send(message):
        proto.write(json.dumps(message) + "\n")
        proto.flush()

    os.environ.setdefault("MPLBACKEND", "Agg")
    session = Session()
    signal.signal(signal.SIGINT, signal.default_int_handler)
    send({"ready": True, "python": ".".join(str(n) for n in sys.version_info[:3]), "party": session.version,
          "executable": sys.executable})
    while True:
        try:
            line = sys.stdin.readline()
        except KeyboardInterrupt:       # an interrupt between cells
            continue
        if not line:
            break
        try:
            request = json.loads(line)
        except ValueError:
            continue
        if request.get("op") == "shutdown":
            break
        try:
            reply = session.run(request.get("code", ""))
        except KeyboardInterrupt:       # an interrupt while compiling
            reply = {"ok": False, "ename": "KeyboardInterrupt", "evalue": "", "traceback": [], "seconds": 0.0,
                     "result": None, "html": None, "images": [], "compiled": [], "kept": {}, "buildSeconds": 0.0}
        send(dict(reply, id=request.get("id")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
