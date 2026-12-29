import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionPlan, resolveToolPacks, TOOL_PACKS, toolManifestFor, type DecisionInput } from "./index.js";

function input(text: string, overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    tenantId: "t1",
    userId: "u1",
    chatId: "c1",
    sessionId: "s1",
    channel: "telegram",
    mode: "auto",
    text,
    ...overrides,
  };
}

describe("DecisionCore tool packs", () => {
  it("keeps every pack tool in the manifest and pack ids unique", () => {
    const ids = TOOL_PACKS.map((pack) => pack.id);
    assert.equal(ids.length, new Set(ids).size);
    for (const pack of TOOL_PACKS) {
      for (const tool of pack.tools) assert.ok(toolManifestFor(tool), `${pack.id} references unknown tool ${tool}`);
    }
  });

  it("selects explicit packs and reports them in the plan", () => {
    assert.deepEqual(resolveToolPacks("finance", "expense.record").map((pack) => pack.id), ["finance.expense.record"]);
    assert.deepEqual(resolveToolPacks("finance", "invoice.create").map((pack) => pack.id), ["finance.invoice.create"]);
    const record = buildDecisionPlan(input("Запиши расход 450 рублей на кофе"));
    assert.deepEqual(record.toolPacks, ["finance.expense.record"]);
    assert.deepEqual(record.allowedTools, ["expense_add"]);
    const pay = buildDecisionPlan(input("Оплати счёт invoice-1"));
    assert.deepEqual(pay.toolPacks, ["finance.invoice.pay"]);
    assert.deepEqual(pay.allowedTools, ["invoice_set_status", "invoice_list"]);
  });

  it("does not promise Telegram-only tools to PWA", () => {
    // W4-12 (TLS-03): ghost packs (documents.report, calendar.add) were removed —
    // no unavailable tool is promised and no rejected ghost entry is reported.
    const pwaDocument = buildDecisionPlan(input("Найди документ по аренде", { channel: "pwa" }));
    assert.equal(pwaDocument.intent.domain, "documents");
    assert.deepEqual(pwaDocument.toolPacks, []);
    assert.deepEqual(pwaDocument.allowedTools, []);
    assert.equal(pwaDocument.trace.rejectedTools.includes("generate_expense_report"), false);
    const pwaCalendar = buildDecisionPlan(input("Добавь встречу завтра в 15:00", { channel: "pwa" }));
    assert.deepEqual(pwaCalendar.allowedTools, []);
    assert.equal(pwaCalendar.trace.rejectedTools.includes("event_add"), false);
  });

  it("resolves PWA pack tools against real handlers and aliases", () => {
    const plan = buildDecisionPlan(input("Запиши расход 100 рублей", {
      channel: "pwa",
      availableTools: ["expense_add", "secretary_record_expense"],
    }));
    assert.deepEqual(plan.allowedTools, ["expense_add"]);
    const aliased = buildDecisionPlan(input("Запиши расход 100 рублей", {
      channel: "telegram",
      availableTools: ["secretary_record_expense"],
    }));
    assert.deepEqual(aliased.allowedTools, ["secretary_record_expense"]);
  });

  it("adds the cross-domain web pack only on an HTTP signal", () => {
    const plan = buildDecisionPlan(input("Настрой политику approval для платежей, проверь https://example.com/health"));
    assert.ok(plan.toolPacks.includes("web.cross_domain"));
    assert.ok(plan.allowedTools.includes("http_request"));
    const plain = buildDecisionPlan(input("Проверь список задач"));
    assert.equal(plain.toolPacks.includes("web.cross_domain"), false);
  });
});
