import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan, type DecisionInput } from "./index.js";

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

describe("W2-02 COF-01: coffee intent must not fall into chat", () => {
  it("routes plain coffee phrases to agent mode with coffee tools", () => {
    for (const phrase of ["Покажи кофейню", "Что по кофейне?", "Покажи точки 6.7 Coffee", "Сколько смен у бариста"]) {
      const plan = buildDecisionPlan(input(phrase));
      assert.equal(plan.intent.domain, "chat", phrase);
      assert.equal(plan.mode, "agent", phrase);
      assert.ok(plan.allowedTools.includes("coffee_timesheet_periods"), `${phrase}: ${plan.allowedTools.join(",")}`);
      assert.ok(plan.allowedTools.includes("coffee_sales_sellers"), `${phrase}: ${plan.allowedTools.join(",")}`);
    }
    const rating = buildDecisionPlan(input("Рейтинг продавцов кофейни"));
    assert.equal(rating.mode, "agent");
    assert.ok(rating.allowedTools.includes("coffee_sales_sellers"), rating.allowedTools.join(","));
  });

  it("keeps domain-routed coffee phrases unchanged", () => {
    const web = buildDecisionPlan(input("Собери сводку по кофейне"));
    assert.equal(web.intent.domain, "web");
    assert.deepEqual(web.allowedTools, ["http_request"]);

    const sales = buildDecisionPlan(input("Вытащи продажи за сегодня по кофейне"));
    assert.equal(sales.intent.domain, "finance");
    assert.ok(sales.allowedTools.includes("coffee_sales_sellers"));
    assert.ok(sales.allowedTools.includes("http_request"));

    const timesheet = buildDecisionPlan(input("Покажи табель кофейни за декабрь"));
    assert.equal(timesheet.intent.domain, "documents");
    assert.ok(timesheet.allowedTools.includes("coffee_timesheet_get"));
  });
});
