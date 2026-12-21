import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TOOL_MANIFEST, FORBIDDEN_MODEL_TOOLS, isForbiddenModelTool } from "./index.js";

/** Real tool names exposed by apps/api/src/app/turns/worker.ts TOOLS (keep in sync). */
const PWA_WORKER_TOOLS = new Set([
  "task_create",
  "task_list",
  "reminder_create",
  "memory_save",
  "memory_search",
  "calendar_list",
  "email_summary",
  "http_request",
  "expense_add",
  "expense_list",
  "finance_summary",
  "invoice_add",
  "invoice_list",
  "invoice_set_status",
  "cron_create",
  "cron_list",
  "reminder_list",
  "reminder_cancel",
]);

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
