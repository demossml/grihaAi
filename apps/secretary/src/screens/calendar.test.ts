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
  const html = calendarScreenHtml(model, { dock: true, inlineSources: true });
  assert.match(html, /<h1>Календарь<small>Декабрь 2026 – январь 2027 · задачи, встречи и напоминания Гриши<\/small><\/h1>/);
  assert.match(html, /data-action="calendar-new"/);
  assert.match(html, /Бюджет &lt;Q1&gt;/);
  assert.match(html, /class="daystrip"/);
  assert.match(html, /Гриша · задачи и напоминания/);
  assert.doesNotMatch(html, /class="caldock"/);
  assert.doesNotMatch(html, /<script/);
});

test("W-P2: вид, статистика, источники и FAB", () => {
  const sources = { ics: [{ id: "c1", name: "Команда", status: "active", lastSyncAt: null, error: null }], google: { configured: true, connected: false } };
  const month = calendarScreenHtml({ ...model, days: [...model.days, { date: "2026-12-29", items: [{ id: "meeting:1", kind: "meeting" as const, title: "Созвон", date: "2026-12-29", startsAt: "2026-12-29T11:00:00.000Z", allDay: false, status: "confirmed" }], counts: { meeting: 1, task: 0, order: 0, reminder: 0 } }] }, { view: "month", sources, inlineSources: true });
  assert.match(month, /data-view="month"/);
  assert.match(month, /class="month-grid"/);
  assert.match(month, /aria-selected="true" data-action="calendar-view" data-view="month"/);
  assert.doesNotMatch(month, /class="cal-stats"/);
  assert.match(month, /data-action="calendar-ics-sync" data-id="c1"/);
  assert.match(month, /connector-connect" data-provider="google_calendar"/);
  assert.match(month, /data-action="calendar-new" aria-label="Новое событие"/);
  assert.match(month, /Гриша сам ставит сюда задачи/);
  const day = calendarScreenHtml(model, { view: "day" });
  assert.doesNotMatch(day, /class="daystrip"/);
  assert.match(calendarScreenHtml(model), /class="daystrip"/);
  const mobile = calendarScreenHtml(model, { mobile: true });
  assert.match(mobile, /class="ph-calhead"/);
  assert.match(mobile, /class="row1"/);
  assert.match(mobile, /<small>Декабрь 2026 – январь 2027<\/small>/);
  assert.match(mobile, /class="ph-days"/);
  assert.match(mobile, /class="ph-calbody"/);
  assert.match(mobile, /class="lbl agenda-title"/);
  assert.match(mobile, /class="ph-fab/);
});
