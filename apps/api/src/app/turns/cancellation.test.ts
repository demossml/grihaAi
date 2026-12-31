import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CancelRegistry } from "./cancellation.js";

describe("CancelRegistry", () => {
  it("aborts the active controller and reports latency/stage", () => {
    const registry = new CancelRegistry();
    const controller = new AbortController();
    registry.register("t1", controller, "provider_stream");
    const outcome = registry.cancel("t1", "user");
    assert.ok(outcome);
    assert.equal(outcome.propagated, true);
    assert.equal(outcome.stage, "provider_stream");
    assert.ok(outcome.latencyMs >= 0 && outcome.latencyMs < 50);
    assert.equal(controller.signal.aborted, true);
  });

  it("returns null and counts late cancels when step is not active", () => {
    const registry = new CancelRegistry();
    assert.equal(registry.cancel("missing"), null);
    assert.equal(registry.stats().lateCancels, 1);
  });

  it("tracks stage changes and unregister", () => {
    const registry = new CancelRegistry();
    const controller = new AbortController();
    registry.register("t1", controller);
    registry.setStage("t1", "tool");
    assert.equal(registry.has("t1"), true);
    const outcome = registry.cancel("t1");
    assert.equal(outcome?.stage, "tool");
    registry.unregister("t1");
    assert.equal(registry.has("t1"), false);
    assert.equal(registry.stats().active, 0);
  });

  it("cancel is idempotent on an already aborted controller", () => {
    const registry = new CancelRegistry();
    const controller = new AbortController();
    controller.abort();
    registry.register("t1", controller, "between_steps");
    const outcome = registry.cancel("t1");
    assert.equal(outcome?.propagated, true);
  });
});
