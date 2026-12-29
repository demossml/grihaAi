import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dynamicManifestEntriesFromDescriptors } from "./service.js";
import type { CliToolDescriptor } from "./types.js";

const descriptor: CliToolDescriptor = {
  toolName: "demo_cli_list",
  app: "demo",
  appDisplayName: "Demo",
  actionName: "list",
  description: "List demo items",
  parameters: { type: "object", properties: {} },
  risk: "low",
  write: false,
  requiresApproval: false,
  keywords: ["demo", "list"],
  manifestHash: "test-hash",
};

describe("W4-09 CON-04 cli tool channels", () => {
  it("exposes dynamic cli tools to telegram and pwa", () => {
    const entries = dynamicManifestEntriesFromDescriptors([descriptor]);
    assert.equal(entries.length, 1);
    assert.deepEqual([...(entries[0]?.channels ?? [])].sort(), ["pwa", "telegram"]);
    assert.equal(entries[0]?.name, "demo_cli_list");
    assert.deepEqual(entries[0]?.scopes, ["host:exec"]);
  });
});
