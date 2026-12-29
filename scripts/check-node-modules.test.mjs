import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { missingDependencies } from "./check-node-modules.mjs";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-deps-"));
  fs.mkdirSync(path.join(root, "packages", "tgcli"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "root", private: true, devDependencies: { eslint: "^10.0.0" } }));
  fs.writeFileSync(
    path.join(root, "packages", "tgcli", "package.json"),
    JSON.stringify({ name: "@griha/tgcli", dependencies: { teleproto: "^1.237.0" } }),
  );
  return root;
}

describe("node_modules drift guard (BL-01)", () => {
  it("reports declared dependencies that are absent from node_modules", () => {
    const root = fixture();
    try {
      assert.deepEqual(missingDependencies(root), [
        { packageName: "root", dependency: "eslint" },
        { packageName: "@griha/tgcli", dependency: "teleproto" },
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("stays quiet when every declared dependency is installed", () => {
    const root = fixture();
    try {
      fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
      fs.mkdirSync(path.join(root, "node_modules", "eslint"), { recursive: true });
      fs.mkdirSync(path.join(root, "node_modules", "teleproto"), { recursive: true });
      assert.deepEqual(missingDependencies(root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("handles scoped packages", () => {
    const root = fixture();
    try {
      fs.writeFileSync(
        path.join(root, "packages", "tgcli", "package.json"),
        JSON.stringify({ name: "@griha/tgcli", dependencies: { "@scope/pkg": "^1.0.0" } }),
      );
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "root", private: true }));
      assert.deepEqual(missingDependencies(root), [{ packageName: "@griha/tgcli", dependency: "@scope/pkg" }]);
      fs.mkdirSync(path.join(root, "node_modules", "@scope", "pkg"), { recursive: true });
      assert.deepEqual(missingDependencies(root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
