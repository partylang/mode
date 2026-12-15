// Which Python does Party build with? The one the user picked for the project.
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Env, probeEnv, Python } from "./core";

export class Interpreter {
  private cached: { key: string; env: Env } | undefined;
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires when another Python may have been chosen. */
  readonly onDidChange = this.changed.event;

  constructor(private readonly probe: string, subscriptions: vscode.Disposable[]) {
    subscriptions.push(
      this.changed,
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("partyMode.pythonPath") || e.affectsConfiguration("partyMode.partyPath") || e.affectsConfiguration("python.defaultInterpreterPath")) {
          this.reset();
        }
      }),
    );
    // The Python extension, when it is there, says which interpreter is selected and when that changes.
    const ext = vscode.extensions.getExtension("ms-python.python");
    if (ext) {
      void Promise.resolve(ext.activate()).then((api) => {
        const event = api?.environments?.onDidChangeActiveEnvironmentPath;
        if (typeof event === "function") {
          subscriptions.push(event(() => this.reset()));
        }
        this.reset();
      }, () => undefined);
    }
  }

  reset(): void {
    this.cached = undefined;
    this.changed.fire();
  }

  /** The interpreter, in the order the setting's description gives. */
  async python(scope?: vscode.Uri): Promise<Python> {
    const config = vscode.workspace.getConfiguration("partyMode", scope);
    const partyPath = config.get<string>("partyPath")?.trim() || undefined;
    const configured = config.get<string>("pythonPath")?.trim();
    if (configured) {
      return { path: configured, partyPath };
    }
    const selected = await this.fromPythonExtension(scope);
    if (selected) {
      return { path: selected, partyPath };
    }
    const folder = (scope && vscode.workspace.getWorkspaceFolder(scope)) ?? vscode.workspace.workspaceFolders?.[0];
    if (folder) {
      for (const candidate of [".venv/bin/python", "venv/bin/python"]) {
        const full = path.join(folder.uri.fsPath, candidate);
        if (fs.existsSync(full)) {
          return { path: full, partyPath };
        }
      }
    }
    return { path: "python3", partyPath };
  }

  private async fromPythonExtension(scope?: vscode.Uri): Promise<string | undefined> {
    const ext = vscode.extensions.getExtension("ms-python.python");
    if (!ext) {
      return undefined;
    }
    try {
      const api = ext.isActive ? ext.exports : await ext.activate();
      const active = api?.environments?.getActiveEnvironmentPath?.(scope);
      const resolved = active ? await api.environments.resolveEnvironment(active) : undefined;
      return resolved?.executable?.uri?.fsPath ?? (active?.path && fs.existsSync(active.path) && !fs.statSync(active.path).isDirectory() ? active.path : undefined);
    } catch {
      return undefined;
    }
  }

  /** What that Python is and whether it has Party; asked once per interpreter. */
  async env(scope?: vscode.Uri): Promise<{ python: Python; env?: Env; error?: string }> {
    const python = await this.python(scope);
    const key = `${python.path}\n${python.partyPath ?? ""}`;
    if (this.cached?.key === key) {
      return { python, env: this.cached.env };
    }
    try {
      const env = await probeEnv(python, this.probe);
      this.cached = { key, env };
      return { python, env };
    } catch (e) {
      return { python, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Why Party cannot be used with this Python, in a sentence for the user, or undefined when it can. */
  static problem(found: { python: Python; env?: Env; error?: string }): string | undefined {
    if (found.error || !found.env) {
      return `Mode could not start ${found.python.path}: ${found.error ?? "no answer"}`;
    }
    if (!found.env.recentEnough) {
      return `Party needs Python 3.12 or newer, and ${found.python.path} is Python ${found.env.python}. Select another Python for Party.`;
    }
    if (!found.env.party) {
      return `Party is not installed in ${found.python.path} (Python ${found.env.python}). Run "Mode: Set Up This Folder for Party", or install it with pip.`;
    }
    return undefined;
  }
}
