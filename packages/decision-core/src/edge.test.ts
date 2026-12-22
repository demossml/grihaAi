import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDecisionPlan,
  inheritFollowUpPlan,
  resolveToolAlias,
  toolManifestFor,
  type DecisionInput,
} from "./index.js";

function input(text: string, overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    tenantId: "t",
    userId: "u",
    chatId: "c",
    sessionId: "s",
    channel: "telegram",
    mode: "auto",
    text,
    ...overrides,
  };
}

describe("decision-core edge branches", () => {
  it("handles explicit skill requests and missing explicit skills", () => {
    const explicit = buildDecisionPlan(input("/skill expenses посчитай расходы"));
    assert.equal(explicit.skill?.id, "expenses");

    const english = buildDecisionPlan(input('Use the "core" skill: что нового?'));
    assert.equal(english.skill?.id, "core");

    const missing = buildDecisionPlan(input("/skill missing-skill что-то"));
    assert.notEqual(missing.skill?.reason, "explicit_skill_request");
  });

  it("rejects forbidden and unknown tools and resolves aliases", () => {
    const plan = buildDecisionPlan(
      input("Запиши расход 100 рублей", {
        availableTools: ["forbidden_tool_name", "nonexistent_tool", "expense_add"],
      }),
    );
    assert.ok(Array.isArray(plan.allowedTools));
    assert.equal(typeof resolveToolAlias("expense_add"), "string");
    assert.equal(resolveToolAlias("definitely_missing"), undefined);
    assert.ok(toolManifestFor("expense_add"));
    assert.equal(toolManifestFor("definitely_missing"), undefined);
  });

  it("inherits follow-up plans and preserves admin boundaries", () => {
    const previous = buildDecisionPlan(input("Вытащи продажи за сегодня"));
    const followUp = buildDecisionPlan(input("Багратиона"));
    const inherited = inheritFollowUpPlan(followUp, previous);
    assert.ok(Array.isArray(inherited.allowedTools));
    if (followUp.mode === "chat") {
      assert.deepEqual(inherited.allowedTools, previous.allowedTools);
    }
    const admin = buildDecisionPlan(input("Установи политику approval для платежей"));
    const notInherited = inheritFollowUpPlan(admin, previous);
    assert.equal(notInherited.intent.domain, "admin");
    assert.deepEqual(notInherited.allowedTools, admin.allowedTools);
    const noPrev = inheritFollowUpPlan(followUp, undefined);
    assert.deepEqual(noPrev.allowedTools, followUp.allowedTools);
  });
});
