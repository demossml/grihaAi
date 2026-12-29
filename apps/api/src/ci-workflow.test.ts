import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("V4-29 CI npm ci is script-isolated", () => {
  it("every npm ci in the workflow passes --ignore-scripts", () => {
    const ci = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const lines = ci.split("\n").filter((line) => /\bnpm ci\b/.test(line));
    assert.ok(lines.length >= 2);
    for (const line of lines) {
      assert.match(line, /npm ci\b.*--ignore-scripts/, `npm ci without --ignore-scripts: ${line.trim()}`);
    }
  });
});
