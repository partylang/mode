// The engine behind Run and Race, on plain Node: real builds, real processes.
// Needs a Python with Party: PARTY_MODE_PYTHON and PARTY_MODE_PARTY_PATH choose them
// (default: python3, and the Party checkout next to this repository).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const core = createRequire(import.meta.url)(path.join(here, "..", "dist", "core.js"));
const python = {
  path: process.env.PARTY_MODE_PYTHON || "python3",
  partyPath: process.env.PARTY_MODE_PARTY_PATH || path.join(here, "..", "..", "party"),
};
const probe = path.join(here, "..", "python", "mode_probe.py");
const fixture = (name) => path.join(here, "fixtures", name);

test("the environment probe finds Python and Party", async () => {
  const env = await core.probeEnv(python, probe);
  assert.ok(env.recentEnough, `Python ${env.python} is too old`);
  assert.ok(env.party, "Party was not found");
});

test("analyze: a program Party compiles whole", async () => {
  const a = await core.analyze(python, probe, fixture("fib.py"));
  assert.equal(a.mode, "assembly");
  assert.deepEqual(a.functions.map((f) => [f.name, f.compiled]), [["fib", true]]);
  assert.equal(a.race.safe, true);
});

test("analyze: a hybrid program says which functions were compiled and why not the others", async () => {
  const a = await core.analyze(python, probe, fixture("mixed.py"));
  assert.equal(a.mode, "hybrid");
  assert.match(a.reason.message, /collections/);
  const by = Object.fromEntries(a.functions.map((f) => [f.name, f]));
  assert.equal(by.fib.compiled, true);
  assert.equal(by.count_primes.compiled, true);
  assert.equal(by.tally.compiled, false);
  assert.match(by.tally.why, /collections/);
  assert.deepEqual(a.imports.map((i) => [i.name, i.tier]), [["collections", "cpython"], ["math", "party"], ["helpers", "local"]]);
});

test("analyze: a program that is not safe to run twice", async () => {
  const a = await core.analyze(python, probe, fixture("writer.py"));
  assert.equal(a.race.safe, false);
  assert.ok(a.race.unsafe.some((u) => /input/.test(u.what)));
  assert.ok(a.race.unsafe.some((u) => /writes a file/.test(u.what)));
  assert.ok(a.race.differs.some((u) => /random/.test(u.what)));
});

test("run: builds and runs the binary", async () => {
  const seen = [];
  const s = await core.launch("run", python, fixture("fib.py"), 60, (x) => seen.push(x.phase)).done;
  assert.equal(s.phase, "done");
  assert.equal(s.build.hybrid, false);
  assert.equal(s.party.stdout, "832040\n");
  assert.equal(s.party.exit, 0);
  assert.equal(s.cpython.status, "waiting");
  assert.ok(seen.includes("building") && seen.includes("running"));
});

test("race: both finish, print the same, and Party is faster", async () => {
  const s = await core.launch("race", python, fixture("fib.py"), 60, () => {}).done;
  assert.equal(s.phase, "done");
  assert.equal(s.same, true);
  assert.equal(s.cpython.stdout, "832040\n");
  assert.ok(s.speedup > 2, `speedup was ${s.speedup}`);
  assert.ok(s.party.memoryMb > 0 && s.cpython.memoryMb > s.party.memoryMb, "peak memory was not measured");
  assert.equal(s.party.stderr, "");
  console.log(`      fib.py: ${core.times(s.speedup)} (${core.secondsText(s.party.seconds)} against ${core.secondsText(s.cpython.seconds)}), ` +
    `${s.party.memoryMb.toFixed(1)} MB against ${s.cpython.memoryMb.toFixed(1)} MB`);
});

test("race: a hybrid program still prints what CPython prints", async () => {
  const s = await core.launch("race", python, fixture("mixed.py"), 60, () => {}).done;
  assert.equal(s.phase, "done");
  assert.equal(s.build.hybrid, true);
  assert.deepEqual(s.build.compiled.sort(), ["count_primes", "fib"]);
  assert.equal(s.same, true, `party: ${s.party.stdout} ${s.party.stderr}\ncpython: ${s.cpython.stdout}`);
  console.log(`      mixed.py (hybrid): ${core.times(s.speedup)}`);
});

test("a file that does not parse fails at the build, with Party's message", async () => {
  const s = await core.launch("run", python, fixture("broken.py"), 60, () => {}).done;
  assert.equal(s.phase, "failed");
  assert.match(s.error, /SyntaxError/);
});

test("stop ends a race that would not end", async () => {
  const h = core.launch("race", python, fixture("forever.py"), 60, () => {});
  setTimeout(() => h.stop(), 1500);
  const s = await h.done;
  assert.equal(s.phase, "stopped");
  assert.equal(s.party.status, "stopped");
  assert.equal(s.cpython.status, "stopped");
});

test("the time limit ends a race (a run has none: a server is meant to stay up)", async () => {
  const s = await core.launch("race", python, fixture("forever.py"), 1, () => {}).done;
  assert.equal(s.party.status, "timeout");
  assert.equal(s.cpython.status, "timeout");
});

test("speedups and times read the way people say them", () => {
  assert.equal(core.times(17.3), "17×");
  assert.equal(core.times(2.44), "2.4×");
  assert.equal(core.times(1.04), "1.04×");
  assert.equal(core.secondsText(0.0441), "0.044 s");
  assert.equal(core.secondsText(0.004), "4.0 ms");
  assert.equal(core.secondsText(12.345), "12.35 s");
});

// ---- run configurations ----------------------------------------------------

test("parseArgs splits as a shell would", () => {
  assert.deepEqual(core.parseArgs("runserver 8000").args, ["runserver", "8000"]);
  assert.deepEqual(core.parseArgs(`  a "b c" 'd e'  f\\ g "" `).args, ["a", "b c", "d e", "f g", ""]);
  assert.deepEqual(core.parseArgs(`"say \\"hi\\""`).args, [`say "hi"`]);
  assert.equal(core.parseArgs(`"open`).open, true);
  assert.equal(core.parseArgs("").args.length, 0);
});

test("what a file runs on when nothing was chosen", async () => {
  assert.equal(core.defaultOn(undefined), "party");
  assert.equal(core.defaultOn(await core.analyze(python, probe, fixture("fib.py"))), "party");
  // serve.py compiles nothing itself: its work is in the project's modules, so it is boosted.
  assert.equal(core.defaultOn(await core.analyze(python, probe, fixture("project/serve.py"))), "boost");
});

test("a boosted run: arguments arrive, a module of the project is compiled, Party says so", async () => {
  const file = fixture("project/serve.py");
  const s = await core.launch("run", python, file, 60, () => {}, { on: "boost", args: ["alpha", "two words"], root: path.dirname(file) }).done;
  assert.equal(s.phase, "done");
  assert.equal(s.on, "boost");
  assert.equal(s.build, undefined);
  assert.equal(s.party.exit, 0, s.party.stderr);
  assert.match(s.party.stdout, /args: \['alpha', 'two words'\]/);
  assert.match(s.party.stdout, /guarded: True/);
  assert.match(s.party.stderr, /^\[party\] .*pricing\.py: compiled /m);
  assert.match(s.party.stderr, /to stderr/);
});

test("Python alone: the same program, nothing compiled", async () => {
  const file = fixture("project/serve.py");
  const s = await core.launch("run", python, file, 60, () => {}, { on: "python", args: ["x"] }).done;
  assert.equal(s.party.exit, 0, s.party.stderr);
  assert.match(s.party.stdout, /args: \['x'\]/);
  assert.match(s.party.stdout, /guarded: False/);
  assert.doesNotMatch(s.party.stderr, /\[party\]/);
});

test("a run has no time limit and is stopped by hand; its output shows while it runs", async () => {
  const file = fixture("project/serve.py");
  let seen = "";
  const handle = core.launch("run", python, file, 1, (s) => { seen = s.party.stdout; }, { on: "boost", args: ["forever"], root: path.dirname(file) });
  const began = Date.now();
  while (!/listening at/.test(seen) && Date.now() - began < 30_000) await new Promise((r) => setTimeout(r, 50));
  assert.match(seen, /listening at http:\/\/127\.0\.0\.1:8123\//);
  await new Promise((r) => setTimeout(r, 1500));               // past the one second a race would allow
  assert.equal(handle.session.party.status, "running");
  handle.stop();
  const s = await handle.done;
  assert.equal(s.phase, "stopped");
});

test("a Party build takes the arguments too, and a race gives them to both", async () => {
  const s = await core.launch("run", python, fixture("args.py"), 60, () => {}, { on: "party", args: ["3", "4"] }).done;
  assert.equal(s.party.stdout.trim(), "7", s.error || s.party.stderr);
  const r = await core.launch("race", python, fixture("args.py"), 60, () => {}, { on: "python", args: ["5", "6"] }).done;
  assert.equal(r.on, "party");
  assert.equal(r.same, true);
  assert.equal(r.cpython.stdout.trim(), "11");
});
