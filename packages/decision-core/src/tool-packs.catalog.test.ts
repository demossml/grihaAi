import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getToolCatalogEntry } from "@griha/tool-catalog";
import { TOOL_PACKS } from "./tool-packs.js";

describe("W4-12 TLS-03 tool packs reference real catalog tools", () => {
  it("every TOOL_PACKS tool exists in TOOL_CATALOG", () => {
    const missing = TOOL_PACKS.flatMap((pack) =>
      pack.tools.filter((tool) => !getToolCatalogEntry(tool)).map((tool) => `${pack.id}:${tool}`),
    );
    assert.deepEqual(missing, []);
  });
});
