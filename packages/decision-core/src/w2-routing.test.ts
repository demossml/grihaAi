import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TOOL_MANIFEST, SKILL_TOOL_NAMES, buildDecisionPlan, type DecisionInput } from "./index.js";

function input(text: string, overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    tenantId: "tenant-w2",
    userId: "user-w2",
    chatId: "chat-w2",
    sessionId: "session-w2",
    channel: "pwa",
    mode: "auto",
    text,
    ...overrides,
  };
}

describe("W2-01 CLI-01: self-authored skills intent", () => {
  it("routes CLI skill phrases to agent mode with skill tools", () => {
    for (const phrase of [
      "У меня не работает CLI-приложение",
      "Создай CLI-навык для нашего сервиса заказов",
      "Не получается сделать cli-приложение",
    ]) {
      const plan = buildDecisionPlan(input(phrase));
      assert.equal(plan.intent.domain, "chat", phrase);
      assert.equal(plan.mode, "agent", phrase);
      assert.ok(plan.allowedTools.includes("skill_create"), `${phrase}: ${plan.allowedTools.join(",")}`);
      assert.ok(plan.allowedTools.includes("skill_list"), `${phrase}: ${plan.allowedTools.join(",")}`);
      assert.equal(plan.allowedTools.includes("skill_approve"), false, `${phrase}: ${plan.allowedTools.join(",")}`);
      assert.equal(plan.allowedTools.includes("skill_reject"), false, `${phrase}: ${plan.allowedTools.join(",")}`);
    }
  });

  it("never exposes approve/reject tools to the model", () => {
    // D7/D8: approval is a human action in PWA, never a model tool.
    const tools = [
      ...SKILL_TOOL_NAMES,
      ...DEFAULT_TOOL_MANIFEST.map((entry) => entry.name),
      ...buildDecisionPlan(input("Создай CLI-навык для нашего сервиса заказов")).allowedTools,
    ];
    assert.equal(tools.includes("skill_approve"), false);
    assert.equal(tools.includes("skill_reject"), false);
  });

  it("keeps plain small talk in chat mode without tools", () => {
    const plan = buildDecisionPlan(input("Привет, как дела?"));
    assert.equal(plan.mode, "chat");
    assert.deepEqual(plan.allowedTools, []);
  });
});
