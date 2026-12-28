import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  capToolResultContent,
  prepareToolMessagesForCall,
  pruneToolMessages,
  resolveToolOutputPolicy,
  shouldCompactContext,
  type ToolMessageLike,
} from "./context-policy.js";

describe("shared context policy (stage 3)", () => {
  it("caps oversized tool output by bytes and lines", () => {
    const policy = resolveToolOutputPolicy({ GRIHA_TOOL_RESULT_MAX_BYTES: "300", GRIHA_TOOL_RESULT_MAX_LINES: "5" } as NodeJS.ProcessEnv);
    const capped = capToolResultContent("line\n".repeat(1000), policy);
    assert.equal(capped.truncated, true);
    assert.ok(capped.keptBytes <= 300 || capped.keptBytes < capped.originalBytes);
    assert.match(capped.content, /truncated/);
  });

  it("keeps the latest tool results full and prunes older ones while preserving tool_call_id", () => {
    const messages: ToolMessageLike[] = [
      { role: "user", content: "go" },
      { role: "tool", tool_call_id: "t1", name: "http_request", content: "x".repeat(4000) },
      { role: "assistant", content: "" },
      { role: "tool", tool_call_id: "t2", name: "task_list", content: '{"ok":true,"note":"fresh"}' },
    ];
    const policy = { maxBytes: 24_000, maxLines: 200, keepRecentToolResults: 1, oldResultMaxChars: 120 };
    const result = pruneToolMessages(messages, policy);
    assert.equal(result.prunedCount, 1);
    assert.equal(result.messages[1]?.tool_call_id, "t1");
    assert.match(result.messages[1]?.content ?? "", /pruned tool output: 4000 bytes/);
    assert.equal(result.messages[3]?.content, '{"ok":true,"note":"fresh"}');
    assert.ok(result.savedBytes > 3000);
    assert.equal(result.messages[0]?.content, "go");
  });

  it("keeps tool messages byte-identical when cache-friendly pruning is enabled", () => {
    const messages: ToolMessageLike[] = [
      { role: "user", content: "go" },
      { role: "tool", tool_call_id: "t1", name: "http_request", content: "x".repeat(4000) },
      { role: "tool", tool_call_id: "t2", name: "task_list", content: "{\"ok\":true}" },
      { role: "tool", tool_call_id: "t3", name: "task_list", content: "{\"ok\":true}" },
    ];
    const policy = { maxBytes: 24_000, maxLines: 200, keepRecentToolResults: 1, oldResultMaxChars: 120 };
    const cacheFriendly = prepareToolMessagesForCall(messages, policy, { cacheFriendly: true });
    assert.equal(cacheFriendly.prunedCount, 0);
    assert.deepEqual(cacheFriendly.messages, messages, "active append-only turn must not rewrite older tool results");
    const legacy = prepareToolMessagesForCall(messages, policy, { cacheFriendly: false });
    assert.ok(legacy.prunedCount >= 1, "legacy mode still prunes older tool results");
  });

  it("does not prune when within keepRecentToolResults", () => {
    const messages: ToolMessageLike[] = [
      { role: "tool", content: "a" },
      { role: "tool", content: "b" },
    ];
    const result = pruneToolMessages(messages, { maxBytes: 1000, maxLines: 10, keepRecentToolResults: 2, oldResultMaxChars: 100 });
    assert.equal(result.prunedCount, 0);
    assert.deepEqual(result.messages, messages);
  });

  it("computes compaction level from ratio and guards cooldown/minTurns", () => {
    assert.equal(shouldCompactContext({ usedTokens: 100, budgetTokens: 1000, turnCount: 1 }, 100_000, undefined).level, "none");
    assert.equal(shouldCompactContext({ usedTokens: 500, budgetTokens: 1000, turnCount: 4 }, 100_000, undefined).level, "agent");
    assert.equal(shouldCompactContext({ usedTokens: 900, budgetTokens: 1000, turnCount: 4 }, 100_000, undefined).level, "gateway");
    assert.equal(shouldCompactContext({ usedTokens: 900, budgetTokens: 1000, turnCount: 4 }, 100_000, 99_000).level, "none");
  });
});
