import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TOOL_MANIFEST, FORBIDDEN_MODEL_TOOLS, isForbiddenModelTool } from "./index.js";

const workerSource = fs.readFileSync(
  fileURLToPath(new URL("../../../apps/api/src/app/turns/worker.ts", import.meta.url)),
  "utf8",
);
const toolsStart = workerSource.indexOf("const TOOLS");
const toolsEnd = workerSource.indexOf("const PWA_TOOLS", toolsStart);
if (toolsStart < 0 || toolsEnd <= toolsStart) throw new Error("Could not locate PWA TOOLS in worker.ts");
const PWA_WORKER_TOOLS = new Set(
  [...workerSource.slice(toolsStart, toolsEnd).matchAll(/name:\s*"([a-z_]+)"/g)].map((match) => match[1]!),
);
assert.ok(PWA_WORKER_TOOLS.size > 0, "PWA worker tool list must not be empty");

describe("DEFAULT_TOOL_MANIFEST honesty", () => {
  it("has unique tool names", () => {
    const names = DEFAULT_TOOL_MANIFEST.map((entry) => entry.name);
    assert.equal(names.length, new Set(names).size, `duplicate names: ${names.filter((n, i) => names.indexOf(n) !== i).join(",")}`);
  });

  it("tags pwa only for tools that exist in the PWA worker", () => {
    const liars = DEFAULT_TOOL_MANIFEST.filter(
      (entry) => entry.channels.includes("pwa") && !PWA_WORKER_TOOLS.has(entry.name),
    ).map((entry) => entry.name);
    assert.deepEqual(liars, [], `manifest channels includes pwa without worker handler: ${liars.join(", ")}`);
  });

  it("does not put forbidden model tools in the public manifest as callable aliases", () => {
    for (const entry of DEFAULT_TOOL_MANIFEST) {
      assert.equal(isForbiddenModelTool(entry.name), false, entry.name);
      for (const alias of entry.aliases ?? []) {
        assert.equal(FORBIDDEN_MODEL_TOOLS.has(alias), false, `alias ${alias}`);
      }
    }
  });

  it("keeps known dual-impl aliases documented (secretary_record_expense still listed until handlers converge)", () => {
    const expense = DEFAULT_TOOL_MANIFEST.find((entry) => entry.name === "expense_add");
    assert.ok(expense);
    assert.ok((expense.aliases ?? []).includes("secretary_record_expense"));
  });
});
