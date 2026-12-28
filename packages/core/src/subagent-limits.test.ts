import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SubagentLimitManager } from "./delegation.js";

describe("SubagentLimitManager", () => {
  it("enforces independent iteration, tool-call, token and timeout limits", () => {
    let now = 10_000;
    const manager = new SubagentLimitManager(
      { maxIterations: 2, maxToolCalls: 1, maxTokens: 100, maxOutputTokens: 50, timeoutMs: 5_000 },
      () => now,
    );
    assert.equal(manager.beginIteration().allowed, true);
    assert.equal(manager.beginIteration().allowed, true);
    assert.deepEqual(manager.beginIteration(), { allowed: false, reason: "subagent_iteration_limit_exceeded" });

    const toolManager = new SubagentLimitManager({ maxToolCalls: 1 }, () => now);
    assert.equal(toolManager.beginToolCall("web_search").allowed, true);
    assert.deepEqual(toolManager.beginToolCall("web_search"), { allowed: false, reason: "subagent_tool_limit_exceeded" });

    const tokenManager = new SubagentLimitManager({ maxTokens: 100 }, () => now);
    assert.equal(tokenManager.recordProviderUsage({ inputTokens: 40, outputTokens: 30 }).allowed, true);
    assert.deepEqual(tokenManager.recordProviderUsage({ inputTokens: 20, outputTokens: 10 }), {
      allowed: false,
      reason: "subagent_token_budget_exceeded",
    });

    const timeoutManager = new SubagentLimitManager({ timeoutMs: 1_000 }, () => now);
    now += 1_001;
    assert.deepEqual(timeoutManager.beginIteration(), { allowed: false, reason: "subagent_timeout" });
    assert.equal(timeoutManager.remainingTimeoutMs(), 0);
  });

  it("persists usage snapshots per manager instance", () => {
    const manager = new SubagentLimitManager({ maxIterations: 3, maxToolCalls: 2, maxTokens: 500 }, () => 1_000);
    manager.beginIteration();
    manager.beginToolCall("http_request");
    manager.recordProviderUsage({ inputTokens: 80, outputTokens: 20, costUsd: 0.01 });
    const snapshot = manager.snapshot();
    assert.equal(snapshot.usage.iterations, 1);
    assert.equal(snapshot.usage.toolCalls, 1);
    assert.equal(snapshot.usage.inputTokens, 80);
    assert.equal(snapshot.usage.outputTokens, 20);
    assert.equal(snapshot.remaining.iterations, 2);
    assert.equal(snapshot.remaining.toolCalls, 1);
    assert.equal(snapshot.remaining.tokens, 400);
    assert.equal(snapshot.stopReason, null);
  });
});
