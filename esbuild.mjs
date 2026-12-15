// Bundles the extension into dist/extension.js, and the parts that do not
// need the editor into dist/core.js so that the tests can run them on Node.
import { build } from "esbuild";

const common = { bundle: true, platform: "node", target: "node20", format: "cjs", sourcemap: true, logLevel: "info" };
await build({ ...common, entryPoints: ["src/core.ts"], outfile: "dist/core.js" });
if (!process.argv.includes("--core")) {
  await build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.js", external: ["vscode"] });
}
