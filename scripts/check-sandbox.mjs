#!/usr/bin/env node
// CLI-03: does this runtime have a working sandbox backend?
// Usage: node scripts/check-sandbox.mjs [--image <ref>] [--json]
// Exit: 0 — ok / SKIPPED, 2 — backend missing or not functional.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BWRAP_PROBE = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-pid", "--die-with-parent", "/bin/true"];

function which(binary) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, binary);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      /* keep scanning */
    }
  }
  return null;
}

function probeBwrap() {
  const binary = which("bwrap");
  if (!binary) return { present: false, functional: false, reason: "bwrap not found on PATH" };
  const run = spawnSync(binary, BWRAP_PROBE, { encoding: "utf8", timeout: 10_000 });
  if (run.status === 0) return { present: true, functional: true };
  return { present: true, functional: false, reason: (run.stderr || run.error?.message || "bwrap probe failed").trim().split("\n")[0] };
}

function report() {
  const bwrap = probeBwrap();
  const backend = process.platform === "linux" && bwrap.functional ? "bwrap" : null;
  return {
    status: backend ? "ok" : "missing",
    platform: process.platform,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    backend,
    bwrap,
    ...(backend ? {} : { reason: bwrap.reason ?? "no sandbox backend available in this runtime" }),
  };
}

const args = process.argv.slice(2);
const imageIndex = args.indexOf("--image");
const image = imageIndex >= 0 ? args[imageIndex + 1] : undefined;

if (image) {
  const runtime = which("podman") ? "podman" : which("docker") ? "docker" : null;
  if (!runtime) {
    console.log(JSON.stringify({ status: "SKIPPED", reason: "no container runtime (podman/docker) on PATH; image probe skipped", image }, null, 2));
    process.exit(0);
  }
  const run = spawnSync(runtime, ["run", "--rm", "--entrypoint", "node", image, "/app/scripts/check-sandbox.mjs"], { encoding: "utf8", timeout: 120_000 });
  let inner;
  try {
    inner = JSON.parse(run.stdout.slice(run.stdout.indexOf("{"), run.stdout.lastIndexOf("}") + 1));
  } catch {
    console.log(JSON.stringify({ status: "missing", image, runtime, reason: (run.stderr || "image probe produced no JSON").trim().split("\n")[0] }, null, 2));
    process.exit(2);
  }
  console.log(JSON.stringify({ ...inner, image, runtime }, null, 2));
  process.exit(inner.status === "ok" ? 0 : 2);
}

const result = report();
console.log(JSON.stringify(result, null, 2));
process.exit(result.status === "ok" ? 0 : 2);
