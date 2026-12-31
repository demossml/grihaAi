import { esc } from "../lib/html.js";
import { agendaHtml, calendarDockHtml, dayStripHtml, type CalendarDayView } from "../ui/calendar-view.js";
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

/** Десктопный экран «Календарь» (W6). */
export function calendarScreenHtml(model: CalendarScreenModel | null | undefined, options: { dock?: boolean } = {}): string {
  if (!model || model.loading) return `<div class="screen calendar-screen">${skeletonHtml("list", 5)}</div>`;
  if (model.error) return `<div class="screen calendar-screen">${errorStateHtml({ text: model.error, retryAction: "calendar-reload" })}</div>`;
  const selectedDay = model.days.find((d) => d.date === model.selected) ?? model.days[0];
  if (!selectedDay) return `<div class="screen calendar-screen">${emptyStateHtml({ title: "Календарь пуст", text: "Задач, встреч и напоминаний на эту неделю нет.", actionLabel: "Новое событие", action: "calendar-new" })}</div>`;
  const strip = dayStripHtml(model.days, selectedDay.date);
  const header = `<header class="screen-head"><h1>Календарь<small>${esc(model.from)} — ${esc(model.to)} · ${esc(model.tz)}</small></h1>
    <div class="grow"></div>
    <button class="btn sec" type="button" data-action="calendar-today">Сегодня · ${esc(selectedDay.items.length)}</button>
    <button class="btn pri" type="button" data-action="calendar-new">+ Событие</button></header>`;
  const dock = options.dock ? calendarDockHtml(selectedDay, model.days, model.today) : "";
  const sources = `<div class="card calendar-sources"><div class="lbl">Источники календаря</div>
    <div class="kv"><span>Гриша · задачи и напоминания</span><span class="pill ok">вкл</span></div>
    <div class="kv"><span>Google Calendar</span><span class="pill neu">не подключён</span></div>
    <div class="kv"><span>CalDAV / .ics</span><span class="pill neu">не подключён</span></div></div>`;
  return `<div class="screen calendar-screen">${header}<div class="calwrap">${strip}<div class="agenda-title">${esc(selectedDay.date)}</div>${agendaHtml(selectedDay)}${dock}${sources}</div></div>`;
}

export type { CalendarDayView };
