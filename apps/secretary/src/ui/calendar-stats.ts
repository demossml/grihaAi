/** W-P2: плитки статистики календаря (встречи / задачи с дедлайном / напоминания). */
import { esc } from "../lib/html.js";
import type { CalendarDayView } from "./calendar-view.js";

export interface CalendarStats {
  events: number;
  tasksWithDue: number;
  reminders: number;
}

export function calendarStats(days: readonly CalendarDayView[]): CalendarStats {
  let events = 0;
  let tasksWithDue = 0;
  let reminders = 0;
  for (const day of days) {
    for (const item of day.items) {
      if (item.kind === "meeting") events += 1;
      else if (item.kind === "task" || item.kind === "order") tasksWithDue += 1;
      else if (item.kind === "reminder") reminders += 1;
    }
  }
  return { events, tasksWithDue, reminders };
}

export function calendarStatsHtml(stats: CalendarStats): string {
  const cells: Array<[string, number]> = [
    ["Встреч", stats.events],
    ["Задач с дедлайном", stats.tasksWithDue],
    ["Напоминаний", stats.reminders],
  ];
  return `<div class="cal-stats" aria-label="Итоги периода">${cells
    .map(([label, value]) => `<div class="cal-stat"><b>${esc(value)}</b><small>${esc(label)}</small></div>`)
    .join("")}</div>`;
}
