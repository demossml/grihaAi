import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarStats, calendarStatsHtml } from "./calendar-stats.js";
import { calendarViewToggleHtml, monthGridHtml, shiftDate } from "./calendar-view.js";
import type { CalendarDayView } from "./calendar-view.js";

const day = (date: string, kinds: Array<"meeting" | "task" | "order" | "reminder">): CalendarDayView => ({
  date,
  items: kinds.map((kind, i) => ({ id: `${kind}:${i}`, kind, title: kind, date, startsAt: null, allDay: true, status: "open" })),
  counts: { meeting: 0, task: 0, order: 0, reminder: 0 },
});

test("calendarStats считает встречи, задачи и напоминания", () => {
  const stats = calendarStats([day("2026-12-31", ["meeting", "task", "order", "reminder", "reminder"]), day("2027-01-01", ["meeting"])]);
  assert.deepEqual(stats, { events: 2, tasksWithDue: 2, reminders: 2 });
  assert.match(calendarStatsHtml(stats), /<b>2<\/b><small>Встреч<\/small>/);
});

test("calendarViewToggleHtml: активный вид помечен aria-selected", () => {
  const html = calendarViewToggleHtml("month");
  assert.match(html, /data-action="calendar-view" data-view="week"/);
  assert.match(html, /aria-selected="true" data-action="calendar-view" data-view="month"/);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 3);
});

test("shiftDate переживает переход месяца", () => {
  assert.equal(shiftDate("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDate("2027-03-01", -1), "2027-02-28");
});

test("monthGridHtml: 42 ячейки, понедельник первым, отметки выбранного/сегодня/событий", () => {
  const days = [day("2026-12-31", ["meeting", "task"]), day("2027-01-01", ["reminder"])];
  const html = monthGridHtml(days, "2026-12-31", "2026-12-31", "2026-12-31");
  assert.equal((html.match(/data-action="calendar-day"/g) ?? []).length, 42);
  assert.match(html, /class="md on today has"[^>]*data-date="2026-12-31"/);
  assert.match(html, /class="md other has"[^>]*data-date="2027-01-01"/);
  assert.match(html, /<span class="dots"><i class="k-[a-z]+"><\/i>/);
  assert.match(html, /md-head[^>]*>Пн</);
});
