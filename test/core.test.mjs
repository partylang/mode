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

test("the timeout ends a run", async () => {
  const s = await core.launch("run", python, fixture("forever.py"), 1, () => {}).done;
  assert.equal(s.party.status, "timeout");
});

test("speedups and times read the way people say them", () => {
  assert.equal(core.times(17.3), "17×");
  assert.equal(core.times(2.44), "2.4×");
  assert.equal(core.times(1.04), "1.04×");
  assert.equal(core.secondsText(0.0441), "0.044 s");
  assert.equal(core.secondsText(0.004), "4.0 ms");
  assert.equal(core.secondsText(12.345), "12.35 s");
});
