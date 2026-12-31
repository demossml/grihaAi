import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeToolTable, toolCardMessageHtml } from "./tool-card.js";

const valid = {
  type: "tool_table",
  title: "Задачи · за вчера",
  columns: [{ key: "task", label: "Задача" }, { key: "status", label: "Статус" }, { key: "due", label: "Срок" }],
  rows: [
    [{ text: "Согласовать макет «Атлас»" }, { text: "готово", pill: "ok" }, { text: "29 дек" }],
    [{ text: "Бюджет на Q1" }, { text: "ждёт вас", pill: "warn" }, { text: "31 дек" }],
  ],
};

test("sanitizeToolTable принимает валидный пейлоад и отбрасывает мусор", () => {
  const payload = sanitizeToolTable(valid);
  assert.equal(payload?.columns.length, 3);
  assert.equal(payload?.rows.length, 2);
  assert.equal(sanitizeToolTable({ ...valid, type: "task_card" }), null);
  assert.equal(sanitizeToolTable({ ...valid, columns: [] }), null);
  assert.equal(sanitizeToolTable({ ...valid, title: "  " }), null);
  const bad = sanitizeToolTable({ ...valid, columns: [{ key: "Bad Key!", label: "X" }, { key: "ok", label: "OK" }] });
  assert.deepEqual(bad?.columns.map((c) => c.key), ["ok"]);
  const pill = sanitizeToolTable({ ...valid, rows: [[{ text: "x", pill: "evil" }]] });
  assert.equal(pill?.rows[0]?.[0]?.pill, undefined);
});

test("toolCardMessageHtml рендерит thead/tbody, пилюли и экранирует", () => {
  const html = toolCardMessageHtml({ ...valid, title: "Задачи <script>", rows: [[{ text: "<b>x</b>" }, { text: "готово", pill: "ok" }, "1"]] });
  assert.match(html, /class="tool"/);
  assert.match(html, /Задачи &lt;script&gt;/);
  assert.match(html, /<th scope="col">Задача<\/th>/);
  assert.match(html, /<td>&lt;b&gt;x&lt;\/b&gt;<\/td>/);
  assert.match(html, /<span class="pill ok">готово<\/span>/);
  assert.match(html, /<td>1<\/td>/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal(toolCardMessageHtml({ type: "nope" }), "");
});
