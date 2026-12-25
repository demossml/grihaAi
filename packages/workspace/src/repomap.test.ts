import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRepoMap } from "./repomap.js";

describe("workspace repo map", () => {
  it("ranks mentioned/chat files and respects token budget", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "griha-repomap-"));
    try {
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
      fs.writeFileSync(path.join(root, "src", "core.ts"), "export function coreFn() { return 1; }\nimport { helper } from './helper';\n");
      fs.writeFileSync(path.join(root, "src", "helper.ts"), "export const helper = 1;\n");
      fs.writeFileSync(path.join(root, "node_modules", "skip.ts"), "export const skip = 1;\n");
      const map = buildRepoMap({ root, budgetTokens: 20, mentioned: ["helper"], chatPaths: ["src/core.ts"] });
      assert.ok(map.files.some((file) => file.path === "src/core.ts"));
      assert.ok(!map.mapText.includes("node_modules"));
      assert.ok(map.mapText.includes("src/core.ts"));
      const small = buildRepoMap({ root, budgetTokens: 1 });
      assert.equal(small.truncated, true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
