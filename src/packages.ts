// The Packages view: what the open file imports and where each import comes
// from, and installing into the project's Python.
import * as path from "path";
import * as vscode from "vscode";
import { Analysis, ImportInfo } from "./core";
import { Interpreter } from "./python";

type Row = { kind: "env"; label: string; detail: string } | { kind: "import"; info: ImportInfo } | { kind: "note"; label: string };

const ICONS: Record<ImportInfo["tier"], string> = { party: "zap", local: "file-code", cpython: "package", missing: "warning" };

export class Packages implements vscode.TreeDataProvider<Row> {
  static readonly id = "partyMode.packages";
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private file: vscode.Uri | undefined;

  constructor(private readonly interpreter: Interpreter, private readonly analysisOf: (uri: vscode.Uri) => Promise<Analysis | undefined>) {}

  follow(editor: vscode.TextEditor | undefined): void {
    if (editor && editor.document.languageId === "python" && editor.document.uri.scheme === "file") {
      this.file = editor.document.uri;
    }
    this.changed.fire();
  }

  refresh(): void {
    this.changed.fire();
  }

  getTreeItem(row: Row): vscode.TreeItem {
    if (row.kind === "env") {
      const item = new vscode.TreeItem(row.label);
      item.description = row.detail;
      item.iconPath = new vscode.ThemeIcon("symbol-namespace");
      item.command = { command: "partyMode.selectPython", title: "Select Python for Party" };
      item.tooltip = "The Python that Party builds with. Click to choose another.";
      return item;
    }
    if (row.kind === "note") {
      return new vscode.TreeItem(row.label);
    }
    const item = new vscode.TreeItem(row.info.name);
    item.description = row.info.detail;
    item.iconPath = new vscode.ThemeIcon(ICONS[row.info.tier]);
    item.contextValue = row.info.tier === "missing" ? "missing" : "import";
    item.tooltip = `import ${row.info.name} (line ${row.info.line}): ${row.info.detail}`;
    if (this.file) {
      item.command = { command: "partyMode.reveal", title: "Go to the import", arguments: [this.file, row.info.line] };
    }
    return item;
  }

  async getChildren(row?: Row): Promise<Row[]> {
    if (row) {
      return [];
    }
    const found = await this.interpreter.env(this.file);
    const rows: Row[] = [];
    if (found.env) {
      const where = found.env.venv ? path.basename(found.env.prefix) : "not a virtual environment";
      rows.push({ kind: "env", label: `Python ${found.env.python}`, detail: found.env.party ? `Party ${found.env.party} · ${where}` : `no Party · ${where}` });
    } else {
      rows.push({ kind: "env", label: "Python not found", detail: found.python.path });
    }
    if (!this.file) {
      rows.push({ kind: "note", label: "Open a Python file to see its imports." });
      return rows;
    }
    const a = await this.analysisOf(this.file);
    if (!a) {
      return rows;
    }
    if (a.imports.length === 0) {
      rows.push({ kind: "note", label: `${path.basename(this.file.fsPath)} imports nothing.` });
    }
    return rows.concat(a.imports.map((info) => ({ kind: "import" as const, info })));
  }

  /** pip install into the project's Python, in a task the user can watch. */
  async install(row?: Row): Promise<void> {
    let name = row?.kind === "import" ? row.info.name : undefined;
    if (!name) {
      name = await vscode.window.showInputBox({
        title: "Install a package into the project's Python",
        prompt: "Its name on PyPI, as you would give it to pip",
        placeHolder: "mlx",
        validateInput: (v) => (/^[A-Za-z0-9][A-Za-z0-9._\-\[\],=<>~!]*$/.test(v.trim()) ? undefined : "A package name, optionally with a version: mlx, numpy>=2, torch==2.5"),
      });
      name = name?.trim();
    }
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9._\-\[\],=<>~!]*$/.test(name)) {
      return;
    }
    const found = await this.interpreter.env(this.file);
    if (!found.env) {
      void vscode.window.showErrorMessage(`Mode could not start ${found.python.path}.`);
      return;
    }
    if (!found.env.venv) {
      const go = await vscode.window.showWarningMessage(
        `${found.python.path} is not a virtual environment: ${name} would be installed for every project that uses this Python.`,
        { modal: true },
        "Install anyway",
      );
      if (go !== "Install anyway") {
        return;
      }
    }
    // A process, not a shell line: the name cannot be read as anything but one argument.
    const task = new vscode.Task({ type: "partyMode", task: "pip" }, vscode.TaskScope.Workspace, `pip install ${name}`, "Mode", new vscode.ProcessExecution(found.python.path, ["-m", "pip", "install", name]));
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated };
    const execution = await vscode.tasks.executeTask(task);
    const ended = vscode.tasks.onDidEndTaskProcess((e) => {
      if (e.execution === execution) {
        ended.dispose();
        this.interpreter.reset(); // what is installed has changed: ask Party again
      }
    });
  }
}
