// Disco: notebooks whose cells run on the project's Python, with Party
// compiling the functions it can. This is a notebook controller for ordinary
// .ipynb files; python/disco_kernel.py does the running.
import { ChildProcess, spawn } from "child_process";
import * as path from "path";
import * as readline from "readline";
import { Readable } from "stream";
import * as vscode from "vscode";
import { environment } from "./core";
import { Interpreter } from "./python";

const NOTEBOOK = "jupyter-notebook";

interface Reply {
  id: number;
  ok: boolean;
  result?: string | null;
  html?: string | null;
  images?: string[];
  seconds?: number;
  compiled?: string[];
  kept?: Record<string, string>;
  buildSeconds?: number;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

interface Hello {
  python: string;
  party: string | null;
  executable: string;
}

/** One Python process per notebook. Requests go in on stdin; replies come back on fd 3; what cells print is on stdout and stderr. */
class Kernel {
  private readonly proc: ChildProcess;
  private readonly waiting = new Map<number, (reply: Reply) => void>();
  private next = 0;
  private ended = false;
  readonly hello: Promise<Hello>;
  /** Where printed text goes while a cell runs. */
  sink: ((stream: "stdout" | "stderr", text: string) => void) | undefined;

  constructor(python: string, script: string, cwd: string, env: NodeJS.ProcessEnv, private readonly onExit: () => void) {
    this.proc = spawn(python, ["-u", script], { cwd, env, stdio: ["pipe", "pipe", "pipe", "pipe"] });
    let greet: (h: Hello) => void = () => undefined;
    let refuse: (e: Error) => void = () => undefined;
    this.hello = new Promise<Hello>((resolve, reject) => {
      greet = resolve;
      refuse = reject;
    });
    this.hello.catch(() => undefined);
    const lines = readline.createInterface({ input: this.proc.stdio[3] as Readable });
    lines.on("line", (line) => {
      let message: Reply & Partial<Hello> & { ready?: boolean };
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.ready) {
        greet({ python: message.python ?? "", party: message.party ?? null, executable: message.executable ?? python });
        return;
      }
      const done = this.waiting.get(message.id);
      if (done) {
        this.waiting.delete(message.id);
        done(message);
      }
    });
    this.proc.stdout?.setEncoding("utf8").on("data", (text: string) => this.sink?.("stdout", text));
    this.proc.stderr?.setEncoding("utf8").on("data", (text: string) => this.sink?.("stderr", text));
    const end = (why: string) => {
      if (this.ended) {
        return;
      }
      this.ended = true;
      refuse(new Error(why));
      for (const [id, done] of this.waiting) {
        done({ id, ok: false, ename: "KernelStopped", evalue: why, traceback: [] });
      }
      this.waiting.clear();
      this.onExit();
    };
    this.proc.on("error", (e) => end(`Disco could not start ${python}: ${e.message}`));
    this.proc.on("exit", (code, signal) => end(`The Disco kernel stopped (${signal ?? "exit code " + code}).`));
  }

  get alive(): boolean {
    return !this.ended;
  }

  run(code: string): Promise<Reply> {
    const id = ++this.next;
    return new Promise((resolve) => {
      if (this.ended) {
        resolve({ id, ok: false, ename: "KernelStopped", evalue: "The Disco kernel is not running.", traceback: [] });
        return;
      }
      this.waiting.set(id, resolve);
      this.proc.stdin?.write(JSON.stringify({ id, code }) + "\n");
    });
  }

  interrupt(): void {
    if (!this.ended) {
      this.proc.kill("SIGINT");
    }
  }

  stop(): void {
    if (!this.ended) {
      this.proc.kill("SIGKILL");
    }
  }
}

export class Disco implements vscode.Disposable, vscode.NotebookCellStatusBarItemProvider {
  private readonly controller: vscode.NotebookController;
  private readonly kernels = new Map<string, Kernel>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly notes = new Map<string, { text: string; tooltip: string }>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCellStatusBarItems = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private order = 0;

  constructor(private readonly script: string, private readonly interpreter: Interpreter) {
    this.controller = vscode.notebooks.createNotebookController("party-disco", NOTEBOOK, "Disco (Python + Party)");
    this.controller.supportedLanguages = ["python"];
    this.controller.supportsExecutionOrder = true;
    this.controller.description = "Party compiles the functions it can";
    this.controller.executeHandler = (cells, notebook) => this.enqueue(cells, notebook);
    this.controller.interruptHandler = (notebook) => this.kernels.get(notebook.uri.toString())?.interrupt();
    this.subscriptions.push(
      this.controller,
      this.changed,
      vscode.notebooks.registerNotebookCellStatusBarItemProvider(NOTEBOOK, this),
      vscode.workspace.onDidCloseNotebookDocument((notebook) => this.end(notebook.uri.toString())),
      interpreter.onDidChange(() => [...this.kernels.keys()].forEach((key) => this.end(key))), // another Python: start again on it
    );
  }

  dispose(): void {
    [...this.kernels.keys()].forEach((key) => this.end(key));
    this.subscriptions.forEach((d) => d.dispose());
  }

  private end(key: string): void {
    const kernel = this.kernels.get(key);
    this.kernels.delete(key);
    kernel?.stop();
  }

  // ---- commands ---------------------------------------------------------

  /** A new notebook with a first function to run and race. */
  async create(): Promise<void> {
    const cell = (kind: vscode.NotebookCellKind, text: string) => new vscode.NotebookCellData(kind, text, kind === vscode.NotebookCellKind.Code ? "python" : "markdown");
    const data = new vscode.NotebookData([
      cell(vscode.NotebookCellKind.Markup, "# Disco\nRun a cell with Shift+Enter. Party compiles the functions it can, and the line under each cell says which. `race(fn, args)` times a compiled function against plain Python."),
      cell(vscode.NotebookCellKind.Code, "def fib(n):\n    if n < 2:\n        return n\n    return fib(n - 1) + fib(n - 2)\n\nfib(30)"),
      cell(vscode.NotebookCellKind.Code, "race(fib, 30)"),
    ]);
    const notebook = await vscode.workspace.openNotebookDocument(NOTEBOOK, data);
    this.controller.updateNotebookAffinity(notebook, vscode.NotebookControllerAffinity.Preferred);
    await vscode.window.showNotebookDocument(notebook);
  }

  /** Throws the session away; the next cell starts a new one. */
  restart(): void {
    const notebook = vscode.window.activeNotebookEditor?.notebook;
    if (!notebook) {
      void vscode.window.showInformationMessage("Open a notebook to restart its Disco kernel.");
      return;
    }
    this.end(notebook.uri.toString());
    for (const cell of notebook.getCells()) {
      this.notes.delete(cell.document.uri.toString());
    }
    this.changed.fire();
    void vscode.window.showInformationMessage("The Disco kernel was stopped. It starts again, empty, with the next cell you run.");
  }

  // ---- the line under a cell -------------------------------------------

  provideCellStatusBarItems(cell: vscode.NotebookCell): vscode.NotebookCellStatusBarItem[] {
    const note = this.notes.get(cell.document.uri.toString());
    if (!note) {
      return [];
    }
    const item = new vscode.NotebookCellStatusBarItem(note.text, vscode.NotebookCellStatusBarAlignment.Left);
    item.tooltip = note.tooltip;
    return [item];
  }

  private note(cell: vscode.NotebookCell, reply: Reply): void {
    const compiled = reply.compiled ?? [];
    const kept = Object.entries(reply.kept ?? {});
    const key = cell.document.uri.toString();
    if (compiled.length === 0 && kept.length === 0) {
      this.notes.delete(key);
    } else {
      const parts: string[] = [];
      if (compiled.length) {
        parts.push(`$(zap) ${compiled.join(", ")} compiled by Party in ${(reply.buildSeconds ?? 0).toFixed(2)} s`);
      }
      if (kept.length) {
        parts.push(`$(circle-outline) ${kept.map(([name]) => name).join(", ")} on CPython`);
      }
      const why = kept.map(([name, reason]) => `${name} stays with CPython: ${reason}`);
      this.notes.set(key, { text: parts.join("   "), tooltip: [compiled.length ? `Compiled to native code: ${compiled.join(", ")}` : "", ...why].filter(Boolean).join("\n") });
    }
    this.changed.fire();
  }

  // ---- running ----------------------------------------------------------

  private async kernel(notebook: vscode.NotebookDocument): Promise<Kernel> {
    const key = notebook.uri.toString();
    const running = this.kernels.get(key);
    if (running?.alive) {
      return running;
    }
    const python = await this.interpreter.python(notebook.uri);
    const folder = notebook.uri.scheme === "file" ? path.dirname(notebook.uri.fsPath) : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    const kernel: Kernel = new Kernel(python.path, this.script, folder, environment(python), () => {
      if (this.kernels.get(key) === kernel) {
        this.kernels.delete(key);
      }
    });
    this.kernels.set(key, kernel);
    return kernel;
  }

  /** Cells of one notebook run one after another, in the order they were asked for. */
  private enqueue(cells: vscode.NotebookCell[], notebook: vscode.NotebookDocument): void {
    const key = notebook.uri.toString();
    const before = this.queues.get(key) ?? Promise.resolve();
    const after = before.then(async () => {
      for (const cell of cells) {
        if (!(await this.execute(cell, notebook))) {
          break; // like Jupyter: an error stops the cells that were queued behind it
        }
      }
    });
    this.queues.set(key, after.catch(() => undefined));
  }

  private async execute(cell: vscode.NotebookCell, notebook: vscode.NotebookDocument): Promise<boolean> {
    const execution = this.controller.createNotebookCellExecution(cell);
    execution.executionOrder = ++this.order;
    execution.start(Date.now());
    await execution.clearOutput();
    const fail = (name: string, message: string, stack = "") => execution.appendOutput(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.error({ name, message, stack })]));
    let kernel: Kernel;
    try {
      kernel = await this.kernel(notebook);
      await kernel.hello;
    } catch (e) {
      await fail("Disco", e instanceof Error ? e.message : String(e));
      execution.end(false, Date.now());
      return false;
    }
    execution.token.onCancellationRequested(() => kernel.interrupt());

    // What the cell prints, appended as it arrives: one output per stream, in the order they first spoke.
    const streams: Partial<Record<"stdout" | "stderr", vscode.NotebookCellOutput>> = {};
    let writing: Promise<unknown> = Promise.resolve();
    kernel.sink = (stream, text) => {
      writing = writing.then(() => {
        const item = stream === "stdout" ? vscode.NotebookCellOutputItem.stdout(text) : vscode.NotebookCellOutputItem.stderr(text);
        const output = streams[stream];
        if (output) {
          return execution.appendOutputItems(item, output);
        }
        streams[stream] = new vscode.NotebookCellOutput([item]);
        return execution.appendOutput(streams[stream]!);
      });
    };

    const reply = await kernel.run(cell.document.getText());
    await new Promise((resolve) => setTimeout(resolve, 30)); // the last printed text travels on another pipe
    kernel.sink = undefined;
    await writing;

    this.note(cell, reply);
    if (reply.ok) {
      if (reply.result !== null && reply.result !== undefined) {
        const items = [vscode.NotebookCellOutputItem.text(reply.result, "text/plain")];
        if (reply.html) {
          items.unshift(vscode.NotebookCellOutputItem.text(reply.html, "text/html"));
        }
        await execution.appendOutput(new vscode.NotebookCellOutput(items));
      }
    } else {
      const stack = (reply.traceback ?? []).join("");
      await fail(reply.ename ?? "Error", reply.evalue ?? "", stack);
    }
    for (const png of reply.images ?? []) {
      await execution.appendOutput(new vscode.NotebookCellOutput([new vscode.NotebookCellOutputItem(Buffer.from(png, "base64"), "image/png")]));
    }
    execution.end(reply.ok, Date.now());
    return reply.ok;
  }
}
