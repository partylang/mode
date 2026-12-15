// The Run and Race panel, inside the editor's side bar. It draws what the
// extension sends (one "state" message with everything) and sends back what
// the user asked for. No framework: one render function.
(function () {
  const vscode = acquireVsCodeApi();
  const root = document.getElementById("app");
  const popper = document.getElementById("popper");
  let state = { tool: "run", file: null, env: null, analysis: null, session: null };
  let celebrated = null;

  const el = (tag, attrs, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (key === "class") node.className = value;
      else if (key === "onclick") node.addEventListener("click", value);
      else if (value !== false && value !== null && value !== undefined) node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
      if (child !== null && child !== undefined && child !== false) node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  };
  const send = (type, more) => vscode.postMessage({ type, ...(more || {}) });

  function times(speedup) {
    if (speedup >= 10) return Math.round(speedup) + "×";
    if (speedup >= 1.1) return speedup.toFixed(1) + "×";
    return speedup.toFixed(2) + "×";
  }
  function seconds(s) {
    if (s < 0.01) return (s * 1000).toFixed(1) + " ms";
    if (s < 1) return s.toFixed(3) + " s";
    return s.toFixed(2) + " s";
  }
  const megabytes = (mb) => (mb === null || mb === undefined ? "–" : mb.toFixed(1) + " MB");
  const tail = (text, limit) => (text.length > limit ? "…" + text.slice(-limit) : text);

  // ---- pieces -----------------------------------------------------------

  function head() {
    return el("div", { class: "head" },
      el("img", { src: popper.src, alt: "" }),
      el("span", { class: "name" }, "Mode"),
      el("span", { class: "file mono" }, state.file || "no Python file open"));
  }

  function environment() {
    const env = state.env;
    if (!env) return el("div", { class: "env" }, "Looking for Python and Party…");
    if (env.problem) {
      return el("div", { class: "problem" },
        el("div", {}, env.problem),
        el("div", { class: "row" },
          el("button", { class: "primary", onclick: () => send("setup") }, "Set up this folder"),
          el("button", { class: "secondary", onclick: () => send("selectPython") }, "Select Python")));
    }
    return el("div", { class: "env" }, env.text);
  }

  function tabs() {
    const tab = (id, label) => el("button", { role: "tab", "aria-selected": String(state.tool === id), onclick: () => send("tool", { tool: id }) }, label);
    return el("div", { class: "tabs", role: "tablist" }, tab("run", "Run"), tab("race", "Race"));
  }

  function summary() {
    const a = state.analysis;
    if (!state.file) return null;
    if (!a) return el("div", { class: "summary muted" }, "Asking Party about this file…");
    if (a.mode === "assembly") {
      return el("div", { class: "summary" },
        el("div", {}, el("span", { class: "pill" }, "assembly"), " The whole program compiles."),
        a.total ? el("div", { class: "muted" }, a.total === 1 ? "Its function is native code." : `All ${a.total} functions are native code.`) : null);
    }
    if (a.mode === "hybrid") {
      return el("div", { class: "summary" },
        el("div", {}, el("span", { class: "pill grey" }, "CPython"), ` The program runs on CPython, with ${a.compiled} of ${a.total} functions compiled.`),
        el("button", { class: "link", onclick: () => send("reveal", { line: a.reasonLine, file: a.reasonFile }) },
          a.reasonFile ? a.reasonMessage : `Line ${a.reasonLine}: ${a.reasonMessage}`));
    }
    if (a.mode === "syntax") {
      return el("div", { class: "summary" }, el("button", { class: "link", onclick: () => send("reveal", { line: a.reasonLine }) }, `Line ${a.reasonLine}: ${a.reasonMessage}`));
    }
    return a.reasonMessage ? el("div", { class: "summary muted" }, a.reasonMessage) : null;
  }

  function output(lane, title) {
    const parts = [];
    if (lane.stdout) parts.push(el("div", { class: "label" }, title || "Output"), el("pre", {}, tail(lane.stdout, 6000)));
    if (lane.stderr) parts.push(el("div", { class: "label" }, "Errors"), el("pre", { class: "err" }, tail(lane.stderr, 4000)));
    return parts;
  }

  function failed(s) {
    return [el("div", { class: "label" }, "Party could not build this file"), el("pre", { class: "err" }, s.error || "")];
  }

  const busy = (s) => s && (s.phase === "building" || s.phase === "running");

  // ---- the Run tool -----------------------------------------------------

  function runTool() {
    const s = state.session && state.session.kind === "run" ? state.session : null;
    const out = [];
    const can = state.file && !(state.env && state.env.problem);
    const c = state.config;
    out.push(el("div", { class: "row" },
      busy(s) ? el("button", { class: "secondary", onclick: () => send("stop") }, "Stop")
        : el("button", { class: "primary", disabled: !can, onclick: () => send("run") }, "Run"),
      el("button", { class: "secondary", disabled: !can, onclick: () => send("configure") }, "Arguments and more…")));
    if (c) {
      out.push(el("p", { class: "muted" }, "On " + onWords[c.on] + (c.args.length ? ", with " : ", with no arguments."),
        c.args.length ? el("span", { class: "mono" }, c.args.join(" ")) : null, c.args.length ? "." : null));
    }
    if (!s) return out;
    if (s.phase === "building") out.push(el("p", {}, "Building…"));
    if (s.phase === "failed") out.push(...failed(s));
    const lane = s.party, on = s.on || "party";
    const status = { running: "running", finished: "finished", failed: `ended with exit code ${lane.exit}`, timeout: "stopped: it ran too long", stopped: "stopped", waiting: "" }[lane.status];
    if (on !== "party" && s.phase !== "building") {
      // On Python: no build. A boosted run says on stderr what Party compiled, one line for each.
      const said = on === "boost" ? [...new Set(lane.stderr.split("\n").filter((l) => l.startsWith("[party] ")).map((l) => l.slice(8)))] : [];
      out.push(el("div", { class: "tiles" },
        el("div", { class: "tile" }, el("b", { class: "mono" }, seconds(lane.seconds)), el("span", { class: "muted" }, status)),
        el("div", { class: "tile" }, el("b", {}, on === "boost" ? "Boosted" : "Python"), el("span", { class: "muted" }, on === "boost" ? "Party compiles modules as they load" : "without Party")),
        lane.memoryMb === null ? null : el("div", { class: "tile" }, el("b", { class: "mono" }, megabytes(lane.memoryMb)), el("span", { class: "muted" }, "peak memory"))));
      if (on === "boost") {
        out.push(el("div", { class: "label" }, "Compiled by Party"));
        out.push(said.length
          ? el("ul", { class: "reports" }, ...said.map((line) => el("li", {}, el("span", { class: line.includes(": compiled ") ? "pill" : "pill grey" }, line.includes(": compiled ") ? "assembly" : "Python"), el("span", { class: "mono" }, line))))
          : el("p", { class: "muted" }, busy(s) ? "Nothing yet. A module is compiled when the program imports it." : "Nothing: Party found nothing in the project's modules that it could compile."));
      }
      out.push(...output(on === "boost" ? { ...lane, stderr: lane.stderr.split("\n").filter((l) => !l.startsWith("[party] ")).join("\n") } : lane));
    } else if (s.build && s.build.ok) {
      out.push(el("div", { class: "tiles" },
        el("div", { class: "tile" }, el("b", { class: "mono" }, seconds(lane.seconds)), el("span", { class: "muted" }, status)),
        el("div", { class: "tile" }, el("b", { class: "mono" }, seconds(s.build.seconds)), el("span", { class: "muted" }, "to build")),
        el("div", { class: "tile" }, el("b", {}, s.build.hybrid ? "CPython" : "assembly"), el("span", { class: "muted" }, s.build.hybrid ? (s.build.compiled.length ? `with ${s.build.compiled.join(", ")} compiled` : "nothing compiled") : "the whole program")),
        el("div", { class: "tile" }, el("b", { class: "mono" }, megabytes(lane.memoryMb)), el("span", { class: "muted" }, "peak memory"))));
      out.push(...output(lane));
    }
    return out;
  }

  const onWords = { party: "a Party build", boost: "Python, with Party for its modules", python: "Python alone" };

  // ---- the Race tool ----------------------------------------------------

  function laneRow(name, lane, kind, scale) {
    const words = { waiting: "waiting", running: "still running", finished: "finished", failed: "failed", timeout: "ran too long", stopped: "stopped" }[lane.status];
    const width = lane.status === "waiting" ? 0 : Math.max(1, Math.min(100, (lane.seconds / scale) * 100));
    return el("div", { class: "lane" },
      el("div", { class: "top" }, el("span", { class: "who" }, name), el("span", {}, el("span", { class: "muted" }, words + " "), el("span", { class: "mono" }, seconds(lane.seconds)))),
      el("div", { class: "track" }, el("div", { class: "bar " + kind, style: `width: ${width}%` })));
  }

  function raceTool() {
    const s = state.session && state.session.kind === "race" ? state.session : null;
    const a = state.analysis;
    const out = [];
    const can = state.file && !(state.env && state.env.problem);
    if (!busy(s)) {
      const unsafe = a && a.race && !a.race.safe ? a.race.unsafe : [];
      if (unsafe.length) {
        out.push(el("div", { class: "notice" },
          el("div", {}, el("b", {}, "A race runs the program twice."), " This one does things that should not happen twice:"),
          el("ul", {}, unsafe.map((u) => el("li", {}, el("button", { class: "link", onclick: () => send("reveal", { line: u.line }) }, `Line ${u.line}: ${u.what}`)))),
          el("div", { class: "row" }, el("button", { class: "secondary", disabled: !can, onclick: () => send("race", { force: true }) }, "Race anyway"))));
      } else {
        out.push(el("div", { class: "row" }, el("button", { class: "primary", disabled: !can, onclick: () => send("race") }, s ? "Race again" : "Start the race")));
      }
      const differs = a && a.race ? a.race.differs : [];
      if (differs.length) {
        out.push(el("p", { class: "muted" }, "The two outputs may differ for reasons that are not Party's: " + differs.map((d) => d.what).join("; ") + "."));
      }
    } else {
      out.push(el("div", { class: "row" }, el("button", { class: "secondary", onclick: () => send("stop") }, "Stop the race")));
    }
    if (!s) {
      out.push(el("p", { class: "muted" }, "CPython and the Party binary start together on the same file. You see both run, how far ahead Party is, and whether they printed the same."));
      return out;
    }
    if (s.phase === "building") out.push(el("p", {}, "Building with Party…"));
    if (s.phase === "failed") out.push(...failed(s));
    if (!(s.build && s.build.ok)) return out;

    const p = s.party, c = s.cpython;
    const ended = s.phase === "done" || s.phase === "stopped";
    if (s.phase === "running" && p.status === "finished" && c.status === "running" && p.seconds > 0) {
      out.push(el("div", { class: "headline" }, times(c.seconds / p.seconds), el("small", {}, "ahead so far, and counting")));
    } else if (s.phase === "running") {
      out.push(el("div", { class: "headline" }, "…", el("small", {}, "both are running")));
    } else if (s.speedup !== undefined && s.speedup !== null) {
      out.push(el("div", { class: "headline" }, times(s.speedup), el("small", {}, s.same === false ? "faster, but it did not behave the same" : s.speedup >= 1 ? "faster than CPython" : "of CPython's speed: Party was slower here")));
    } else if (s.phase === "stopped") {
      out.push(el("div", { class: "headline" }, "–", el("small", {}, "the race was stopped")));
    } else {
      out.push(el("div", { class: "headline" }, "–", el("small", {}, "one of them ran too long")));
    }
    const scale = Math.max(p.seconds, c.seconds, 0.001) * (ended ? 1 : 1.15);
    out.push(el("div", { class: "lanes" }, laneRow("Party", p, "party", scale), laneRow("CPython", c, "cpython", scale)));

    if (s.phase === "done" && s.same !== undefined && s.same !== null) {
      out.push(el("div", { class: "tiles" },
        el("div", { class: "tile" + (s.same ? "" : " bad") }, el("b", {}, s.same ? "Same output" : "Different output"), el("span", { class: "muted" }, s.same ? "and the same exit code" : "see both below")),
        el("div", { class: "tile" }, el("b", { class: "mono" }, megabytes(p.memoryMb)), el("span", { class: "muted" }, "memory; CPython " + megabytes(c.memoryMb))),
        el("div", { class: "tile" }, el("b", {}, s.build.hybrid ? "CPython" : "assembly"), el("span", { class: "muted" }, s.build.hybrid ? (s.build.compiled.length ? `with ${s.build.compiled.join(", ")} compiled` : "nothing compiled") : "the whole program")),
        el("div", { class: "tile" }, el("b", { class: "mono" }, seconds(s.build.seconds)), el("span", { class: "muted" }, "to build"))));
      if (s.same) {
        if (s.speedup >= 1) out.push(el("div", { class: "row" }, el("button", { class: "primary", onclick: shareCard }, "Save a share card")));
        out.push(...output(p));
      } else {
        out.push(el("div", { class: "notice" }, "Party and CPython did not behave the same on this program. Unless the program reads the clock or uses random numbers, that is a bug in Party worth reporting."));
        out.push(el("div", { class: "label" }, `Party (exit code ${p.exit})`), el("pre", {}, tail(p.stdout + p.stderr, 4000) || "(nothing)"));
        out.push(el("div", { class: "label" }, `CPython (exit code ${c.exit})`), el("pre", {}, tail(c.stdout + c.stderr, 4000) || "(nothing)"));
      }
    } else if (s.phase === "running") {
      out.push(el("p", { class: "muted" }, p.status === "finished" ? "Party has finished. Waiting for CPython, to compare what they printed." : "Running…"));
    } else {
      out.push(...output(p, "Party's output"));
    }
    return out;
  }

  // ---- the share card ---------------------------------------------------

  function shareCard() {
    const s = state.session;
    if (!s || s.speedup === undefined) return;
    const W = 1200, H = 630, c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d");
    const sans = '-apple-system, "Segoe UI", Inter, Helvetica, Arial, sans-serif', mono = 'ui-monospace, Menlo, Consolas, monospace';
    g.fillStyle = "#150a1f"; g.fillRect(0, 0, W, H);
    g.drawImage(popper, 64, 44, 64, 64);
    g.fillStyle = "#ffffff"; g.font = `800 32px ${sans}`; g.textBaseline = "middle"; g.fillText("Party", 142, 78);
    g.font = `500 22px ${mono}`; g.fillStyle = "#c9bfd1";
    const name = state.file || "program.py", nameW = g.measureText(name).width;
    g.strokeStyle = "#43305a"; g.lineWidth = 1.5; roundRect(g, W - 64 - nameW - 36, 54, nameW + 36, 48, 10); g.stroke();
    g.fillText(name, W - 64 - nameW - 18, 79);
    g.textBaseline = "alphabetic";
    g.font = `900 132px ${sans}`; g.fillStyle = "#ffffff";
    const number = times(s.speedup) + " ";
    g.fillText(number, 60, 268);
    g.fillStyle = "#ff40bf"; g.fillText("faster", 60 + g.measureText(number).width, 268);
    g.font = `600 30px ${sans}`; g.fillStyle = "#c9bfd1";
    g.fillText("than CPython, on my own code. Same output.", 64, 322);
    const lanes = [["Party", s.party.seconds, "#ff40bf", "#ffcb4b"], ["CPython", s.cpython.seconds, "#008ee6", "#c9bfd1"]];
    const scale = Math.max(s.party.seconds, s.cpython.seconds, 0.000001);
    lanes.forEach(([who, t, colour, ink], i) => {
      const y = 392 + i * 52;
      g.font = `700 24px ${sans}`; g.fillStyle = "#ffffff"; g.fillText(who, 64, y + 20);
      g.fillStyle = "#281836"; roundRect(g, 200, y, 760, 26, 5); g.fill();
      g.fillStyle = colour; roundRect(g, 200, y, Math.max(8, 760 * (t / scale)), 26, 5); g.fill();
      g.font = `500 24px ${mono}`; g.fillStyle = ink; g.textAlign = "right"; g.fillText(seconds(t), W - 64, y + 21); g.textAlign = "left";
    });
    g.font = `400 20px ${sans}`; g.fillStyle = "#c9bfd1"; g.fillText("Raced in Party Mode", 64, H - 44);
    g.font = `500 20px ${mono}`; g.fillStyle = "#ffcb4b"; g.textAlign = "right"; g.fillText("github.com/partylang/party", W - 64, H - 44); g.textAlign = "left";
    send("share", { png: c.toDataURL("image/png") });
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }

  // ---- confetti, once per won race --------------------------------------

  function celebrate() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const canvas = document.getElementById("confetti"), g = canvas.getContext("2d");
    const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight);
    const colours = ["#ff40bf", "#ffcb4b", "#80dafe", "#9f00e8", "#ff9214"];
    const bits = Array.from({ length: 70 }, () => ({ x: w * 0.5, y: h * 0.28, vx: (Math.random() - 0.5) * 9, vy: -Math.random() * 9 - 2, r: 3 + Math.random() * 4, c: colours[Math.floor(Math.random() * colours.length)], a: Math.random() * 6 }));
    const began = performance.now();
    (function frame(now) {
      const t = now - began;
      g.clearRect(0, 0, w, h);
      if (t > 1800) return;
      g.globalAlpha = Math.max(0, 1 - t / 1800);
      for (const b of bits) {
        b.x += b.vx; b.y += b.vy; b.vy += 0.32; b.a += 0.2;
        g.fillStyle = b.c; g.save(); g.translate(b.x, b.y); g.rotate(b.a); g.fillRect(-b.r, -b.r / 2, b.r * 2, b.r); g.restore();
      }
      requestAnimationFrame(frame);
    })(began);
  }

  // ---- render -----------------------------------------------------------

  function render() {
    const scroll = document.scrollingElement ? document.scrollingElement.scrollTop : 0;
    const body = state.tool === "race" ? raceTool() : runTool();
    root.replaceChildren(head(), environment(), tabs(), ...[summary()].filter(Boolean), ...body);
    if (document.scrollingElement) document.scrollingElement.scrollTop = scroll;
    const s = state.session;
    if (s && s.kind === "race" && s.phase === "done" && s.same && s.speedup > 1 && celebrated !== s.id) {
      celebrated = s.id;
      celebrate();
    }
  }

  window.addEventListener("message", (event) => {
    if (event.data && event.data.type === "state") {
      state = event.data.state;
      render();
    }
  });
  render();
  send("ready");
})();
