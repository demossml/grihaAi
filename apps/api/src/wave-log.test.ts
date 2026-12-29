import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-45 v3.1 wave-log tests column", () => {
  it("has no empty Tests column and records the rule", () => {
    const text = fs.readFileSync(path.join(ROOT, "docs/WAVE-LOG-GRIHA-FIX-v3.1.md"), "utf8");
    const rows = text.split("\n").filter((line) => line.startsWith("| W"));
    assert.ok(rows.length >= 119);
    for (const row of rows) {
      const cols = row.split("|");
      const task = cols[1]?.trim() ?? "";
      const tests = cols[4]?.trim() ?? "";
      assert.notEqual(tests, "—", `${task}: tests column must not be empty`);
      assert.ok(tests.length > 0, `${task}: tests column must be filled`);
    }
    assert.match(text, /Колонка «Тесты» обязательна/);
  });
});
