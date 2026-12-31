import { isFlagEnabled } from "../lib/flags.js";
import { esc } from "../lib/html.js";
import { agendaHtml, calendarDayTitle, calendarDockHtml, formatCalendarPeriod, calendarViewToggleHtml, dayStripHtml, monthGridHtml, type CalendarDayView, type CalendarViewMode } from "../ui/calendar-view.js";
import { calendarStats, calendarStatsHtml } from "../ui/calendar-stats.js";
import { EMPTY_CALENDAR_SOURCES, calendarSourcesHtml, type CalendarSourcesForm, type CalendarSourcesView } from "../ui/calendar-sources.js";
import { emptyStateHtml, errorStateHtml, skeletonHtml } from "../ui/states.js";

export interface CalendarScreenModel {
  from: string;
  to: string;
  tz: string;
  days: CalendarDayView[];
  selected: string;
  today: string;
  loading?: boolean;
  error?: string;
}

export interface CalendarScreenOptions {
  dock?: boolean;
  view?: CalendarViewMode;
  sources?: CalendarSourcesView;
  sourcesForm?: CalendarSourcesForm;
}

const AGENDA_NOTE = "Гриша сам ставит сюда задачи и напоминания из чатов и комнат — и присылает в чат утром сводку на день.";

/** Десктопный экран «Календарь» (W6 + W-P2: вид, статистика, источники). */
export function calendarScreenHtml(model: CalendarScreenModel | null | undefined, options: CalendarScreenOptions = {}): string {
  if (!model || model.loading) return `<div class="screen calendar-screen">${skeletonHtml("list", 5)}</div>`;
  if (model.error) return `<div class="screen calendar-screen">${errorStateHtml({ text: model.error, retryAction: "calendar-reload" })}</div>`;
  const selectedDay = model.days.find((d) => d.date === model.selected) ?? model.days[0];
  if (!selectedDay) return `<div class="screen calendar-screen">${emptyStateHtml({ title: "Календарь пуст", text: "Задач, встреч и напоминаний на эту неделю нет.", actionLabel: "Новое событие", action: "calendar-new" })}</div>`;
  const view: CalendarViewMode = options.view ?? "week";
  const header = `<header class="screen-head"><h1>Календарь<small>${esc(isFlagEnabled("design2027") ? `${formatCalendarPeriod(model.from, model.to)} · задачи, встречи и напоминания Гриши` : `${model.from} — ${model.to} · ${model.tz}`)}</small></h1>
    <div class="grow"></div>
    ${calendarViewToggleHtml(view)}
    <button class="btn sec" type="button" data-action="calendar-today">Сегодня · ${esc(selectedDay.items.length)}</button>
    <button class="btn pri" type="button" data-action="calendar-new">+ Событие</button></header>`;
  const dock = options.dock ? calendarDockHtml(selectedDay, model.days, model.today) : "";
  const strip = view === "week" ? dayStripHtml(model.days, selectedDay.date) : "";
  const grid = view === "month" ? monthGridHtml(model.days, selectedDay.date, model.today, selectedDay.date) : "";
  const agendaTitle = `<div class="agenda-title">${esc(isFlagEnabled("design2027") ? calendarDayTitle(selectedDay.date, model.today) : selectedDay.date)}</div>`;
  const stats = calendarStatsHtml(calendarStats(model.days));
  const sources = calendarSourcesHtml(options.sources ?? EMPTY_CALENDAR_SOURCES, options.sourcesForm ?? {});
  const fab = `<button class="ph-fab btn pri" type="button" data-action="calendar-new" aria-label="Новое событие">+</button>`;
  return `<div class="screen calendar-screen" data-view="${view}">${header}<div class="calwrap">${strip}${grid}${agendaTitle}${agendaHtml(selectedDay)}<div class="cal-note tiny muted">${esc(AGENDA_NOTE)}</div>${stats}${dock}${sources}</div>${fab}</div>`;
}

export type { CalendarDayView };
