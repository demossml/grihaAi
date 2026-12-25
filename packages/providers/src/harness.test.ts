import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveHarnessProfile, resolveModelSlot } from "./harness.js";

describe("model roles and harness profiles", () => {
  it("maps operations to model slots", () => {
    assert.equal(resolveModelSlot({ operation: "chat" }), "fast");
    assert.equal(resolveModelSlot({ operation: "agent" }), "main");
    assert.equal(resolveModelSlot({ operation: "plan" }), "architect");
    assert.equal(resolveModelSlot({ operation: "edit" }), "editor");
    assert.equal(resolveModelSlot({ operation: "summary" }), "weak");
    assert.equal(resolveModelSlot({ operation: "vision" }), "vision");
    assert.equal(resolveModelSlot({ operation: "chat", auxiliaryRouting: false }), "main");
  });

  it("resolves provider harness and prefers stored override", () => {
    assert.equal(resolveHarnessProfile({ providerKind: "deepseek", model: "deepseek-flash" }).cacheMode, "auto");
    assert.equal(resolveHarnessProfile({ providerKind: "anthropic", model: "claude" }).toolFormat, "anthropic");
    const stored = resolveHarnessProfile({
      providerKind: "deepseek",
      model: "deepseek-flash",
      stored: [{ id: "custom", providerKind: "deepseek", modelPattern: "deepseek-*", harness: "custom", promptProfile: "x", toolFormat: "openai", cacheMode: "breakpoints", version: 2 }],
    });
    assert.equal(stored.id, "custom");
    assert.equal(stored.cacheMode, "breakpoints");
  });
});
