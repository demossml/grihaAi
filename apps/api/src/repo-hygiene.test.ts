import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("W7-37/W7-38 repository hygiene", () => {
  it("every packages/* directory has a package.json and the embeddings orphan is gone", () => {
    const packagesDir = path.join(ROOT, "packages");
    const dirs = fs.readdirSync(packagesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    for (const dir of dirs) {
      assert.equal(
        fs.existsSync(path.join(packagesDir, dir.name, "package.json")),
        true,
        `packages/${dir.name} is missing package.json`,
      );
    }
    assert.equal(fs.existsSync(path.join(packagesDir, "embeddings")), false);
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
