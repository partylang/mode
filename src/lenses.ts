// What Party makes of each file: asked once per saved version, shown as a line
// above every function ("assembly", or "CPython" and why) and at the top.
import * as vscode from "vscode";
import { Analysis, analyze } from "./core";
import { Interpreter } from "./python";

export class Analyses {
  private readonly cache = new Map<string, { version: number; result: Promise<Analysis | undefined> }>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  /** Fires when a file's answer may be different now. */
  readonly onDidChange = this.changed.event;

  constructor(private readonly probe: string, private readonly interpreter: Interpreter, subscriptions: vscode.Disposable[]) {
    subscriptions.push(
      this.changed,
      vscode.workspace.onDidSaveTextDocument((d) => {
        if (d.languageId === "python") {
          // a saved file can change the answer for every file that imports it
          this.cache.clear();
          this.changed.fire(d.uri);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((d) => this.cache.delete(d.uri.toString())),
      interpreter.onDidChange(() => {
        this.cache.clear();
        vscode.workspace.textDocuments.filter((d) => d.languageId === "python").forEach((d) => this.changed.fire(d.uri));
      }),
    );
  }

  /** Party's answer for the file as it is on disk; undefined when Party cannot be asked. */
  of(uri: vscode.Uri): Promise<Analysis | undefined> {
    if (uri.scheme !== "file") {
      return Promise.resolve(undefined);
    }
    const key = uri.toString();
    const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
    const version = document && !document.isDirty ? document.version : -1;
    const hit = this.cache.get(key);
    if (hit && hit.version === version) {
      return hit.result;
    }
    const result = (async () => {
      const found = await this.interpreter.env(uri);
      if (Interpreter.problem(found)) {
        return undefined;
      }
      try {
        return await analyze(found.python, this.probe, uri.fsPath);
      } catch {
        return undefined;
      }
    })();
    this.cache.set(key, { version, result });
    return result;
  }
}

export class Badges implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  constructor(private readonly analyses: Analyses, subscriptions: vscode.Disposable[]) {
    subscriptions.push(
      this.changed,
      analyses.onDidChange(() => this.changed.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("partyMode.badges") && this.changed.fire()),
    );
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!vscode.workspace.getConfiguration("partyMode", document.uri).get<boolean>("badges")) {
      return [];
    }
    if (document.isDirty) {
      return []; // the answer is about the saved file; line numbers would be off
    }
    const a = await this.analyses.of(document.uri);
    if (!a || a.mode === "noparty" || a.mode === "error") {
      return [];
    }
    const at = (line: number) => new vscode.Range(Math.min(Math.max(0, line - 1), document.lineCount - 1), 0, Math.min(Math.max(0, line - 1), document.lineCount - 1), 0);
    const lenses: vscode.CodeLens[] = [];
    const reveal = (line: number, file?: string | null) => ({ command: "partyMode.reveal", arguments: [file ? vscode.Uri.file(file) : document.uri, line] });
    if (a.mode === "assembly") {
      lenses.push(new vscode.CodeLens(at(1), { title: "$(zap) Party: the whole program compiles to assembly", command: "partyMode.showAssembly", tooltip: "Show the assembly" }));
    } else if (a.mode === "hybrid" && a.reason) {
      const where = a.reason.file ? "" : `line ${a.reason.line}: `;
      lenses.push(new vscode.CodeLens(at(1), { title: `$(info) Party: runs on CPython (${where}${shorten(a.reason.message, 90)})`, tooltip: a.reason.message, ...reveal(a.reason.line, a.reason.file) }));
    } else if (a.mode === "syntax" && a.reason) {
      lenses.push(new vscode.CodeLens(at(1), { title: `$(error) Party: line ${a.reason.line}: ${a.reason.message}`, ...reveal(a.reason.line) }));
      return lenses;
    }
    lenses.push(new vscode.CodeLens(at(1), { title: "$(play) Run", command: "partyMode.run" }));
    lenses.push(new vscode.CodeLens(at(1), { title: "$(rocket) Race", command: "partyMode.race" }));
    for (const f of a.functions) {
      if (f.compiled) {
        lenses.push(new vscode.CodeLens(at(f.line), { title: "$(zap) assembly", command: "", tooltip: `Party compiles ${f.name} to native code.` }));
      } else if (f.compiled === false) {
        lenses.push(new vscode.CodeLens(at(f.line), { title: `$(circle-outline) CPython: ${shorten(f.why, 100)}`, command: "", tooltip: `${f.name} stays with CPython: ${f.why}` }));
      }
    }
    return lenses;
  }
}

function shorten(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit - 1) + "…" : text;
}
