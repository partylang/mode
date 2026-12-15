// Runs test/vscode/suite.js inside VS Code's extension host, on the VS Code
// that is installed, with a throwaway profile so nothing of the user's is touched.
//   node test/vscode/run.mjs [folder]      (default: examples/)
// VS Code refuses to run tests from the command line with the user's own profile while it is open.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const folder = resolve(process.argv[2] ?? join(root, "examples"));
const code = process.env.VSCODE_BINARY ?? "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
if (!existsSync(code)) {
  console.error(`VS Code was not found at ${code}. Set VSCODE_BINARY to its executable.`);
  process.exit(2);
}
const profile = mkdtempSync(join(tmpdir(), "party-mode-test-"));
const child = spawn(code, [
  folder,
  `--extensionDevelopmentPath=${root}`,
  `--extensionTestsPath=${join(root, "test", "vscode", "suite.js")}`,
  `--user-data-dir=${join(profile, "data")}`,
  `--extensions-dir=${join(profile, "extensions")}`,
  "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-updates",
], { stdio: "inherit", env: { ...process.env, PARTY_MODE_TEST_FOLDER: folder } });
const timer = setTimeout(() => { console.error("timed out after 3 minutes"); child.kill("SIGKILL"); }, 180_000);
child.on("exit", (status) => {
  clearTimeout(timer);
  rmSync(profile, { recursive: true, force: true });
  process.exit(status ?? 1);
});
