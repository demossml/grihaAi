import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectorHtml } from "./inspector.js";
import type { CalendarDayView } from "./calendar-view.js";

const day: CalendarDayView = {
  date: "2026-12-31",
  items: [
    { id: "m1", kind: "meeting", title: "Встреча с <Дмитрием>", date: "2026-12-31", startsAt: "2026-12-31T11:00:00.000Z", allDay: false, status: "confirmed" },
    { id: "t1", kind: "task", title: "Бюджет Q1", date: "2026-12-31", startsAt: null, allDay: true, status: "open" },
  ],
  counts: { meeting: 1, task: 1, order: 0, reminder: 0 },
};

test("inspectorHtml: три секции концепта и экранирование", () => {
  const html = inspectorHtml({ day, today: "2026-12-31", actions: [{ text: "Встреча перенесена", at: "09:13" }], context: { title: "Гриша", messages: 12, mode: "ask", participants: 4 }, quickActions: '<button data-action="open-search">Поиск</button>' });
  assert.match(html, /<div class="lbl section-title">Сводка дня<\/div>/);
  assert.match(html, /<div class="lbl section-title">Последние действия<\/div>/);
  assert.match(html, /<div class="lbl section-title">Контекст<\/div>/);
  assert.match(html, /Событий: 2/);
  assert.match(html, /Встреча с &lt;Дмитрием&gt;/);
  assert.match(html, /Встреча перенесена/);
  assert.match(html, /Участников: 4/);
});

test("inspectorHtml: пустые состояния", () => {
  const html = inspectorHtml({ day: { date: "2026-12-31", items: [], counts: { meeting: 0, task: 0, order: 0, reminder: 0 } }, today: "2026-12-31", actions: [], context: { title: "", messages: 0, mode: "ask" } });
  assert.match(html, /Событий на сегодня нет/);
  assert.match(html, /Пока пусто/);
  assert.doesNotMatch(html, /Быстрые действия/);
});
