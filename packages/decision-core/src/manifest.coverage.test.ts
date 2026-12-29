import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toolManifestFor } from "./index.js";
import { TOOL_CATALOG } from "@griha/tool-catalog";

describe("DEFAULT_TOOL_MANIFEST covers TOOL_CATALOG", () => {
  it("has a manifest entry for every catalog tool", () => {
    const missing = TOOL_CATALOG
      .map((entry) => entry.name)
      .filter((name) => toolManifestFor(name) === undefined);
    assert.deepEqual(missing, [], `tools without a manifest entry: ${missing.join(", ")}`);
  });

  it("keeps manifest risk in sync with the catalog", () => {
    const drift = TOOL_CATALOG
      .map((entry) => ({ entry, manifest: toolManifestFor(entry.name) }))
      .filter(({ entry, manifest }) => manifest !== undefined && manifest.risk !== entry.risk)
      .map(({ entry, manifest }) => `${entry.name}: manifest=${manifest?.risk} catalog=${entry.risk}`);
    assert.deepEqual(drift, [], `risk drift manifest↔catalog: ${drift.join("; ")}`);
  });
});
