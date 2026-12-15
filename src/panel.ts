// The Run and Race panel: a webview in the secondary side bar. This side owns
// the state and the processes; media/panel.js draws what it is sent.
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Analysis, defaultOn, Handle, launch, parseArgs, RUN_ON, RunConfig, RunOn, Session } from "./core";
import { Interpreter } from "./python";

type Tool = "run" | "race";

export class Panel implements vscode.WebviewViewProvider {
  static readonly id = "partyMode.panel";
  private view: vscode.WebviewView | undefined;
  private tool: Tool = "run";
  private handle: Handle | undefined;
  private session: (Session & { id: number }) | undefined;
  private file: vscode.Uri | undefined;
  private analysis: Analysis | undefined;
  private envText: { text?: string; problem?: string } | undefined;
  private runs = 0;
  private lastPost = 0;
  private pending: NodeJS.Timeout | undefined;
  private readonly output = vscode.window.createOutputChannel("Party");

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly interpreter: Interpreter,
    private readonly analysisOf: (uri: vscode.Uri) => Promise<Analysis | undefined>,
    private readonly memory: vscode.Memento,
  ) {}

  // ---- how a file is run: kept for each file, so that Run on manage.py always means the same thing

  /** What was chosen for a file: its arguments as typed, and what it runs on (nothing: Mode picks). */
  private saved(file: vscode.Uri): { args: string; on?: RunOn } {
    return this.memory.get<Record<string, { args: string; on?: RunOn }>>("partyMode.run", {})[file.fsPath] ?? { args: "" };
  }

  private config(file: vscode.Uri): RunConfig {
    const saved = this.saved(file);
    const root = vscode.workspace.getWorkspaceFolder(file)?.uri.fsPath;
    return { args: parseArgs(saved.args).args, on: saved.on ?? defaultOn(this.analysis), root };
  }

  /** Asks for the arguments and what to run on, with VS Code's own pickers. */
  async configure(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId === "python" && editor.document.uri.scheme === "file") {
      this.file = editor.document.uri;
    }
    const file = this.file;
    if (!file) {
      void vscode.window.showInformationMessage("Open a Python file to say how it runs.");
      return;
    }
    this.analysis = (await this.analysisOf(file)) ?? this.analysis;
    const saved = this.saved(file);
    const name = file.path.split("/").pop();
    const args = await vscode.window.showInputBox({
      title: `Run ${name}: arguments`,
      value: saved.args,
      placeHolder: "runserver 8000",
      prompt: "What the program is started with. Quotes keep words together. Leave empty for none.",
      validateInput: (text) => (parseArgs(text).open ? "A quote is not closed." : undefined),
    });
    if (args === undefined) {
      return;
    }
    const usual = defaultOn(this.analysis);
    const now = saved.on ?? usual;
    const picked = await vscode.window.showQuickPick(
      RUN_ON.map((o) => ({ label: o.label, description: (o.id === now ? "now" : "") + (o.id === usual ? (o.id === now ? ", " : "") + "Mode's choice for this file" : ""), detail: o.detail, id: o.id })),
      { title: `Run ${name} on`, placeHolder: "A run goes on until the program ends or you stop it. A race always uses a Party build against CPython." },
    );
    if (!picked) {
      return;
    }
    await this.remember(file, { args, on: picked.id === usual ? undefined : picked.id });
  }

  /** Keeps how a file is run. */
  async remember(file: vscode.Uri, saved: { args: string; on?: RunOn }): Promise<void> {
    const all = { ...this.memory.get<Record<string, { args: string; on?: RunOn }>>("partyMode.run", {}) };
    all[file.fsPath] = saved;
    await this.memory.update("partyMode.run", all);
    this.post();
  }

  dispose(): void {
    this.handle?.stop();
    this.output.dispose();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media")] };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m) => void this.received(m));
    view.onDidDispose(() => (this.view = undefined));
  }

  private html(webview: vscode.Webview): string {
    const media = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", name));
    const nonce = [...Array(32)].map(() => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");
    // The popper goes in as a data URI: the share card draws it on a canvas, and a canvas only gives up its
    // picture when everything drawn on it came from the page itself.
    const popper = fs.readFileSync(path.join(this.extensionUri.fsPath, "media", "popper.svg")).toString("base64");
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${media("panel.css")}">
<title>Mode</title>
</head>
<body>
<main id="app"></main>
<canvas id="confetti"></canvas>
<img id="popper" src="data:image/svg+xml;base64,${popper}" alt="" hidden>
<script nonce="${nonce}" src="${media("panel.js")}"></script>
</body>
</html>`;
  }

  // ---- what the panel shows ---------------------------------------------

  /** The Python file the panel is about: the active editor's, when it is one. */
  async follow(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!editor || editor.document.languageId !== "python" || editor.document.uri.scheme !== "file") {
      return; // keep showing the last Python file while the user looks at something else
    }
    if (this.file?.toString() !== editor.document.uri.toString()) {
      this.file = editor.document.uri;
      this.analysis = undefined;
      if (!this.busy()) {
        this.session = undefined;
      }
    }
    this.post();
    await this.refresh();
  }

  /** Ask again about the environment and the file (after a save, or another Python). */
  async refresh(): Promise<void> {
    const found = await this.interpreter.env(this.file);
    const problem = Interpreter.problem(found);
    if (problem) {
      this.envText = { problem };
    } else if (found.env) {
      const where = found.env.venv ? ` · ${path.basename(found.env.prefix)}` : "";
      this.envText = { text: `Python ${found.env.python} · Party ${found.env.party}${where}` };
    }
    this.post();
    if (this.file && !problem) {
      const uri = this.file;
      const analysis = await this.analysisOf(uri);
      if (this.file?.toString() === uri.toString()) {
        this.analysis = analysis;
        this.post();
      }
    }
  }

  private busy(): boolean {
    return this.session?.phase === "building" || this.session?.phase === "running";
  }

  private state(): unknown {
    const a = this.analysis;
    const config = this.file ? this.config(this.file) : null;
    return {
      tool: this.tool,
      file: this.file ? path.basename(this.file.fsPath) : null,
      config: config ? { args: config.args, on: config.on, label: RUN_ON.find((o) => o.id === config.on)?.label ?? "" } : null,
      env: this.envText ?? null,
      analysis: a
        ? {
            mode: a.mode,
            total: a.functions.length,
            compiled: a.functions.filter((f) => f.compiled).length,
            reasonLine: a.reason?.line,
            reasonMessage: a.reason?.message,
            reasonFile: a.reason?.file ?? null,
            race: a.race,
          }
        : null,
      session: this.session ?? null,
    };
  }

  /** Sends the state to the panel, at most about thirty times a second while a program runs. */
  private post(): void {
    const send = () => {
      this.pending = undefined;
      this.lastPost = Date.now();
      void this.view?.webview.postMessage({ type: "state", state: this.state() });
    };
    const wait = 33 - (Date.now() - this.lastPost);
    if (wait <= 0 || !this.busy()) {
      clearTimeout(this.pending);
      send();
    } else if (!this.pending) {
      this.pending = setTimeout(send, wait);
    }
  }

  // ---- running ----------------------------------------------------------

  async start(kind: Tool, force = false): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId === "python" && editor.document.uri.scheme === "file") {
      this.file = editor.document.uri;
    }
    if (!this.file) {
      void vscode.window.showInformationMessage("Open a Python file to run it with Party.");
      return;
    }
    await vscode.commands.executeCommand(`${Panel.id}.focus`);
    const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === this.file!.toString());
    if (document?.isDirty) {
      await document.save();
    }
    const found = await this.interpreter.env(this.file);
    const problem = Interpreter.problem(found);
    this.tool = kind;
    if (problem) {
      this.envText = { problem };
      this.post();
      return;
    }
    if (kind === "race" && !force) {
      this.analysis = (await this.analysisOf(this.file)) ?? this.analysis;
      if (this.analysis && !this.analysis.race.safe) {
        this.session = undefined;
        this.post(); // the panel lists what is unsafe and offers "Race anyway"
        return;
      }
    }
    this.handle?.stop();
    const id = ++this.runs;
    const seconds = vscode.workspace.getConfiguration("partyMode", this.file).get<number>("raceTimeout") ?? 60;
    const file = this.file.fsPath;
    if (kind === "run") {
      this.analysis = (await this.analysisOf(this.file)) ?? this.analysis;    // what it runs on by itself depends on it
    }
    this.handle = launch(kind, found.python, file, seconds, (session) => {
      if (id !== this.runs) {
        return;
      }
      this.session = { ...session, id };
      this.post();
    }, this.config(this.file));
    void vscode.commands.executeCommand("setContext", "partyMode.hasRace", false);
    const session = await this.handle.done;
    if (id !== this.runs) {
      return;
    }
    this.session = { ...session, id };
    this.post();
    this.log(kind, file, session);
    void vscode.commands.executeCommand("setContext", "partyMode.hasRace", kind === "race" && session.phase === "done" && session.same === true);
  }

  stop(): void {
    this.handle?.stop();
  }

  /** The last run or race, for the tests. */
  current(): Session | undefined {
    return this.session;
  }

  private log(kind: Tool, file: string, s: Session): void {
    this.output.appendLine(`--- ${kind} ${file}`);
    if (s.error) {
      this.output.appendLine(s.error);
    }
    if (s.party.stdout) {
      this.output.append(s.party.stdout);
    }
    if (s.party.stderr) {
      this.output.append(s.party.stderr);
    }
    if (kind === "race" && s.same === false) {
      this.output.appendLine("--- CPython printed:");
      this.output.append(s.cpython.stdout + s.cpython.stderr);
    }
  }

  // ---- from the panel ---------------------------------------------------

  private async received(m: { type: string; tool?: Tool; force?: boolean; line?: number; file?: string | null; png?: string }): Promise<void> {
    switch (m.type) {
      case "ready":
        this.post();
        if (!this.file) {
          await this.follow(vscode.window.activeTextEditor);
        } else {
          await this.refresh();
        }
        break;
      case "tool":
        this.tool = m.tool === "race" ? "race" : "run";
        this.post();
        break;
      case "run":
        await this.start("run");
        break;
      case "configure":
        await this.configure();
        break;
      case "race":
        await this.start("race", m.force === true);
        break;
      case "stop":
        this.stop();
        break;
      case "reveal":
        await this.reveal(m.line ?? 1, m.file ?? undefined);
        break;
      case "setup":
        await vscode.commands.executeCommand("partyMode.setup");
        break;
      case "selectPython":
        await vscode.commands.executeCommand("partyMode.selectPython");
        break;
      case "share":
        await this.saveCard(m.png ?? "");
        break;
    }
  }

  private async reveal(line: number, other?: string): Promise<void> {
    const uri = other ? vscode.Uri.file(other) : this.file;
    if (!uri) {
      return;
    }
    const at = new vscode.Position(Math.max(0, line - 1), 0);
    await vscode.window.showTextDocument(uri, { selection: new vscode.Range(at, at), preserveFocus: false });
  }

  /** Asks the panel's last finished race for its card (the command palette's way in). */
  requestCard(): void {
    void vscode.window.showInformationMessage('Use "Save a share card" under a finished race in the Mode panel.');
  }

  private async saveCard(dataUrl: string): Promise<void> {
    const match = /^data:image\/png;base64,(.+)$/.exec(dataUrl);
    if (!match || !this.file) {
      return;
    }
    const stem = path.basename(this.file.fsPath, path.extname(this.file.fsPath));
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(path.dirname(this.file.fsPath), `${stem}-race.png`)),
      filters: { Images: ["png"] },
      title: "Save the share card",
    });
    if (!target) {
      return;
    }
    await vscode.workspace.fs.writeFile(target, Buffer.from(match[1], "base64"));
    const open = await vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)}.`, "Open", "Show in folder");
    if (open === "Open") {
      await vscode.commands.executeCommand("vscode.open", target);
    } else if (open === "Show in folder") {
      await vscode.commands.executeCommand("revealFileInOS", target);
    }
  }
}
