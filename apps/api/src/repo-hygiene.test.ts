import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("W7-37/W7-38 repository hygiene", () => {
  it("every tracked packages/* directory has a package.json and the embeddings orphan is gone", () => {
    const packagesDir = path.join(ROOT, "packages");
    const tracked = execFileSync("git", ["ls-files", "packages"], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const dirs = [...new Set(tracked.map((file) => file.split("/")[1]).filter((name): name is string => Boolean(name)))];
    assert.ok(dirs.length > 0, "git ls-files must enumerate packages");
    for (const dir of dirs) {
      assert.equal(
        fs.existsSync(path.join(packagesDir, dir, "package.json")),
        true,
        `packages/${dir} is missing package.json`,
      );
    }
    assert.equal(fs.existsSync(path.join(packagesDir, "embeddings")), false);
  });

  it("ignores untracked temporary directories in packages/", () => {
    const probe = path.join(ROOT, "packages", `__untracked_probe_${process.pid}`);
    fs.mkdirSync(probe, { recursive: true });
    try {
      const tracked = execFileSync("git", ["ls-files", "packages"], { cwd: ROOT, encoding: "utf8" }).split("\n");
      assert.equal(tracked.some((line) => line.startsWith(`packages/${path.basename(probe)}/`)), false);
    } finally {
      fs.rmSync(probe, { recursive: true, force: true });
    }
  });

  it("declares a single npm/Node baseline shared with CI", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      packageManager?: string;
      engines?: { node?: string };
    };
    assert.match(pkg.packageManager ?? "", /^npm@\d+\.\d+\.\d+$/);
    const match = /^>=(\d+)$/.exec(pkg.engines?.node ?? "");
    assert.ok(match, `engines.node must be >=<major>, got ${pkg.engines?.node}`);
    const major = match[1]!;
    const ci = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const versions = [...ci.matchAll(/node-version:\s*(\d+)/g)].map((m) => m[1]!);
    assert.ok(versions.length >= 2, "expected node-version in both CI jobs");
    for (const version of versions) assert.equal(version, major, `CI node-version ${version} != engines.node >=${major}`);
    const npmVersion = /^npm@(\d+\.\d+\.\d+)$/.exec(pkg.packageManager ?? "")?.[1];
    assert.ok(npmVersion, "packageManager must pin an exact npm version");
    const npmInstalls = [...ci.matchAll(/npm install -g npm@(\d+\.\d+\.\d+)/g)].map((m) => m[1]!);
    assert.ok(npmInstalls.length >= 2, "both CI jobs must activate the declared npm version");
    for (const installed of npmInstalls) assert.equal(installed, npmVersion, `CI installs npm@${installed}, packageManager is npm@${npmVersion}`);
  });
});
