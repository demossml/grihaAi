import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarScreenHtml } from "./calendar.js";

const model = {
  from: "2026-12-28", to: "2027-01-03", tz: "Europe/Moscow", today: "2026-12-31", selected: "2026-12-31",
  days: [
    { date: "2026-12-31", items: [{ id: "task:t1", kind: "task" as const, title: "Бюджет <Q1>", date: "2026-12-31", startsAt: null, allDay: true, status: "open" }], counts: { meeting: 0, task: 1, order: 0, reminder: 0 } },
    { date: "2027-01-01", items: [], counts: { meeting: 0, task: 0, order: 0, reminder: 0 } },
  ],
};

test("calendarScreenHtml: скелетон, ошибка и пустое состояние", () => {
  assert.match(calendarScreenHtml(null), /skeleton/);
  assert.match(calendarScreenHtml({ ...model, error: "Сеть недоступна" }), /role="alert"/);
  assert.match(calendarScreenHtml({ ...model, days: [] }), /Календарь пуст/);
});

test("calendarScreenHtml: шапка, лента дней, агенда, источники и экранирование", () => {
  const html = calendarScreenHtml(model, { dock: true });
  assert.match(html, /<h1>Календарь<small>2026-12-28 — 2027-01-03 · Europe\/Moscow<\/small><\/h1>/);
  assert.match(html, /data-action="calendar-new"/);
  assert.match(html, /Бюджет &lt;Q1&gt;/);
  assert.match(html, /class="ph-days"/);
  assert.match(html, /Гриша · задачи и напоминания/);
  assert.match(html, /class="caldock"/);
  assert.doesNotMatch(html, /<script/);
});
