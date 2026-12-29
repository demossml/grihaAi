import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateCliSkillPackage, writeCliSkillPackage } from "./cli-skills.js";

describe("W2-03 CLI-02: self-test fixture tolerance", () => {
  it("treats a missing fixture as a warning during self-test", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-fixture-"));
    try {
      const pkg = generateCliSkillPackage({
        name: "w2-fixture-api",
        displayName: "W2 Fixture API",
        baseUrl: "https://api.example.com",
        secretRef: "secret:W2_KEY",
        operations: [
          { id: "get_items", method: "GET", path: "/items" },
          { id: "get_other", method: "GET", path: "/other" },
        ],
        calls: [
          { method: "GET", url: "https://api.example.com/items", status: 200, responseBody: { items: [] } },
        ],
      });
      writeCliSkillPackage(dir, pkg);
      const out = execFileSync(process.execPath, [path.join(dir, pkg.manifest.runtime.entrypoint), "--self-test"], { encoding: "utf8" });
      const parsed = JSON.parse(out) as { ok: boolean; warnings?: string[]; errors?: string[] };
      assert.equal(parsed.ok, true, out);
      assert.ok((parsed.warnings ?? []).includes("get_other:fixture_missing"), out);
      assert.deepEqual(parsed.errors ?? [], []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
