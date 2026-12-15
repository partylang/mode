// The extension, exercised through VS Code's own API: badges, a race, the
// assembly listing, and a Disco notebook. Loaded by run.mjs.
const path = require("path");
const vscode = require("vscode");

const folder = process.env.PARTY_MODE_TEST_FOLDER;
let failures = 0;
function check(what, ok, detail) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || detail === undefined ? "" : "\n     " + JSON.stringify(detail).slice(0, 600)}`);
  if (!ok) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(test, seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const value = await test();
    if (value) return value;
    await sleep(150);
  }
  return undefined;
}
const text = (output, mime) => {
  const item = output.items.find((i) => i.mime === mime);
  return item ? Buffer.from(item.data).toString("utf8") : undefined;
};

// PARTY_MODE_HOLD=seconds pauses at the two places worth looking at.
async function hold(what) {
  const seconds = Number(process.env.PARTY_MODE_HOLD || 0);
  if (seconds > 0) {
    console.log(`holding ${seconds} s: ${what}`);
    await sleep(seconds * 1000);
  }
}

exports.run = async function run() {
  const extension = vscode.extensions.getExtension("partylang.party-mode");
  check("the extension is there", !!extension);
  const api = await extension.activate();

  const fib = vscode.Uri.file(path.join(folder, "fib.py"));
  await vscode.window.showTextDocument(fib);

  const lenses = await until(async () => {
    const found = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", fib, 20);
    return found && found.some((l) => l.command && /Party:/.test(l.command.title)) ? found : undefined;
  }, 30);
  const titles = (lenses || []).map((l) => l.command && l.command.title);
  check("badges: the file compiles to assembly, with Run and Race", titles.some((t) => /whole program compiles to assembly/.test(t))
    && titles.some((t) => /Run$/.test(t)) && titles.some((t) => /Race$/.test(t)) && titles.some((t) => /assembly$/.test(t)), titles);

  await vscode.commands.executeCommand("partyMode.panel.focus");
  await vscode.commands.executeCommand("partyMode.race");
  const race = api.session();
  check("race: both ran, same output, Party faster", race && race.phase === "done" && race.same === true && race.speedup > 1
    && race.party.stdout.trim() === "832040" && race.cpython.stdout.trim() === "832040",
    race && { phase: race.phase, same: race.same, speedup: race.speedup, error: race.error, party: race.party && race.party.stdout });

  await hold("a finished race in the panel");
  await vscode.commands.executeCommand("partyMode.run");
  const ran = api.session();
  check("run: the binary prints the answer", ran && ran.phase === "done" && ran.party.stdout.trim() === "832040", ran && { phase: ran.phase, error: ran.error });

  // How a file is run is kept for the file: arguments, and what it runs on.
  await api.remember(fib, { args: "one 'two words'", on: "python" });
  await vscode.commands.executeCommand("partyMode.run");
  const plain = api.session();
  check("run configuration: Python alone, with the arguments", plain && plain.phase === "done" && plain.on === "python" && !plain.build
    && plain.party.stdout.trim() === "832040" && JSON.stringify(plain.args) === JSON.stringify(["one", "two words"]), plain && { phase: plain.phase, on: plain.on, args: plain.args, out: plain.party.stdout, err: plain.party.stderr });
  await api.remember(fib, { args: "", on: "boost" });
  await vscode.commands.executeCommand("partyMode.run");
  const boosted = api.session();
  check("run configuration: boosted runs on Python through party.boost", boosted && boosted.phase === "done" && boosted.on === "boost" && boosted.party.exit === 0
    && boosted.party.stdout.trim() === "832040", boosted && { phase: boosted.phase, on: boosted.on, exit: boosted.party.exit, out: boosted.party.stdout, err: boosted.party.stderr.slice(0, 300) });
  await api.remember(fib, { args: "" });
  await vscode.commands.executeCommand("partyMode.run");
  const back = api.session();
  check("run configuration: nothing chosen is a Party build again", back && back.phase === "done" && back.on === "party" && !!back.build && back.build.ok, back && { phase: back.phase, on: back.on });

  await vscode.window.showTextDocument(fib);
  await vscode.commands.executeCommand("partyMode.showAssembly");
  const listing = await until(() => vscode.workspace.textDocuments.find((d) => d.uri.scheme === "party-assembly" && /_main/.test(d.getText())), 30);
  check("assembly: a listing opens beside the file", !!listing, vscode.workspace.textDocuments.map((d) => d.uri.toString()));

  await vscode.commands.executeCommand("partyMode.newDisco");
  const editor = await until(() => vscode.window.activeNotebookEditor, 10);
  check("disco: a new notebook opens with three cells", !!editor && editor.notebook.cellCount === 3);
  await vscode.commands.executeCommand("notebook.selectKernel", { notebookEditor: editor, id: "party-disco", extension: "partylang.party-mode" });
  await vscode.commands.executeCommand("notebook.execute");
  const cells = editor.notebook.getCells();
  const done = await until(() => cells[2].executionSummary && cells[2].executionSummary.success !== undefined && cells[2].outputs.length > 0, 60);
  check("disco: both code cells ran", !!done && cells[1].executionSummary.success === true && cells[2].executionSummary.success === true,
    cells.map((c) => c.executionSummary));
  check("disco: fib(30) is shown", cells[1].outputs.some((o) => text(o, "text/plain") === "832040"), cells[1].outputs.map((o) => o.items.map((i) => i.mime)));
  const html = cells[2].outputs.map((o) => text(o, "text/html")).find(Boolean) || "";
  check("disco: race() draws its bars and Party is faster", /faster with Party/.test(html) && /Same result from both/.test(html), html.slice(0, 300));

  // printed text, an error with a traceback, and the session living on
  const edit = new vscode.WorkspaceEdit();
  edit.set(editor.notebook.uri, [vscode.NotebookEdit.insertCells(3, [
    new vscode.NotebookCellData(vscode.NotebookCellKind.Code, "print('hello from disco')\nfib(20)", "python"),
    new vscode.NotebookCellData(vscode.NotebookCellKind.Code, "1 / 0", "python"),
  ])]);
  await vscode.workspace.applyEdit(edit);
  await vscode.commands.executeCommand("notebook.cell.execute", { ranges: [{ start: 3, end: 5 }], document: editor.notebook.uri });
  const more = editor.notebook.getCells();
  await until(() => more[4].executionSummary && more[4].executionSummary.success !== undefined, 30);
  check("disco: printed text and the value both show, from the same session", more[3].outputs.some((o) => /hello from disco/.test(text(o, "application/vnd.code.notebook.stdout") || ""))
    && more[3].outputs.some((o) => text(o, "text/plain") === "6765"), more[3].outputs.map((o) => o.items.map((i) => [i.mime, Buffer.from(i.data).toString("utf8").slice(0, 60)])));
  const error = more[4].outputs.map((o) => text(o, "application/vnd.code.notebook.error")).find(Boolean) || "";
  check("disco: an error is reported by name", more[4].executionSummary && more[4].executionSummary.success === false && /ZeroDivisionError/.test(error), error.slice(0, 200));

  await vscode.commands.executeCommand("notebook.focusTop");
  await hold("the notebook after its cells ran");
  await vscode.commands.executeCommand("partyMode.restartDisco");
  await vscode.commands.executeCommand("partyMode.refresh");
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  if (failures) throw new Error(`${failures} check(s) failed`);
};
