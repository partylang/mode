// Party Mode for VS Code: badges on functions, the Run and Race panel, the
// Packages view, and Disco notebooks.
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { assembly, probeEnv, Python } from "./core";
import { Disco } from "./disco";
import { Analyses, Badges } from "./lenses";
import { Packages } from "./packages";
import { Panel } from "./panel";
import { Interpreter } from "./python";

const PARTY_SOURCE = "git+https://github.com/partylang/party.git";
const ASSEMBLY = "party-assembly";

export function activate(context: vscode.ExtensionContext): { session: () => unknown; remember: (file: vscode.Uri, saved: { args: string; on?: "party" | "boost" | "python" }) => Promise<void> } {
  const subs = context.subscriptions;
  const probe = context.asAbsolutePath(path.join("python", "mode_probe.py"));
  const interpreter = new Interpreter(probe, subs);
  const analyses = new Analyses(probe, interpreter, subs);
  const badges = new Badges(analyses, subs);
  const panel = new Panel(context.extensionUri, interpreter, (uri) => analyses.of(uri), context.workspaceState);
  const packages = new Packages(interpreter, (uri) => analyses.of(uri));
  const disco = new Disco(context.asAbsolutePath(path.join("python", "disco_kernel.py")), interpreter);
  const listing = new Listing(interpreter);

  const pythonFile = (): vscode.Uri | undefined => {
    const d = vscode.window.activeTextEditor?.document;
    return d && d.languageId === "python" && d.uri.scheme === "file" ? d.uri : undefined;
  };

  subs.push(
    panel,
    disco,
    listing,
    vscode.window.registerWebviewViewProvider(Panel.id, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerTreeDataProvider(Packages.id, packages),
    vscode.languages.registerCodeLensProvider({ language: "python", scheme: "file" }, badges),
    vscode.workspace.registerTextDocumentContentProvider(ASSEMBLY, listing),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      void panel.follow(editor);
      packages.follow(editor);
    }),
    analyses.onDidChange(() => {
      void panel.refresh();
      packages.refresh();
    }),
    interpreter.onDidChange(() => {
      void panel.refresh();
      packages.refresh();
    }),

    vscode.commands.registerCommand("partyMode.run", () => panel.start("run")),
    vscode.commands.registerCommand("partyMode.race", () => panel.start("race")),
    vscode.commands.registerCommand("partyMode.stop", () => panel.stop()),
    vscode.commands.registerCommand("partyMode.configure", () => panel.configure()),
    vscode.commands.registerCommand("partyMode.shareCard", () => panel.requestCard()),
    vscode.commands.registerCommand("partyMode.installPackage", (row) => packages.install(row)),
    vscode.commands.registerCommand("partyMode.refresh", () => interpreter.reset()),
    vscode.commands.registerCommand("partyMode.newDisco", () => disco.create()),
    vscode.commands.registerCommand("partyMode.restartDisco", () => disco.restart()),
    vscode.commands.registerCommand("partyMode.reveal", async (uri: vscode.Uri, line: number) => {
      const at = new vscode.Position(Math.max(0, (line || 1) - 1), 0);
      await vscode.window.showTextDocument(uri, { selection: new vscode.Range(at, at) });
    }),
    vscode.commands.registerCommand("partyMode.showAssembly", async () => {
      const file = pythonFile();
      if (!file) {
        void vscode.window.showInformationMessage("Open a Python file to see its assembly.");
        return;
      }
      const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === file.toString());
      if (document?.isDirty) {
        await document.save();
      }
      const uri = vscode.Uri.from({ scheme: ASSEMBLY, path: file.fsPath.replace(/\.py$/, "") + ".s", query: file.fsPath });
      listing.refresh(uri);
      await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.Beside, preview: true, preserveFocus: true });
    }),
    vscode.commands.registerCommand("partyMode.selectPython", () => selectPython(interpreter, probe)),
    vscode.commands.registerCommand("partyMode.setup", () => setup(interpreter, probe)),
  );

  void panel.follow(vscode.window.activeTextEditor);
  packages.follow(vscode.window.activeTextEditor);
  return { session: () => panel.current(), remember: (file: vscode.Uri, saved: { args: string; on?: "party" | "boost" | "python" }) => panel.remember(file, saved) };
}

export function deactivate(): void {
  // everything is in context.subscriptions
}

/** The assembly Party writes for a file, as a read-only document beside it. */
class Listing implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly interpreter: Interpreter) {}

  dispose(): void {
    this.changed.dispose();
  }

  refresh(uri: vscode.Uri): void {
    this.changed.fire(uri);
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const file = uri.query;
    const found = await this.interpreter.env(vscode.Uri.file(file));
    const problem = Interpreter.problem(found);
    if (problem) {
      return `// ${problem}\n`;
    }
    try {
      const answer = await assembly(found.python, file);
      return answer.ok ? answer.text : `// Party could not compile ${path.basename(file)} to assembly on its own:\n//\n${answer.text.split("\n").map((l) => "// " + l).join("\n")}\n`;
    } catch (e) {
      return `// ${e instanceof Error ? e.message : String(e)}\n`;
    }
  }
}

// ---- choosing a Python ---------------------------------------------------

/** Pythons worth offering: the folder's environments, then the usual places. */
async function candidates(probe: string, folder: string | undefined): Promise<{ python: Python; label: string; detail: string; usable: boolean }[]> {
  const places: string[] = [];
  if (folder) {
    places.push(path.join(folder, ".venv", "bin", "python"), path.join(folder, "venv", "bin", "python"));
  }
  for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]) {
    for (const name of ["python3", "python3.15", "python3.14", "python3.13", "python3.12", "python3.11", "python3.10"]) {
      places.push(path.join(dir, name));
    }
  }
  const seen = new Set<string>();
  const found: { python: Python; label: string; detail: string; usable: boolean }[] = [];
  await Promise.all(
    places.filter((p) => fs.existsSync(p)).map(async (p) => {
      try {
        const env = await probeEnv({ path: p }, probe);
        const real = env.executable || p;
        if (seen.has(real)) {
          return;
        }
        seen.add(real);
        found.push({
          python: { path: p },
          label: `Python ${env.python}${env.venv ? " (" + path.basename(env.prefix) + ")" : ""}`,
          detail: `${p}${env.party ? " · Party " + env.party : ""}${env.recentEnough ? "" : " · too old for Party, which needs 3.9"}`,
          usable: env.recentEnough,
        });
      } catch {
        // not a working Python: leave it out
      }
    }),
  );
  return found.sort((a, b) => Number(b.usable) - Number(a.usable) || places.indexOf(a.python.path) - places.indexOf(b.python.path));
}

async function selectPython(interpreter: Interpreter, probe: string): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  type Item = vscode.QuickPickItem & { choose?: string; action?: "browse" | "extension" | "clear" };
  const items: Item[] = (await candidates(probe, folder?.uri.fsPath)).map((c) => ({ label: c.label, detail: c.detail, choose: c.python.path }));
  if (vscode.extensions.getExtension("ms-python.python")) {
    items.push({ label: "$(link-external) Use the Python extension's interpreter…", detail: "Mode follows the interpreter selected there", action: "extension" });
  }
  items.push({ label: "$(folder-opened) Browse…", action: "browse" });
  if (vscode.workspace.getConfiguration("partyMode").get<string>("pythonPath")) {
    items.push({ label: "$(discard) Clear the choice", detail: "Back to the selected interpreter, then .venv, then python3", action: "clear" });
  }
  const picked = await vscode.window.showQuickPick(items, { title: "The Python that Party builds with", matchOnDetail: true });
  if (!picked) {
    return;
  }
  const target = folder ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  const config = vscode.workspace.getConfiguration("partyMode");
  if (picked.action === "extension") {
    await config.update("pythonPath", undefined, target);
    await vscode.commands.executeCommand("python.setInterpreter");
  } else if (picked.action === "clear") {
    await config.update("pythonPath", undefined, target);
  } else if (picked.action === "browse") {
    const chosen = await vscode.window.showOpenDialog({ canSelectMany: false, title: "Choose a Python executable", openLabel: "Use this Python" });
    if (chosen?.[0]) {
      await config.update("pythonPath", chosen[0].fsPath, target);
    }
  } else if (picked.choose) {
    await config.update("pythonPath", picked.choose, target);
  }
  interpreter.reset();
}

// ---- setting a folder up -------------------------------------------------

/** Runs one program in a task the user can watch; resolves with its exit code. */
function run(name: string, program: string, args: string[], cwd: string): Promise<number | undefined> {
  const task = new vscode.Task({ type: "partyMode", task: name }, vscode.TaskScope.Workspace, name, "Mode", new vscode.ProcessExecution(program, args, { cwd }));
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Shared };
  return new Promise((resolve) => {
    void vscode.tasks.executeTask(task).then((execution) => {
      const ended = vscode.tasks.onDidEndTaskProcess((e) => {
        if (e.execution === execution) {
          ended.dispose();
          resolve(e.exitCode);
        }
      });
    }, () => resolve(undefined));
  });
}

/** A .venv in the folder with Party in it, on a Python that Party can use. */
async function setup(interpreter: Interpreter, probe: string): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showInformationMessage("Open a folder first: Mode sets Party up in the folder's own .venv.");
    return;
  }
  const root = folder.uri.fsPath;
  const venvPython = path.join(root, ".venv", "bin", "python");
  let base: string | undefined;
  let version = "";
  if (fs.existsSync(venvPython)) {
    try {
      const env = await probeEnv({ path: venvPython }, probe);
      if (!env.recentEnough) {
        void vscode.window.showErrorMessage(`The folder's .venv is Python ${env.python}, and Party needs 3.9 or newer. Remove .venv and run the setup again.`);
        return;
      }
      if (env.party) {
        await vscode.workspace.getConfiguration("partyMode").update("pythonPath", venvPython, vscode.ConfigurationTarget.Workspace);
        interpreter.reset();
        void vscode.window.showInformationMessage(`This folder is set up: Party ${env.party} on Python ${env.python}.`);
        return;
      }
      version = env.python;
    } catch (e) {
      void vscode.window.showErrorMessage(`The folder's .venv does not start: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
  } else {
    const usable = (await candidates(probe, undefined)).filter((c) => c.usable);
    if (usable.length === 0) {
      void vscode.window.showErrorMessage("Party needs Python 3.9 or newer and none was found. Install one (for example with Homebrew: brew install python) and run the setup again.");
      return;
    }
    base = usable[0].python.path;
    version = usable[0].label.replace(/^Python /, "");
  }
  const what = base ? `Create .venv with Python ${version} (${base}) and install Party into it from github.com/partylang/party?` : `Install Party from github.com/partylang/party into this folder's .venv (Python ${version})?`;
  const go = await vscode.window.showInformationMessage(what, { modal: true }, "Set up");
  if (go !== "Set up") {
    return;
  }
  if (base && (await run("create .venv", base, ["-m", "venv", ".venv"], root)) !== 0) {
    void vscode.window.showErrorMessage("Creating .venv failed: see the terminal.");
    return;
  }
  const local = vscode.workspace.getConfiguration("partyMode").get<string>("partyPath")?.trim();
  const source = local && fs.existsSync(path.join(local, "pyproject.toml")) ? local : PARTY_SOURCE;
  if ((await run("install Party", venvPython, ["-m", "pip", "install", source], root)) !== 0) {
    void vscode.window.showErrorMessage("Installing Party failed: see the terminal.");
    return;
  }
  await vscode.workspace.getConfiguration("partyMode").update("pythonPath", venvPython, vscode.ConfigurationTarget.Workspace);
  interpreter.reset();
  void vscode.window.showInformationMessage("Party is set up in this folder's .venv.");
}
