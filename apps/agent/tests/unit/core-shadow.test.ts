import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan } from "@griha/decision-core";
import { buildCoreShadowRecord, isCoreShadowEnabled } from "../../.pi/extensions/telegram-bot/core-shadow.js";
import { clearSessionDecisionPlan, setSessionDecisionPlan } from "../../src/runtime/decision/plan-registry.js";

describe("Telegram core shadow mode", () => {
  it("is opt-in only via GRIHA_TG_CORE=shadow", () => {
    assert.equal(isCoreShadowEnabled({}), false);
    assert.equal(isCoreShadowEnabled({ GRIHA_TG_CORE: "off" }), false);
    assert.equal(isCoreShadowEnabled({ GRIHA_TG_CORE: "shadow" }), true);
  });

  it("builds the canonical DecisionPlan and keeps legacy routing alongside", () => {
    const record = buildCoreShadowRecord(
      {
        sessionId: "s-shadow",
        chatId: "42",
        userId: "7",
        text: "рейтинг продавцов по продажам за месяц",
        isGroupChat: false,
      },
      { role: "main", complexity: "complex", kind: "general", initialMaxTokens: 600 },
    );
    assert.ok(record.planId.length > 0);
    assert.ok(record.domain.length > 0);
    assert.ok(record.action.length > 0);
    assert.ok(record.allowedTools.includes("coffee_sales_sellers"));
    assert.equal(record.requiresTools, true);
    assert.deepEqual(record.missingAllowedTools, record.allowedTools);
    assert.equal(record.plannedToolsAvailable, false);
    assert.equal(record.legacy.role, "main");
    assert.equal(record.legacy.initialMaxTokens, 600);
  });

  it("inherits the previous turn tool allowlist for short follow-ups", () => {
    const sessionId = "s-shadow-followup";
    const previous = buildDecisionPlan({
      tenantId: "42",
      userId: "7",
      chatId: "42",
      sessionId,
      channel: "telegram",
      mode: "auto",
      text: "Вытащи продажи за сегодня по кофейне",
      now: new Date().toISOString(),
    });
    setSessionDecisionPlan(sessionId, previous);
    try {
      const record = buildCoreShadowRecord(
        { sessionId, chatId: "42", userId: "7", text: "Багратиона", isGroupChat: false },
        {},
      );
      assert.deepEqual(record.allowedTools, previous.allowedTools);
      assert.ok(record.allowedTools.includes("http_request"));
    } finally {
      clearSessionDecisionPlan(sessionId);
    }
  });
});
