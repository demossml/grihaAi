/** Calendar screen (Calendar & Tasks v2, flag calendarTasksV2). Old PWA styling, no design-2027. */
import { esc, fmtDate } from "../lib/html.js";

export type CalendarView = "week" | "day" | "month";
export type CalendarItemKind = "meeting" | "task" | "reminder";

export interface CalendarItem {
  kind: CalendarItemKind;
  id: string;
  title: string;
  at?: string;
  endAt?: string;
  status?: string;
  overdue?: boolean;
  roomId?: string | null;
  assigneeUserId?: string | null;
  taskId?: string | null;
  eventId?: string | null;
  reminderId?: string | null;
  allDay?: boolean;
}

export interface CalendarDayView {
  date: string;
  counts: { meeting: number; task: number; reminder: number };
  items: CalendarItem[];
}

export interface CalendarScreenModel {
  view: CalendarView;
  selectedDate: string;
  today: string;
  days: CalendarDayView[];
  loading?: boolean;
  error?: string | null;
  selectedItem?: { kind: CalendarItemKind; id: string } | null;
  tasks?: Array<{ id: string; title: string; dueAt?: string }>;
}

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

export function localDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T12:00:00Z`);
  return new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

export function startOfWeek(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return addDays(date, -dow);
}

export function monthRange(date: string): { from: string; to: string } {
  const d = new Date(`${date}T12:00:00Z`);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 12));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}

export function rangeForView(view: CalendarView, date: string): { from: string; to: string } {
  if (view === "day") return { from: date, to: date };
  if (view === "month") return monthRange(date);
  const from = startOfWeek(date);
  return { from, to: addDays(from, 6) };
}

export function formatCalDate(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return date;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ""}`;
}

function timeLabel(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function dayTitle(date: string, today: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const dow = WEEKDAYS[(d.getUTCDay() + 6) % 7] ?? "";
  return `${date === today ? "Сегодня, " : `${dow}, `}${formatCalDate(date)}`;
}

function itemLabel(kind: CalendarItemKind): string {
  return kind === "meeting" ? "встреча" : kind === "task" ? "задача" : "напоминание";
}

function itemPill(item: CalendarItem): string {
  if (item.overdue) return `<span class="chip warn">просрочено</span>`;
  if (item.kind === "meeting") return `<span class="chip">встреча</span>`;
  if (item.kind === "task") return `<span class="chip ${item.status === "done" ? "ok" : "warn"}">${esc(item.status === "done" ? "готово" : item.status === "in_progress" ? "в работе" : "открыта")}</span>`;
  return `<span class="chip ok">напоминание</span>`;
}

function itemRow(item: CalendarItem, selected: boolean): string {
  return `<button class="cal-row${selected ? " active" : ""}" type="button" data-action="calendar-item-open" data-kind="${esc(item.kind)}" data-id="${esc(item.id)}">
    <span class="cal-time">${esc(timeLabel(item.at))}</span>
    <span class="cal-row-main"><b>${esc(item.title)}</b><small>${esc(itemLabel(item.kind))}${item.roomId ? " · комната" : ""}${item.assigneeUserId ? " · поручение" : ""}</small></span>
    ${itemPill(item)}
  </button>`;
}

function itemCard(item: CalendarItem | null, selectedDate: string): string {
  if (!item) {
    return `<div class="cal-card-panel"><div class="empty cal-empty"><b>На этот день ничего нет</b><small>Добавьте задачу, событие или напоминание.</small><button class="btn small" type="button" data-action="calendar-open-add">+ Добавить</button></div></div>`;
  }
  const id = esc(item.taskId ?? item.eventId ?? item.reminderId ?? item.id);
  const isTask = item.kind === "task";
  const isEvent = item.kind === "meeting";
  return `<div class="cal-card-panel">
    <div class="tiny muted">${esc(itemLabel(item.kind))}${item.roomId ? " · комната" : " · личное"}</div>
    <div class="cal-detail-title">${esc(item.title)}</div>
    <div class="kv-row"><span>Когда</span><span>${esc(fmtDate(item.at ?? `${selectedDate}T12:00:00`))}${item.endAt ? ` — ${esc(timeLabel(item.endAt))}` : ""}</span></div>
    <div class="kv-row"><span>Статус</span><span>${item.overdue ? "просрочено" : esc(item.status ?? "—")}</span></div>
    ${item.assigneeUserId ? `<div class="kv-row"><span>Исполнитель</span><span>${esc(item.assigneeUserId)}</span></div>` : ""}
    <div class="row-actions">
      ${isTask && item.status !== "done" ? `<button class="btn small" type="button" data-action="task-done" data-id="${id}">Готово</button>` : ""}
      ${isTask ? `<button class="btn small sec" type="button" data-action="calendar-reschedule" data-id="${id}">Перенести</button>` : ""}
      ${isEvent ? `<button class="btn small sec" type="button" data-action="calendar-event-cancel" data-id="${id}">Отменить</button>` : ""}
      ${item.kind === "reminder" ? `<button class="btn small sec" type="button" data-action="reminder-snooze" data-id="${id}">+15 минут</button><button class="btn small" type="button" data-action="reminder-done" data-id="${id}">Готово</button>` : ""}
      <button class="btn small sec" type="button" data-action="calendar-open-chat" data-id="${id}">Открыть чат</button>
      ${isTask ? `<button class="btn small danger" type="button" data-action="task-delete" data-id="${id}">Удалить</button>` : ""}
      ${isEvent ? `<button class="btn small danger" type="button" data-action="calendar-event-cancel" data-id="${id}">Удалить</button>` : ""}
      ${item.kind === "reminder" ? `<button class="btn small danger" type="button" data-action="reminder-delete" data-id="${id}">Удалить</button>` : ""}
    </div>
  </div>`;
}

export function calendarScreenHtml(input: CalendarScreenModel): string {
  const title = input.view === "week" ? "Неделя" : input.view === "day" ? "День" : "Месяц";
  const toolbar = `<div class="cal-toolbar">
    <div class="cal-nav">
      <button class="btn small sec" type="button" data-action="calendar-prev" aria-label="Предыдущий период" title="Предыдущий период">‹</button>
      <button class="btn small sec" type="button" data-action="calendar-today">Сегодня</button>
      <button class="btn small sec" type="button" data-action="calendar-next" aria-label="Следующий период" title="Следующий период">›</button>
    </div>
    <div class="cal-seg" role="tablist" aria-label="Вид календаря">
      ${(["week", "day", "month"] as const).map((v) => `<button type="button" class="${input.view === v ? "on" : ""}" data-action="calendar-view" data-view="${v}" role="tab" aria-selected="${input.view === v}">${v === "week" ? "Неделя" : v === "day" ? "День" : "Месяц"}</button>`).join("")}
    </div>
    <div class="grow"></div>
    <button class="btn small" type="button" data-action="calendar-open-add">+ Добавить</button>
  </div>
  <details class="card cal-add"${""}>
    <summary class="btn small sec">Добавить в календарь</summary>
    <form id="calendar-create-form" data-form="calendar-create" class="cal-add-form">
      <label class="field">Тип<select id="cal-kind"><option value="task">Задача</option><option value="event">Событие</option><option value="reminder">Напоминание</option></select></label>
      <label class="field">Название<input id="cal-title" type="text" maxlength="300" placeholder="Например, купить воду" /></label>
      <label class="field">Начало<input id="cal-start" type="datetime-local" /></label>
      <label class="field" id="cal-end-field">Конец (для события)<input id="cal-end" type="datetime-local" /></label>
      <label class="field">Напоминание<select id="cal-reminder-mode"><option value="at">В указанное время</option><option value="before">За N дней до срока задачи</option></select></label>
      <label class="field">Задача для «за N дней»<select id="cal-reminder-task"><option value="">—</option>${(input.tasks ?? []).filter((t) => t.dueAt).map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join("")}</select></label>
      <label class="field">За сколько дней<input id="cal-before-days" type="number" min="0" max="30" value="1" /></label>
      <label class="field">Комната (id, опционально)<input id="cal-room" type="text" placeholder="только для комнаты" /></label>
      <label class="field">Исполнитель (id, опционально)<input id="cal-assignee" type="text" placeholder="только для поручения в комнате" /></label>
      <div class="row-actions"><button class="btn small" type="submit">Создать</button><button class="btn small sec" type="button" data-action="calendar-close-add">Закрыть</button></div>
    </form>
  </details>`;

  if (input.loading) {
    return `<div class="calendar-screen">${toolbar}<div class="skeleton"></div><div class="skeleton short"></div></div>`;
  }
  if (input.error) {
    return `<div class="calendar-screen">${toolbar}<div class="card"><b>Не удалось загрузить календарь</b><div class="tiny">${esc(input.error)}</div><button class="btn small sec" type="button" data-action="calendar-reload">Повторить</button></div></div>`;
  }
  const dayMap = new Map(input.days.map((d) => [d.date, d]));
  let grid = "";
  if (input.view === "month") {
    const { from, to } = monthRange(input.selectedDate);
    const start = startOfWeek(from);
    const last = startOfWeek(to);
    const total = Math.round((Date.parse(`${last}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86_400_000) + 7;
    const cells: string[] = [];
    for (let i = 0; i < total; i += 1) {
      const date = addDays(start, i);
      const d = dayMap.get(date);
      const inMonth = date.slice(0, 7) === input.selectedDate.slice(0, 7);
      cells.push(`<button type="button" class="cal-month-cell${date === input.selectedDate ? " active" : ""}${date === input.today ? " today" : ""}${inMonth ? "" : " out"}" data-action="calendar-day" data-date="${date}">
        <span>${Number(date.slice(8, 10))}</span>
        <span class="cal-dots">${d ? `${d.counts.meeting ? '<i class="ev"></i>' : ""}${d.counts.task ? '<i class="task"></i>' : ""}${d.counts.reminder ? '<i class="rem"></i>' : ""}` : ""}</span>
      </button>`);
    }
    grid = `<div class="cal-month-head">${WEEKDAYS.map((w) => `<span>${w}</span>`).join("")}</div><div class="cal-month-grid">${cells.join("")}</div>`;
  } else if (input.view === "week") {
    const from = startOfWeek(input.selectedDate);
    const cells: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const date = addDays(from, i);
      const d = dayMap.get(date);
      const items = (d?.items ?? []).slice(0, 2).map((it) => `<small class="cal-cell-item"><i class="cal-dot ${it.kind === "meeting" ? "ev" : it.kind === "task" ? "task" : "rem"}"></i>${esc(it.title)}</small>`).join("");
      cells.push(`<button type="button" class="cal-day-cell${date === input.selectedDate ? " active" : ""}${date === input.today ? " today" : ""}" data-action="calendar-day" data-date="${date}">
        <span class="cal-day-head"><small>${WEEKDAYS[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7]}</small><b>${Number(date.slice(8, 10))}</b></span>
        <span class="cal-dots">${d ? `${d.counts.meeting ? '<i class="ev"></i>' : ""}${d.counts.task ? '<i class="task"></i>' : ""}${d.counts.reminder ? '<i class="rem"></i>' : ""}` : ""}</span>
        ${items}
      </button>`);
    }
    grid = `<div class="cal-week-grid">${cells.join("")}</div>`;
  }
  const selectedDay = dayMap.get(input.selectedDate);
  const items = selectedDay?.items ?? [];
  const selected = input.selectedItem
    ? items.find((it) => it.kind === input.selectedItem!.kind && it.id === input.selectedItem!.id) ?? null
    : items[0] ?? null;
  const list = items.length
    ? items.map((it) => itemRow(it, Boolean(selected && selected.kind === it.kind && selected.id === it.id))).join("")
    : `<div class="tiny muted">На этот день ничего нет</div>`;
  return `<div class="calendar-screen">
    ${toolbar}
    ${grid}
    <div class="cal-agenda">
      <div class="section-title">${esc(dayTitle(input.selectedDate, input.today))}</div>
      <div class="cal-layout">
        <div class="cal-list">${list}</div>
        ${itemCard(selected, input.selectedDate)}
      </div>
    </div>
    <div class="cal-period-note tiny muted">${esc(title)} · ${esc(formatCalDate(input.selectedDate))} · данные из GET /api/app/calendar</div>
  </div>`;
}

export function shiftCalendarDate(view: CalendarView, date: string, direction: -1 | 1): string {
  if (view === "day") return addDays(date, direction);
  if (view === "week") return addDays(date, direction * 7);
  const d = new Date(`${date}T12:00:00Z`);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + direction, 1, 12));
  return next.toISOString().slice(0, 10);
}
