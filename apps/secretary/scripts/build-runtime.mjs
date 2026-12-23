import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clientRuntimeEntry = path.resolve(root, "../../packages/client-runtime/dist/index.js");
const widgetsEntry = path.join(root, "src", "widgets-renderer.ts");

await build({
  entryPoints: [clientRuntimeEntry],
  bundle: true,
  format: "iife",
  globalName: "GrihaRuntime",
  platform: "browser",
  target: "es2022",
  outfile: path.join(root, "dist", "griha-runtime.js"),
  logLevel: "silent",
});

await build({
  entryPoints: [widgetsEntry],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: path.join(root, "dist", "griha-widgets.js"),
  logLevel: "silent",
});
