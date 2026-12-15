// The tool panel on the right: Run, Race and the share card.
import { useEffect, useRef } from "react";
import { megabytes, seconds, tail, times } from "./format.js";
import { call } from "./api.js";

const busy = (s) => s && (s.phase === "building" || s.phase === "running");
const how = (build) => (build.hybrid ? (build.compiled.length ? `with ${build.compiled.join(", ")} compiled` : "nothing compiled") : "the whole program");

function Output({ lane, title }) {
  return (
    <>
      {lane.stdout && (<><div className="label">{title || "Output"}</div><pre>{tail(lane.stdout, 6000)}</pre></>)}
      {lane.stderr && (<><div className="label">Errors</div><pre className="err">{tail(lane.stderr, 4000)}</pre></>)}
    </>
  );
}

function Tile({ big, small, bad, mono }) {
  return <div className={"tile" + (bad ? " bad" : "")}><b className={mono ? "mono" : ""}>{big}</b><span>{small}</span></div>;
}

export function RunTool({ session, can, onRun, onStop }) {
  const s = session?.kind === "run" ? session : null;
  const words = { running: "running", finished: "finished", timeout: "stopped: it ran too long", stopped: "stopped", waiting: "" };
  return (
    <div className="tool">
      <div className="row">
        {busy(s) ? <button className="secondary" onClick={onStop}>Stop</button> : <button className="primary" disabled={!can} onClick={onRun}>Run with Party</button>}
      </div>
      {!s && <p className="muted">Builds the file with Party and runs the binary.</p>}
      {s?.phase === "building" && <p>Building…</p>}
      {s?.phase === "failed" && (<><div className="label">Party could not build this file</div><pre className="err">{s.error}</pre></>)}
      {s?.build?.ok && (
        <>
          <div className="tiles">
            <Tile mono big={seconds(s.party.seconds)} small={s.party.status === "failed" ? `ended with exit code ${s.party.exit}` : words[s.party.status]} />
            <Tile mono big={seconds(s.build.seconds)} small="to build" />
            <Tile big={s.build.hybrid ? "CPython" : "assembly"} small={how(s.build)} />
            <Tile mono big={megabytes(s.party.memoryMb)} small="peak memory" />
          </div>
          <Output lane={s.party} />
        </>
      )}
    </div>
  );
}

function Lane({ name, lane, kind, scale }) {
  const words = { waiting: "waiting", running: "still running", finished: "finished", failed: "failed", timeout: "ran too long", stopped: "stopped" }[lane.status];
  const width = lane.status === "waiting" ? 0 : Math.max(1, Math.min(100, (lane.seconds / scale) * 100));
  return (
    <div className="lane">
      <div className="top"><b>{name}</b><span><span className="muted">{words} </span><span className="mono">{seconds(lane.seconds)}</span></span></div>
      <div className="track"><div className={"bar " + kind} style={{ width: width + "%" }} /></div>
    </div>
  );
}

export function Confetti({ run }) {
  const canvas = useRef(null);
  useEffect(() => {
    if (!run || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    const c = canvas.current, g = c.getContext("2d");
    const w = (c.width = c.clientWidth), h = (c.height = c.clientHeight);
    const colours = ["#ff40bf", "#ffcb4b", "#80dafe", "#9f00e8", "#ff9214"];
    const bits = Array.from({ length: 80 }, () => ({ x: w * 0.4, y: h * 0.3, vx: (Math.random() - 0.5) * 10, vy: -Math.random() * 10 - 2, r: 3 + Math.random() * 4, c: colours[Math.floor(Math.random() * colours.length)], a: Math.random() * 6 }));
    const began = performance.now();
    let frame = requestAnimationFrame(function draw(now) {
      const t = now - began;
      g.clearRect(0, 0, w, h);
      if (t > 1800) return;
      g.globalAlpha = Math.max(0, 1 - t / 1800);
      for (const b of bits) {
        b.x += b.vx; b.y += b.vy; b.vy += 0.34; b.a += 0.2;
        g.fillStyle = b.c; g.save(); g.translate(b.x, b.y); g.rotate(b.a); g.fillRect(-b.r, -b.r / 2, b.r * 2, b.r); g.restore();
      }
      frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [run]);
  return <canvas ref={canvas} className="confetti" aria-hidden="true" />;
}

export function RaceTool({ session, analysis, can, onRace, onStop, onJump, onShare }) {
  const s = session?.kind === "race" ? session : null;
  const unsafe = analysis?.race && !analysis.race.safe ? analysis.race.unsafe : [];
  const differs = analysis?.race?.differs || [];
  const p = s?.party, c = s?.cpython;
  const ended = s && (s.phase === "done" || s.phase === "stopped");
  const won = s?.phase === "done" && s.same && s.speedup > 1;
  let headline = null;
  if (s?.build?.ok) {
    if (s.phase === "running" && p.status === "finished" && c.status === "running" && p.seconds > 0) headline = [times(c.seconds / p.seconds), "ahead so far, and counting"];
    else if (s.phase === "running") headline = ["…", "both are running"];
    else if (s.speedup !== null && s.speedup !== undefined) headline = [times(s.speedup), s.same === false ? "faster, but it did not behave the same" : s.speedup >= 1 ? "faster than CPython" : "of CPython's speed: Party was slower here"];
    else headline = ["–", s.phase === "stopped" ? "the race was stopped" : "one of them ran too long"];
  }
  const scale = s?.build?.ok ? Math.max(p.seconds, c.seconds, 0.001) * (ended ? 1 : 1.15) : 1;
  return (
    <div className="tool">
      <Confetti run={won ? s.id : 0} />
      {busy(s) ? (
        <div className="row"><button className="secondary" onClick={onStop}>Stop the race</button></div>
      ) : unsafe.length ? (
        <div className="notice">
          <div><b>A race runs the program twice.</b> This one does things that should not happen twice:</div>
          <ul>{unsafe.map((u, i) => <li key={i}><button className="link" onClick={() => onJump(u.line)}>Line {u.line}: {u.what}</button></li>)}</ul>
          <div className="row"><button className="secondary" disabled={!can} onClick={() => onRace(true)}>Race anyway</button></div>
        </div>
      ) : (
        <div className="row"><button className="primary" disabled={!can} onClick={() => onRace(false)}>{s ? "Race again" : "Start the race"}</button></div>
      )}
      {!busy(s) && differs.length > 0 && <p className="muted">The two outputs may differ for reasons that are not Party's: {differs.map((d) => d.what).join("; ")}.</p>}
      {!s && <p className="muted">CPython and the Party binary start together on the same file. You see both run, how far ahead Party is, and whether they printed the same.</p>}
      {s?.phase === "building" && <p>Building with Party…</p>}
      {s?.phase === "failed" && (<><div className="label">Party could not build this file</div><pre className="err">{s.error}</pre></>)}
      {headline && (
        <>
          <div className="headline">{headline[0]}<small>{headline[1]}</small></div>
          <div className="lanes"><Lane name="Party" lane={p} kind="party" scale={scale} /><Lane name="CPython" lane={c} kind="cpython" scale={scale} /></div>
          {s.phase === "running" && <p className="muted">{p.status === "finished" ? "Party has finished. Waiting for CPython, to compare what they printed." : "Running…"}</p>}
          {s.phase === "done" && s.same !== null && s.same !== undefined && (
            <>
              <div className="tiles">
                <Tile bad={!s.same} big={s.same ? "Same output" : "Different output"} small={s.same ? "and the same exit code" : "see both below"} />
                <Tile mono big={megabytes(p.memoryMb)} small={"memory; CPython " + megabytes(c.memoryMb)} />
                <Tile big={s.build.hybrid ? "CPython" : "assembly"} small={how(s.build)} />
                <Tile mono big={seconds(s.build.seconds)} small="to build" />
              </div>
              {s.same ? (
                <>
                  {s.speedup >= 1 && <div className="row"><button className="primary" onClick={onShare}>Save a share card</button></div>}
                  <Output lane={p} />
                </>
              ) : (
                <>
                  <div className="notice">Party and CPython did not behave the same on this program. Unless the program reads the clock or uses random numbers, that is a bug in Party worth reporting.</div>
                  <div className="label">Party (exit code {String(p.exit)})</div><pre>{tail(p.stdout + p.stderr, 4000) || "(nothing)"}</pre>
                  <div className="label">CPython (exit code {String(c.exit)})</div><pre>{tail(c.stdout + c.stderr, 4000) || "(nothing)"}</pre>
                </>
              )}
            </>
          )}
          {s.phase !== "done" && s.phase !== "running" && <Output lane={p} title="Party's output" />}
        </>
      )}
    </div>
  );
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

/** Draws the 1200 by 630 card of a finished race and returns it as a PNG data URL. */
export async function drawCard(session, name) {
  const popper = new Image();
  popper.src = "/popper.svg";
  await popper.decode();
  const W = 1200, H = 630, c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const sans = '"Inter Variable", -apple-system, Helvetica, Arial, sans-serif', mono = "ui-monospace, Menlo, Consolas, monospace";
  g.fillStyle = "#150a1f"; g.fillRect(0, 0, W, H);
  g.drawImage(popper, 64, 44, 64, 64);
  g.fillStyle = "#ffffff"; g.font = `800 32px ${sans}`; g.textBaseline = "middle"; g.fillText("Party", 142, 78);
  g.font = `500 22px ${mono}`; g.fillStyle = "#c9bfd1";
  const nameW = g.measureText(name).width;
  g.strokeStyle = "#43305a"; g.lineWidth = 1.5; roundRect(g, W - 64 - nameW - 36, 54, nameW + 36, 48, 10); g.stroke();
  g.fillText(name, W - 64 - nameW - 18, 79);
  g.textBaseline = "alphabetic";
  g.font = `900 132px ${sans}`; g.fillStyle = "#ffffff";
  const number = times(session.speedup) + " ";
  g.fillText(number, 60, 268);
  g.fillStyle = "#ff40bf"; g.fillText("faster", 60 + g.measureText(number).width, 268);
  g.font = `600 30px ${sans}`; g.fillStyle = "#c9bfd1";
  g.fillText("than CPython, on my own code. Same output.", 64, 322);
  const scale = Math.max(session.party.seconds, session.cpython.seconds, 0.000001);
  [["Party", session.party.seconds, "#ff40bf", "#ffcb4b"], ["CPython", session.cpython.seconds, "#008ee6", "#c9bfd1"]].forEach(([who, t, colour, ink], i) => {
    const y = 392 + i * 52;
    g.font = `700 24px ${sans}`; g.fillStyle = "#ffffff"; g.fillText(who, 64, y + 20);
    g.fillStyle = "#281836"; roundRect(g, 200, y, 760, 26, 5); g.fill();
    g.fillStyle = colour; roundRect(g, 200, y, Math.max(8, 760 * (t / scale)), 26, 5); g.fill();
    g.font = `500 24px ${mono}`; g.fillStyle = ink; g.textAlign = "right"; g.fillText(seconds(t), W - 64, y + 21); g.textAlign = "left";
  });
  g.font = `400 20px ${sans}`; g.fillStyle = "#c9bfd1"; g.fillText("Raced in Party Mode", 64, H - 44);
  g.font = `500 20px ${mono}`; g.fillStyle = "#ffcb4b"; g.textAlign = "right"; g.fillText("github.com/partylang/party", W - 64, H - 44);
  return c.toDataURL("image/png");
}

export async function saveCard(session, name) {
  return call("save_card", { name: name.replace(/\.[^.]*$/, ""), png: await drawCard(session, name) });
}
