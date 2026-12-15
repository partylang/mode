// Sample answers, for looking at the screens in a plain browser (?shot=race|done|disco). Not used inside Mode.
const listeners = {};
const emit = (name, payload) => (listeners[name] || []).forEach((fn) => fn(payload));
const FIB = 'import requests\nfrom helpers import label\n\ndef fib(n):\n    if n < 2:\n        return n\n    return fib(n - 1) + fib(n - 2)\n\ndef fetch(url):\n    return requests.get(url).text\n\nprint(label(fib(36)))\n';
const lane = (status, seconds, more) => ({ status, seconds, exit: status === "finished" ? 0 : null, memoryMb: null, stdout: "", stderr: "", ...more });
const build = { ok: true, seconds: 0.31, hybrid: true, compiled: ["fib"], notes: "" };
const shot = new URLSearchParams(location.search).get("shot");
export default {
  listen: async (name, fn) => { (listeners[name] ||= []).push(fn); return () => {}; },
  invoke: async (command, args) => {
    switch (command) {
      case "pick_folder": return "/Users/you/projects/hello-party";
      case "open_folder": return args.path;
      case "open_examples": return "/Users/you/Library/Application Support/org.partylang.mode/Examples";
      case "list_files": return [{ path: "data", name: "data", dir: true, depth: 0 }, { path: "data/primes.txt", name: "primes.txt", dir: false, depth: 1 }, { path: "fib.py", name: "fib.py", dir: false, depth: 0 }, { path: "helpers.py", name: "helpers.py", dir: false, depth: 0 }, { path: "explore.ipynb", name: "explore.ipynb", dir: false, depth: 0 }, { path: "README.md", name: "README.md", dir: false, depth: 0 }];
      case "git_info": return { branch: "main", changed: { "fib.py": "modified", "explore.ipynb": "untracked" } };
      case "search_text": return { hits: args.query ? [{ path: "fib.py", line: 4, column: 5, text: "def fib(n):" }, { path: "fib.py", line: 7, column: 12, text: "    return fib(n - 1) + fib(n - 2)" }, { path: "helpers.py", line: 2, column: 24, text: "    return f\"result: {fib}\"" }] : [], more: false };
      case "read_file": return args.path.endsWith(".ipynb") ? (await import("./Disco.jsx")).EXAMPLE : FIB;
      case "environment": return { python: { path: "python3" }, env: { python: "3.14.7", party: "0.1.0", venv: true, recentEnough: true, executable: "/Users/you/projects/hello-party/.venv/bin/python", machine: "aarch64-apple-darwin25.6.0" }, problem: null };
      case "analyze": return { mode: "hybrid", reason: { line: 1, message: "module 'requests' is not available: Party has no version of it yet" }, functions: [{ name: "fib", line: 4, compiled: true, why: "" }, { name: "fetch", line: 9, compiled: false, why: "the name 'requests'" }], imports: [{ name: "requests", line: 1, tier: "cpython" }, { name: "helpers", line: 2, tier: "local" }], race: { safe: true, unsafe: [], differs: [] } };
      case "start":
        setTimeout(() => emit("session", shot === "done"
          ? { id: 1, kind: "race", file: "fib.py", phase: "done", build, same: true, speedup: 17.05, party: lane("finished", 0.044, { memoryMb: 1.4, stdout: "result: 14930352\n" }), cpython: lane("finished", 0.75, { memoryMb: 13.6, stdout: "result: 14930352\n" }) }
          : { id: 1, kind: "race", file: "fib.py", phase: "running", build, party: lane("finished", 0.044, { stdout: "result: 14930352\n" }), cpython: lane("running", 0.31) }), 50);
        return 1;
      case "disco_run":
        setTimeout(() => emit("disco", { notebook: args.notebook, message: { id: 1, ok: true, result: "832040", html: null, images: [], compiled: ["fib"], kept: {}, seconds: 0.0051, buildSeconds: 0.31 } }), 50);
        return 1;
      default: return null;
    }
  },
};
