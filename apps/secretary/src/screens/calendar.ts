import { isFlagEnabled } from "../lib/flags.js";
import { esc, icon } from "../lib/html.js";
import {
  agendaHtml,
  calendarDayTitle,
  calendarDockHtml,
  calendarViewToggleHtml,
  dayStripHtml,
  desktopDayStripHtml,
  formatCalendarPeriod,
  mobileAgendaHtml,
  monthGridHtml,
  type CalendarDayView,
  type CalendarViewMode,
} from "../ui/calendar-view.js";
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
  /** 2027: мобильная раскладка .ph-* (прототип, строки 430–455). */
  mobile?: boolean;
  /** Продуктовый режим: источники рендерятся прямо в календаре (вне инспектора). */
  inlineSources?: boolean;
}

const AGENDA_NOTE = "Гриша сам ставит сюда задачи и напоминания из чатов и комнат — и присылает в чат утром сводку на день.";

function calendarHeaderHtml(model: CalendarScreenModel | null | undefined, selectedDay: CalendarDayView | undefined, view: CalendarViewMode): string {
  const period = model?.from && model?.to ? formatCalendarPeriod(model.from, model.to) : "";
  const count = selectedDay?.items.length ?? 0;
  const design = isFlagEnabled("design2027");
  const subtitle = design
    ? `${period ? `${period} · ` : ""}задачи, встречи и напоминания Гриши`
    : `${model?.from ?? ""} — ${model?.to ?? ""} · ${model?.tz ?? ""}`;
  const newButton = design
    ? `<button class="iconb" type="button" data-action="calendar-new" aria-label="Новое событие" data-tip="Новое событие">${icon("plus")}</button>`
    : `<button class="btn pri" type="button" data-action="calendar-new">+ Событие</button>`;
  return `<header class="appbar calendar-appbar">
    <h1>Календарь<small>${esc(subtitle)}</small></h1>
    <div class="grow"></div>
    <button class="btn sec" type="button" data-action="calendar-today">Сегодня · ${esc(count)}</button>
    ${calendarViewToggleHtml(view)}
    ${newButton}
  </header>`;
}

function calendarBodyHtml(
  model: CalendarScreenModel,
  selectedDay: CalendarDayView,
  view: CalendarViewMode,
  options: CalendarScreenOptions,
): string {
  const design = isFlagEnabled("design2027");
  const dock = options.dock && !design ? calendarDockHtml(selectedDay, model.days, model.today) : "";
  const strip = view === "week" ? (design ? desktopDayStripHtml(model.days, selectedDay.date) : dayStripHtml(model.days, selectedDay.date)) : "";
  const grid = view === "month" ? monthGridHtml(model.days, selectedDay.date, model.today, selectedDay.date) : "";
  const agendaTitle = `<div class="agenda-title">${esc(design ? calendarDayTitle(selectedDay.date, model.today) : selectedDay.date)}</div>`;
  const stats = design ? "" : calendarStatsHtml(calendarStats(model.days));
  const sources = options.inlineSources || !design
    ? calendarSourcesHtml(options.sources ?? EMPTY_CALENDAR_SOURCES, options.sourcesForm ?? {})
    : "";
  return `<div class="calwrap">${strip}${grid}${agendaTitle}${agendaHtml(selectedDay)}<div class="cal-note tiny muted">${esc(AGENDA_NOTE)}</div>${stats}${dock}${sources}</div>`;
}

/** Экран «Календарь»: десктоп (.main > .appbar + .calwrap) и мобайл (.ph-*). */
export function calendarScreenHtml(model: CalendarScreenModel | null | undefined, options: CalendarScreenOptions = {}): string {
  const view: CalendarViewMode = options.view ?? "week";
  const design = isFlagEnabled("design2027");
  const mobile = Boolean(options.mobile && design);
  const selectedDay = model?.days?.find((d) => d.date === model.selected) ?? model?.days?.[0];

  if (mobile) {
    const period = model?.from && model?.to ? formatCalendarPeriod(model.from, model.to) : "Задачи, встречи и напоминания";
    const head = `<div class="ph-calhead"><div class="row1"><h1 class="ph-title">Календарь</h1><div class="grow"></div><button class="iconb" type="button" data-action="open-command-palette" aria-label="Поиск и команды" data-tip="Поиск и команды"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg></button><button class="iconb" type="button" data-action="go-screen" data-screen="more" aria-label="Ещё" data-tip="Ещё"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button><button class="iconb" type="button" data-action="calendar-today" aria-label="Сегодня" data-tip="Сегодня"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg></button><button class="iconb" type="button" data-action="calendar-new" aria-label="Новое событие" data-tip="Новое событие"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></div><small>${esc(period)}</small></div>`;
    if (!model || model.loading) return `<div class="screen calendar-screen calendar-mobile-screen">${head}<div class="ph-calbody">${skeletonHtml("list", 5)}</div></div>`;
    if (model.error) return `<div class="screen calendar-screen calendar-mobile-screen">${head}<div class="ph-calbody">${errorStateHtml({ text: model.error, retryAction: "calendar-reload" })}</div></div>`;
    if (!selectedDay) return `<div class="screen calendar-screen calendar-mobile-screen">${head}<div class="ph-calbody">${emptyStateHtml({ title: "Календарь пуст", text: "Задач, встреч и напоминаний на эту неделю нет.", actionLabel: "Новое событие", action: "calendar-new" })}</div></div>`;
    const strip = view === "month" ? monthGridHtml(model.days, selectedDay.date, model.today, selectedDay.date) : dayStripHtml(model.days, selectedDay.date);
    const fab = `<button class="ph-fab" type="button" data-action="calendar-new" aria-label="Новое событие">${icon("plus")}</button>`;
    return `<div class="screen calendar-screen calendar-mobile-screen" data-view="${view}">${head}${strip}<div class="ph-calbody"><div class="lbl agenda-title">${esc(calendarDayTitle(selectedDay.date, model.today))}</div>${mobileAgendaHtml(selectedDay)}</div>${fab}</div>`;
  }

  const header = calendarHeaderHtml(model, selectedDay, view);
  if (!model || model.loading) return `<div class="screen calendar-screen" data-view="${view}">${header}<div class="calwrap">${skeletonHtml("list", 5)}</div></div>`;
  if (model.error) return `<div class="screen calendar-screen" data-view="${view}">${header}<div class="calwrap">${errorStateHtml({ text: model.error, retryAction: "calendar-reload" })}</div></div>`;
  if (!selectedDay) return `<div class="screen calendar-screen" data-view="${view}">${header}<div class="calwrap">${emptyStateHtml({ title: "Календарь пуст", text: "Задач, встреч и напоминаний на эту неделю нет.", actionLabel: "Новое событие", action: "calendar-new" })}</div></div>`;
  return `<div class="screen calendar-screen" data-view="${view}">${header}${calendarBodyHtml(model, selectedDay, view, options)}</div>`;
}

export type { CalendarDayView };
