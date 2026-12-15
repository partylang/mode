#!/usr/bin/env python3
"""End-to-end test of python/disco_kernel.py: starts it the way the editor
does (requests on stdin, replies on fd 3) and checks what cells do."""
import json
import os
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
KERNEL = os.path.join(os.path.dirname(HERE), "python", "disco_kernel.py")


class Kernel:
    def __init__(self):
        read, write = os.pipe()
        self.proc = subprocess.Popen([sys.executable, "-u", KERNEL], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, pass_fds=(), preexec_fn=lambda: os.dup2(write, 3),
                                     close_fds=False, text=True)
        os.close(write)
        self.replies = os.fdopen(read, "r", encoding="utf-8")
        self.next = 0
        self.hello = json.loads(self.replies.readline())
        os.set_blocking(self.proc.stdout.fileno(), False)

    def run(self, code):
        self.next += 1
        self.proc.stdin.write(json.dumps({"id": self.next, "code": code}) + "\n")
        self.proc.stdin.flush()
        reply = json.loads(self.replies.readline())
        assert reply["id"] == self.next, reply
        time.sleep(0.02)
        reply["stdout"] = self.printed()
        return reply

    def printed(self):
        data = b""
        while True:
            try:
                chunk = os.read(self.proc.stdout.fileno(), 65536)
            except BlockingIOError:
                break
            if not chunk:
                break
            data += chunk
        return data.decode()

    def close(self):
        self.proc.stdin.write(json.dumps({"op": "shutdown"}) + "\n")
        self.proc.stdin.flush()
        return self.proc.wait(timeout=10)


failures = 0


def check(what, ok, detail=""):
    global failures
    failures += not ok
    print("ok  " if ok else "FAIL", what, "" if ok else f"\n     {detail}")


k = Kernel()
check("the kernel says hello with its Python and Party versions", k.hello.get("ready") and k.hello.get("party"), k.hello)

r = k.run("def fib(n):\n    if n < 2:\n        return n\n    return fib(n - 1) + fib(n - 2)\n\nfib(27)")
check("a function defined and called in one cell gives its value", r["ok"] and r["result"] == "196418", r)
check("fib was compiled by Party", r["compiled"] == ["fib"] and r["buildSeconds"] > 0, r)

# a copy Party does not see (it only compiles top-level functions), to measure against
k.run("def make():\n    def pyfib(n):\n        return n if n < 2 else pyfib(n - 1) + pyfib(n - 2)\n    return pyfib\n\npyfib = make()")
r = k.run("import time\nt = time.perf_counter(); a = fib(30); fast = time.perf_counter() - t\n"
          "t = time.perf_counter(); b = pyfib(30); slow = time.perf_counter() - t\n(a == b, slow / fast > 3)")
check("the compiled fib agrees with the Python one and is over 3 times faster", r["ok"] and r["result"] == "(True, True)", r)
r = k.run("round(slow / fast)")
print("     speedup of fib(30) in the notebook:", r["result"])

r = k.run("x = 21")
check("an assignment shows nothing", r["ok"] and r["result"] is None, r)
r = k.run("x * 2")
check("variables stay between cells", r["result"] == "42", r)

r = k.run("print('hello'); print('there')")
check("what a cell prints arrives on stdout", r["ok"] and r["stdout"] == "hello\nthere\n", r)

r = k.run("def shout(text):\n    return text.upper() + '!'\n\nshout('party')")
check("a function Party leaves alone still works, with the reason given", r["result"] == "'PARTY!'" and "shout" in r["kept"]
      and r["compiled"] == [], r)

r = k.run("def twice(n):\n    t = 0\n    for i in range(n):\n        t += fib(10) * x\n    return t\n\ntwice(3)")
check("a function that uses names from earlier cells runs on CPython", r["ok"] and r["result"] == str(3 * 55 * 21)
      and "twice" in r["kept"], r)

r = k.run("def powsum(a, b):\n    t = 0\n    for i in range(3):\n        t += a ** b\n    return t\n\n(powsum(2, 10), powsum(2, 100))")
check("a compiled function that overflows 64 bits falls back to Python's big integers",
      r["compiled"] == ["powsum"] and r["result"] == str((3 * 2 ** 10, 3 * 2 ** 100)), r)

r = k.run("def total(xs: list[float]) -> float:\n    t = 0.0\n    for v in xs:\n        t += v\n    return t\n\n"
          "(total([1.5, 2.5]), total([1, 2]), total((1.5,)))")
check("typed list arguments: compiled for floats, Python for anything else", r["compiled"] == ["total"]
      and r["result"] == "(4.0, 3.0, 1.5)", r)

r = k.run("def fib(n):\n    a, b = 0, 1\n    for i in range(n):\n        a, b = b, a + b\n    return a\n\n(fib(27), fib(90))")
check("redefining a function compiles and uses the new one", r["compiled"] == ["fib"]
      and r["result"] == "(196418, 2880067194370816120)", r)

r = k.run("1 / 0")
check("an error is reported with its name and a traceback that names the cell", not r["ok"] and r["ename"] == "ZeroDivisionError"
      and any("<cell" in line for line in r["traceback"]) and not any("disco_kernel" in line for line in r["traceback"]), r)
r = k.run("def broken(:")
check("a syntax error is reported", not r["ok"] and r["ename"] == "SyntaxError", r)
r = k.run("x")
check("the session survives errors", r["result"] == "21", r)

k.next += 1
k.proc.stdin.write(json.dumps({"id": k.next, "code": "while True:\n    pass"}) + "\n")
k.proc.stdin.flush()
time.sleep(0.5)
k.proc.send_signal(signal.SIGINT)
r = json.loads(k.replies.readline())
check("an interrupt stops a cell that never ends", not r["ok"] and r["ename"] == "KeyboardInterrupt", r)
r = k.run("x + 1")
check("... and the session goes on", r["result"] == "22", r)

class_cell = "class P:\n    def _repr_html_(self):\n        return '<b>party</b>'\n\nP()"
r = k.run(class_cell)
check("a value that has an HTML form sends it", r["ok"] and r["html"] == "<b>party</b>", r)

r = k.run("def collatz(n):\n    steps = 0\n    while n != 1:\n        n = n // 2 if n % 2 == 0 else 3 * n + 1\n        steps += 1\n    return steps\n\ndef longest(limit):\n    best = 0\n    for i in range(1, limit):\n        s = collatz(i)\n        if s > best:\n            best = s\n    return best\n\nr = race(longest, 60000)\n(r.same, r.value, r.speedup > 3, 'faster with Party' in repr(r), '#e81ca2' in r._repr_html_())")
check("race() times a compiled function against plain Python, twins calling twins", r["ok"] and r["result"] == "(True, 339, True, True, True)", r)
r = k.run("race(longest, 'x')")
check("race() refuses arguments the compiled function does not take", not r["ok"] and r["ename"] == "ValueError" and "runs in Python" in r["evalue"], r)
r = k.run("race(len, [1])")
check("race() refuses a function Party did not compile", not r["ok"] and "nothing to race" in r["evalue"], r)
r = k.run("def longest(limit):\n    return limit\n\nrace(longest, 5)")
check("... including one defined again without being compiled", not r["ok"] and "nothing to race" in r["evalue"], r)

check("the kernel shuts down cleanly", k.close() == 0)
sys.exit(1 if failures else 0)
