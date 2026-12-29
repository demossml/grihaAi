import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan, type DecisionInput } from "./index.js";

function input(text: string): DecisionInput {
  return {
    tenantId: "tenant-v4",
    userId: "user-v4",
    chatId: "chat-v4",
    sessionId: "session-v4",
    channel: "pwa",
    mode: "auto",
    text,
  };
}

describe("V4-28 / D25 skills intent wins over coffee in chat", () => {
  it("a CLI skill request for coffee still gets skill_create", () => {
    const plan = buildDecisionPlan(input("Сделай CLI-навык для кофейни"));
    assert.equal(plan.intent.domain, "chat");
    assert.equal(plan.mode, "agent");
    assert.ok(plan.allowedTools.includes("skill_create"), plan.allowedTools.join(","));
  });

  it("ordinary coffee phrases still get coffee tools", () => {
    for (const phrase of ["Покажи кофейню", "Сколько продаж кофейни за месяц"]) {
      const plan = buildDecisionPlan(input(phrase));
      assert.ok(plan.allowedTools.includes("coffee_sales_sellers"), `${phrase}: ${plan.allowedTools.join(",")}`);
    }
  });
});
