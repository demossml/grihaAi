import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CROSS_DB_ALLOWLIST, assertCrossDbFileAllowed, isCrossDbFileAllowed } from "./app/cross-db-policy.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      sourceFiles(full, out);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("cross-DB access policy (R-37 / ADR-001)", () => {
  it("allows only allowlisted foreign SQLite files and enforces readwrite exceptions", () => {
    assert.equal(isCrossDbFileAllowed("/data/secretary.sqlite"), false, "secretary.sqlite belongs to the API store and is not a cross-DB read");
    assert.equal(isCrossDbFileAllowed("/data/orchestration.sqlite"), true);
    assert.equal(isCrossDbFileAllowed("/data/orchestration.sqlite", "readonly"), true);
    assert.equal(isCrossDbFileAllowed("/data/orchestration.sqlite", "readwrite"), false, "readonly entries cannot be written");
    assert.equal(isCrossDbFileAllowed("/data/group-memory.sqlite", "readwrite"), true);
    assert.equal(isCrossDbFileAllowed("/data/traces.sqlite", "readwrite"), true);
    assert.equal(isCrossDbFileAllowed("/data/traces.sqlite", "readonly"), true);
    assert.equal(isCrossDbFileAllowed("/data/unknown.sqlite"), false);
    assert.throws(() => assertCrossDbFileAllowed("/data/unknown.sqlite"), /cross_db_forbidden/);
    assert.doesNotThrow(() => assertCrossDbFileAllowed("/data/providers.sqlite"));
    for (const entry of CROSS_DB_ALLOWLIST) {
      assert.ok(entry.purpose.length > 10, `${entry.file} must document its purpose`);
      assert.ok(entry.module.length > 0, `${entry.file} must name the module`);
    }
  });

  it("keeps every `new Database(` in the API inside allowlisted, policy-checked modules", () => {
    const apiRoot = path.resolve(HERE, "..");
    const dbOpenFiles = sourceFiles(apiRoot)
      .filter((file) => /\bnew Database\(/.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(apiRoot, file).replace(/\\/g, "/"))
      .sort();
    const allowed = ["src/app/observability/trace-reader.ts", "src/app/observability/trace-writer.ts", "src/control.ts", "src/mini-app/provider.ts", "src/settings.ts"];
    assert.deepEqual(dbOpenFiles, allowed, "add new cross-DB files to the ADR-001 allowlist or use the HTTP API instead");
    for (const file of dbOpenFiles) {
      const source = fs.readFileSync(path.join(apiRoot, file), "utf8");
      assert.ok(source.includes("assertCrossDbFileAllowed"), `${file} must call assertCrossDbFileAllowed before opening a foreign DB`);
    }
  });
});
