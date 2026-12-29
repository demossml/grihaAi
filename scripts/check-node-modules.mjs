#!/usr/bin/env node
// BL-01: fail fast with an actionable message when node_modules drifted from package-lock.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WORKSPACE_GROUPS = ["apps", "packages"];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Root + every workspace manifest from apps/* and packages/*, with its directory. */
export function workspacePackages(root) {
  const packages = [{ dir: root, manifest: readJson(path.join(root, "package.json")) }];
  for (const group of WORKSPACE_GROUPS) {
    const dir = path.join(root, group);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const packageDir = path.join(dir, entry.name);
      const manifestPath = path.join(packageDir, "package.json");
      if (fs.existsSync(manifestPath)) packages.push({ dir: packageDir, manifest: readJson(manifestPath) });
    }
  }
  return packages;
}

/** Declared dependencies (deps + devDeps) that are absent from both hoisted and nested node_modules. */
export function missingDependencies(root) {
  const missing = [];
  for (const { dir, manifest } of workspacePackages(root)) {
    const deps = { ...(manifest.dependencies ?? {}), ...(manifest.devDependencies ?? {}) };
    for (const name of Object.keys(deps)) {
      const parts = name.split("/");
      const candidates = [
        path.join(root, "node_modules", ...parts),
        path.join(dir, "node_modules", ...parts),
      ];
      if (candidates.some((candidate) => fs.existsSync(candidate))) continue;
      missing.push({ packageName: manifest.name ?? "root", dependency: name });
    }
  }
  return missing;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const missing = missingDependencies(root);
  if (missing.length > 0) {
    console.error("node_modules is out of sync with package-lock.json (BL-01). Missing packages:");
    for (const item of missing) console.error(`  - ${item.dependency} (required by ${item.packageName})`);
    console.error("Run: npm ci");
    process.exit(1);
  }
}
