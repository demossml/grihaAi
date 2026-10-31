import { test } from "node:test";
import assert from "node:assert/strict";
import { tryRuleRoute } from "../../../src/runtime/routing/rule-route.js";

test("hasImage → vision", () => {
  const d = tryRuleRoute({ userText: "", hasImage: true });
  assert.ok(d);
  assert.equal(d.role, "vision");
  assert.equal(d.kind, "vision_ocr");
  assert.equal(d.source, "rule");
});

test("текст с «отчёт»/«расход» → report_dispatch flash", () => {
  const d = tryRuleRoute({ userText: "подведи итог расходов за неделю" });
  assert.ok(d);
  assert.equal(d.role, "flash");
  assert.equal(d.kind, "report_dispatch");
  assert.equal(d.complexity, "trivial");
});

test("short text ≤40 → flash trivial", () => {
  const d = tryRuleRoute({ userText: "привет" });
  assert.ok(d);
  assert.equal(d.role, "flash");
  assert.equal(d.kind, "chat_reply");
  assert.equal(d.complexity, "trivial");
});

test("«проанализируй» → main complex", () => {
  const d = tryRuleRoute({
    userText: "проанализируй пожалуйста динамику продаж за последний месяц подробно",
  });
  assert.ok(d);
  assert.equal(d.role, "main");
  assert.equal(d.complexity, "complex");
  assert.equal(d.kind, "analysis");
});

test("empty/unknown long text → tryRuleRoute null", () => {
  const d = tryRuleRoute({
    userText:
      "просто длинное сообщение без ключевых слов о погоде и планах на выходные в ближайшее время",
  });
  assert.equal(d, null);
});

test("«таблицу в Excel» не уходит в report_dispatch/PDF", () => {
  const d = tryRuleRoute({
    userText: "скинь таблицу в Excel с данными, которые мы собрали из нашей базы данных",
  });
  assert.ok(d);
  assert.equal(d.role, "main");
  assert.equal(d.kind, "tool_orchestration");
  assert.equal(d.reason, "explicit_non_pdf_format");
});

test("«сделай таблицу расходов в Excel» — Excel сильнее report-слов", () => {
  const d = tryRuleRoute({ userText: "сделай таблицу расходов в Excel" });
  assert.ok(d);
  assert.equal(d.kind, "tool_orchestration");
  assert.notEqual(d.kind, "report_dispatch");
});

test("«ответь в чате» не уходит в report_dispatch", () => {
  const d = tryRuleRoute({
    userText: "ответь в чате сколько мы потратили на материалы за месяц",
  });
  assert.ok(d);
  assert.equal(d.kind, "tool_orchestration");
  assert.equal(d.reason, "chat_only_request");
});

test("явный PDF-отчёт остаётся report_dispatch", () => {
  const d = tryRuleRoute({ userText: "сделай pdf отчёт по расходам за месяц" });
  assert.ok(d);
  assert.equal(d.kind, "report_dispatch");
});
