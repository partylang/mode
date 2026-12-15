// Packages the VS Code extension: party-mode-<version>.vsix, in this folder.
// The extension's files (the "files" list in package.json) are copied to an
// empty folder and packaged there. vsce walks every file under the folder it
// packages before it ignores any, and app/src-tauri/target alone holds
// hundreds of thousands, so packaging in place does not finish.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const stage = mkdtempSync(join(tmpdir(), "party-mode-vsix-"));
try {
  for (const file of ["package.json", "EXTENSION.md", ...manifest.files]) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    cpSync(join(root, file), join(stage, file));
  }
  const out = join(root, `${manifest.name}-${manifest.version}.vsix`);
  const done = spawnSync(join(root, "node_modules", ".bin", "vsce"), ["package", "--no-dependencies", "--readme-path", "EXTENSION.md", "--out", out], { cwd: stage, stdio: ["ignore", "inherit", "inherit"] });
  process.exitCode = done.status ?? 1;
} finally {
  rmSync(stage, { recursive: true, force: true });
}
