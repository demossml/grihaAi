import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.resolve(root, "../../packages/client-runtime/dist/index.js");
const outfile = path.join(root, "dist", "griha-runtime.js");

await build({
  entryPoints: [entry],
  bundle: true,
  format: "iife",
  globalName: "GrihaRuntime",
  platform: "browser",
  target: "es2022",
  outfile,
  logLevel: "silent",
});
