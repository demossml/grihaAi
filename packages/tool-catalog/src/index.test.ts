import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TOOL_CATALOG, catalogDefinitions, getToolCatalogEntry, toToolDefinition } from "./index.js";

describe("tool catalog", () => {
  it("has unique names and valid definitions", () => {
    const names = TOOL_CATALOG.map((entry) => entry.name);
    assert.equal(names.length, new Set(names).size);
    for (const entry of TOOL_CATALOG) {
      const def = toToolDefinition(entry);
      assert.equal(def.type, "function");
      assert.equal(def.function.name, entry.name);
      assert.ok(def.function.description.length > 10, entry.name);
      assert.equal(def.function.parameters.type, "object", entry.name);
      assert.equal(getToolCatalogEntry(entry.name)?.name, entry.name);
    }
  });

  it("exposes web and Coffee PWA tools", () => {
    const pwa = new Set(TOOL_CATALOG.filter((entry) => entry.channels.includes("pwa")).map((entry) => entry.name));
    for (const name of [
      "http_request",
      "web_fetch",
      "web_search",
      "tgcli_status",
      "tgcli_auth_start",
      "tgcli_auth_code",
      "tgcli_auth_password",
      "tgcli_chats",
      "tgcli_messages",
      "tgcli_search",
      "tgcli_send",
      "coffee_sales_sellers",
      "coffee_timesheet_get",
      "coffee_timesheet_periods",
      "coffee_timesheet_status",
      "memory_save",
      "evolution_start_investigation",
    ]) {
      assert.equal(pwa.has(name), true, `missing PWA tool ${name}`);
    }
    assert.deepEqual(
      catalogDefinitions(["web_fetch", "web_search"]).map((def) => def.function.name),
      ["web_fetch", "web_search"],
    );
  });

  it("keeps web tools read-only and evolution owner-only", () => {
    for (const name of ["web_fetch", "web_search", "http_request"]) {
      const entry = getToolCatalogEntry(name);
      assert.equal(entry?.write, false, name);
      assert.equal(entry?.risk, "low", name);
    }
    assert.equal(getToolCatalogEntry("evolution_start_investigation")?.ownerOnly, true);
    assert.equal(getToolCatalogEntry("invoice_set_status")?.requiresApproval, true);
    assert.equal(getToolCatalogEntry("tgcli_send")?.requiresApproval, true);
    assert.equal(getToolCatalogEntry("tgcli_chats")?.risk, "low");
  });
});
