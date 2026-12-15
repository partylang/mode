// The parts of Mode that do not need the editor: finding out about a Python,
// asking Party about a file, building, running and racing. The tests run this
// file on plain Node.
import { ChildProcess, execFile, spawn } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export interface Python {
  /** The interpreter to run. */
  path: string;
  /** A folder holding the `party` package, when Party is not installed in that interpreter. */
  partyPath?: string;
}

export interface Env {
  python: string;
  executable: string;
  prefix: string;
  venv: boolean;
  party: string | null;
  partyPath: string | null;
  recentEnough: boolean;
  sharedLibrary: boolean | null;
}

export interface FunctionInfo {
  name: string;
  line: number;
  compiled: boolean | null;
  why: string;
}

export interface ImportInfo {
  name: string;
  line: number;
  tier: "party" | "local" | "cpython" | "missing";
  detail: string;
}

export interface Finding {
  line: number;
  what: string;
}

export interface Analysis {
  file: string;
  mode: "assembly" | "hybrid" | "syntax" | "noparty" | "error";
  reason?: { line: number; message: string; file?: string | null };
  functions: FunctionInfo[];
  imports: ImportInfo[];
  race: { safe: boolean; unsafe: Finding[]; differs: Finding[] };
  hybridAvailable?: boolean;
}

const LIMIT_OUTPUT = 200_000; // characters of a program's output that are kept

/** The environment a Party or Python process gets: the user's, plus the Party checkout if one is configured. */
export function environment(python: Python): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (python.partyPath) {
    env.PYTHONPATH = python.partyPath + (env.PYTHONPATH ? path.delimiter + env.PYTHONPATH : "");
  }
  return env;
}

function json<T>(python: Python, args: string[], timeoutMs = 60_000): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(python.path, args, { env: environment(python), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !stdout) {
        reject(new Error(stderr.trim() || error.message));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as T);
      } catch {
        reject(new Error(`unexpected answer from ${python.path}: ${stdout.slice(0, 200)}`));
      }
    });
  });
}

export function probeEnv(python: Python, probe: string): Promise<Env> {
  return json<Env>(python, [probe, "env"], 20_000);
}

export function analyze(python: Python, probe: string, file: string): Promise<Analysis> {
  return json<Analysis>(python, [probe, "analyze", file]);
}

// ---- building -----------------------------------------------------------

export interface Build {
  ok: boolean;
  binary: string;
  seconds: number;
  /** True when the program could not be compiled whole and runs on the Python inside the binary. */
  hybrid: boolean;
  /** For a hybrid binary: the functions Party compiled into it. */
  compiled: string[];
  /** What Party said: the error when the build failed, its notes otherwise. */
  notes: string;
}

/** Where the binary of a source file goes: a folder of its own under the system's temporary directory. */
export function buildFolder(file: string): string {
  const key = crypto.createHash("sha256").update(path.resolve(file)).digest("hex").slice(0, 16);
  return path.join(os.tmpdir(), "party-mode", key);
}

// macOS checks a new binary the first time it starts, which takes 100 to 400 ms and would be counted as the
// program's time (a 5 ms program would look slower than CPython). So a fresh binary is started once before it is
// timed, WITHOUT running the program: a library inserted into it leaves the process before `main` begins. The
// check happens, nothing the user wrote runs, nothing is printed, no file is touched.
const LEAVE_C = "#include <unistd.h>\n__attribute__((constructor)) static void leave(void) { _exit(0); }\n";

function leaveLibrary(): Promise<string | null> {
  const folder = path.join(os.tmpdir(), "party-mode");
  const lib = path.join(folder, "leave.dylib");
  if (fs.existsSync(lib)) {
    return Promise.resolve(lib);
  }
  fs.mkdirSync(folder, { recursive: true });
  const source = path.join(folder, "leave.c");
  fs.writeFileSync(source, LEAVE_C);
  const staged = `${lib}.${process.pid}.tmp`;
  return new Promise((resolve) => {
    execFile("cc", ["-dynamiclib", "-o", staged, source], { timeout: 60_000 }, (error) => {
      if (error) {
        resolve(null);
        return;
      }
      fs.renameSync(staged, lib);
      resolve(lib);
    });
  });
}

/** Lets macOS check a fresh binary without running the program in it. */
export async function warmUp(binary: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (process.platform !== "darwin") {
    return;
  }
  const lib = await leaveLibrary();
  if (lib === null) {
    return;
  }
  await new Promise<void>((resolve) => {
    execFile(binary, [], { env: { ...env, DYLD_INSERT_LIBRARIES: lib }, timeout: 15_000 }, () => resolve());
  });
}

export function build(python: Python, file: string): Promise<Build> {
  const folder = buildFolder(file);
  fs.mkdirSync(folder, { recursive: true });
  const binary = path.join(folder, path.basename(file, path.extname(file)) || "program");
  const start = process.hrtime.bigint();
  return new Promise((resolve) => {
    execFile(python.path, ["-m", "party", file, "-o", binary], { env: environment(python), cwd: path.dirname(file), timeout: 120_000 }, (error, _stdout, stderr) => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const hybrid = stderr.includes("this binary will run on CPython");
      const named = /used when the argument types fit: (.*)/.exec(stderr);
      const ok = !error && fs.existsSync(binary);
      const done = ok ? warmUp(binary, environment(python)) : Promise.resolve();
      void done.then(() => resolve({
        ok,
        binary,
        seconds,
        hybrid,
        compiled: named ? named[1].split(",").map((s) => s.trim()).filter(Boolean) : [],
        notes: (stderr.trim() || (error ? error.message : "")).slice(-4000),
      }));
    });
  });
}

/** The assembly Party writes for a file, or its error. */
export function assembly(python: Python, file: string): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    execFile(python.path, ["-m", "party", "-S", "-o", "-", file], { env: environment(python), cwd: path.dirname(file), timeout: 120_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve(error ? { ok: false, text: stderr.trim() || error.message } : { ok: true, text: stdout });
    });
  });
}

// ---- running ------------------------------------------------------------

export type LaneStatus = "waiting" | "running" | "finished" | "failed" | "timeout" | "stopped";

export interface Lane {
  status: LaneStatus;
  seconds: number;
  exit: number | null;
  memoryMb: number | null;
  stdout: string;
  stderr: string;
}

interface Running {
  lane: Lane;
  done: Promise<void>;
  stop(): void;
}

const lane = (): Lane => ({ status: "waiting", seconds: 0, exit: null, memoryMb: null, stdout: "", stderr: "" });

/** /usr/bin/time -l adds its report to the end of stderr: take the peak memory out of it and drop it. */
function splitTimeReport(stderr: string): { stderr: string; memoryMb: number | null } {
  const lines = stderr.split("\n");
  const at = lines.findIndex((l) => /^\s+[\d.]+ real\s+[\d.]+ user\s+[\d.]+ sys\s*$/.test(l));
  if (at < 0) {
    return { stderr, memoryMb: null };
  }
  let memoryMb: number | null = null;
  for (const l of lines.slice(at)) {
    const m = /^\s*(\d+)\s+maximum resident set size/.exec(l);
    if (m) {
      memoryMb = Number(m[1]) / (1024 * 1024);
    }
  }
  return { stderr: lines.slice(0, at).join("\n"), memoryMb };
}

/** What a file is run on: a Party build of it, Python with Party compiling the project's modules, or Python alone. */
export type RunOn = "party" | "boost" | "python";

export const RUN_ON: { id: RunOn; label: string; detail: string }[] = [
  { id: "party", label: "A Party build", detail: "Build this file with Party and run the binary. Best for a program that is one file, or a few." },
  { id: "boost", label: "Python, with Party for its modules", detail: "Run on your Python. Party compiles what it can of the project's own modules as they are imported. For servers and anything built on a framework." },
  { id: "python", label: "Python alone", detail: "Run on your Python, without Party." },
];

/** How a file is run: its arguments and what it runs on. `root` is the project, for a boosted run. */
export interface RunConfig {
  args: string[];
  on: RunOn;
  root?: string;
}

/** Arguments as a shell would split them: spaces separate, quotes keep together, a backslash takes the next character as it is. */
export function parseArgs(text: string): { args: string[]; open: boolean } {
  const out: string[] = [];
  let word = "";
  let quote: string | null = null;
  let started = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (c === "\\" && quote === '"' && i + 1 < text.length) {
        i += 1;
        word += text[i];
      } else {
        word += c;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (c === "\\" && i + 1 < text.length) {
      i += 1;
      word += text[i];
      started = true;
    } else if (/\s/.test(c)) {
      if (started || word) {
        out.push(word);
      }
      word = "";
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (started || word) {
    out.push(word);
  }
  return { args: out, open: quote !== null };
}

/** What a file runs on when nothing was chosen: a Party build, unless Party could compile none of it. */
export function defaultOn(analysis: Analysis | undefined): RunOn {
  if (!analysis || analysis.mode === "assembly" || analysis.mode === "syntax") {
    return "party";
  }
  return (analysis.functions || []).some((f) => f.compiled) ? "party" : "boost";
}

function start(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, changed: () => void): Running {
  const state = lane();
  const measured = process.platform === "darwin" && fs.existsSync("/usr/bin/time");
  const began = process.hrtime.bigint();
  state.status = "running";
  // A group of its own, so that stopping reaches the program behind /usr/bin/time too.
  const child: ChildProcess = measured
    ? spawn("/usr/bin/time", ["-l", cmd, ...args], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    : spawn(cmd, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let ended: LaneStatus | null = null;
  const kill = (why: LaneStatus) => {
    if (state.status !== "running") {
      return;
    }
    ended = why;
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const timer = timeoutMs > 0 ? setTimeout(() => kill("timeout"), timeoutMs) : undefined;   // 0: until it ends or is stopped
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    if (state.stdout.length < LIMIT_OUTPUT) {
      state.stdout += chunk;
      changed();
    }
  });
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
    if (state.stderr.length < LIMIT_OUTPUT) {
      state.stderr += chunk;
    }
  });
  const done = new Promise<void>((resolve) => {
    const finish = (code: number | null) => {
      clearTimeout(timer);
      state.seconds = Number(process.hrtime.bigint() - began) / 1e9;
      state.exit = code;
      const report = splitTimeReport(state.stderr);
      state.stderr = report.stderr;
      state.memoryMb = report.memoryMb;
      state.status = ended ?? (code === 0 ? "finished" : "failed");
      changed();
      resolve();
    };
    child.on("error", (e) => {
      state.stderr += String(e);
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
  const live = () => {
    if (state.status === "running") {
      state.seconds = Number(process.hrtime.bigint() - began) / 1e9;
    }
  };
  return { lane: Object.defineProperty(state, "touch", { value: live, enumerable: false }) as Lane, done, stop: () => kill("stopped") };
}

export interface Session {
  kind: "run" | "race";
  file: string;
  /** What it ran on, and with which arguments. */
  on: RunOn;
  args: string[];
  phase: "building" | "running" | "done" | "failed" | "stopped";
  build?: Build;
  party: Lane;
  cpython: Lane;
  /** Race only, once both have ended: did they print the same and exit the same way? */
  same?: boolean;
  /** Race only: how many times faster the Party binary was. */
  speedup?: number;
  error?: string;
}

export interface Handle {
  session: Session;
  done: Promise<Session>;
  stop(): void;
}

function touch(l: Lane): void {
  (l as unknown as { touch?: () => void }).touch?.();
}

/**
 * Runs a file the way `config` says. A Party build: the file is built and the
 * binary runs. Boosted: Python runs it with `-m party.boost`, which compiles
 * the project's own modules as they are imported. Python alone: as it says.
 * A race is always a Party build against CPython, with the same arguments.
 * A run goes on until the program ends or is stopped; a race has a time
 * limit. `changed` is called whenever the session has news, and about twenty
 * times a second while something runs.
 */
export function launch(kind: "run" | "race", python: Python, file: string, timeoutSeconds: number, changed: (s: Session) => void, config?: RunConfig): Handle {
  const on: RunOn = kind === "race" ? "party" : config?.on ?? "party";
  const args = config?.args ?? [];
  const session: Session = { kind, file, on, args, phase: on === "party" ? "building" : "running", party: lane(), cpython: lane() };
  let runs: Running[] = [];
  let stopped = false;
  const notify = () => changed(session);
  const done = (async (): Promise<Session> => {
    notify();
    if (on !== "party") {
      const cwd = path.dirname(file);
      const command = on === "boost" ? ["-m", "party.boost", "--root", config?.root ?? cwd, file, ...args] : [file, ...args];
      const env = { ...environment(python), PYTHONUNBUFFERED: "1" };
      const only = start(python.path, command, cwd, env, 0, notify);
      session.party = only.lane;
      runs = [only];
      const ticking = setInterval(() => {
        touch(session.party);
        notify();
      }, 50);
      await only.done;
      clearInterval(ticking);
      session.phase = stopped ? "stopped" : "done";
      notify();
      return session;
    }
    const built = await build(python, file);
    session.build = built;
    if (stopped) {
      session.phase = "stopped";
      notify();
      return session;
    }
    if (!built.ok) {
      session.phase = "failed";
      session.error = built.notes || "Party could not build this file.";
      notify();
      return session;
    }
    const cwd = path.dirname(file);
    const env = environment(python);
    const timeoutMs = kind === "race" ? timeoutSeconds * 1000 : 0;
    session.phase = "running";
    const party = start(built.binary, args, cwd, env, timeoutMs, notify);
    session.party = party.lane;
    runs = [party];
    if (kind === "race") {
      const cpython = start(python.path, [file, ...args], cwd, env, timeoutMs, notify);
      session.cpython = cpython.lane;
      runs.push(cpython);
    }
    const ticker = setInterval(() => {
      touch(session.party);
      touch(session.cpython);
      notify();
    }, 50);
    await Promise.all(runs.map((r) => r.done));
    clearInterval(ticker);
    if (stopped) {
      session.phase = "stopped";
    } else {
      session.phase = "done";
      if (kind === "race" && session.party.status !== "timeout" && session.cpython.status !== "timeout") {
        session.same = session.party.stdout === session.cpython.stdout && session.party.exit === session.cpython.exit;
        if (session.party.seconds > 0) {
          session.speedup = session.cpython.seconds / session.party.seconds;
        }
      }
    }
    notify();
    return session;
  })();
  return {
    session,
    done,
    stop: () => {
      stopped = true;
      runs.forEach((r) => r.stop());
    },
  };
}

/** A speedup the way people say it: 17×, 2.4×, 1.05×. */
export function times(speedup: number): string {
  if (speedup >= 10) {
    return `${Math.round(speedup)}×`;
  }
  if (speedup >= 1.1) {
    return `${speedup.toFixed(1)}×`;
  }
  return `${speedup.toFixed(2)}×`;
}

export function secondsText(seconds: number): string {
  if (seconds < 0.01) {
    return `${(seconds * 1000).toFixed(1)} ms`;
  }
  if (seconds < 1) {
    return `${seconds.toFixed(3)} s`;
  }
  return `${seconds.toFixed(2)} s`;
}
