/** Q4/D: форма события календаря и панель деталей (продуктовые оверлеи на примитивах v9). */
import { esc } from "../lib/html.js";

export interface CalendarEventFormState {
  open: boolean;
  mode: "create" | "edit";
  id?: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  notes: string;
  location: string;
  roomId: string;
  timezone: string;
  busy: boolean;
  error: string;
}

export function emptyEventForm(timezone: string, date?: string): CalendarEventFormState {
  const base = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T10:00` : "";
  return { open: false, mode: "create", title: "", startsAt: base, endsAt: base ? `${date}T11:00` : "", allDay: false, notes: "", location: "", roomId: "", timezone, busy: false, error: "" };
}

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface CalendarEventFormInput {
  form: CalendarEventFormState;
  rooms?: ReadonlyArray<{ id: string; title: string }>;
}

export function calendarEventModalHtml(input: CalendarEventFormInput): string {
  const f = input.form;
  if (!f.open) return "";
  const roomOptions = (input.rooms ?? [])
    .map((room) => `<option value="${esc(room.id)}"${room.id === f.roomId ? " selected" : ""}>${esc(room.title)}</option>`)
    .join("");
  return `<div class="sheet-overlay" role="presentation">
    <form class="sheet-card event-form" role="dialog" aria-modal="true" aria-label="${f.mode === "edit" ? "Редактировать событие" : "Новое событие"}" data-form="calendar-event">
      <div class="row between"><b>${f.mode === "edit" ? "Редактировать событие" : "Новое событие"}</b><button class="iconb" type="button" data-action="calendar-event-close" aria-label="Закрыть" data-tip="Закрыть">✕</button></div>
      <div class="form-grid">
        <label class="field full"><span>Название</span><input id="calendar-event-title" name="title" type="text" value="${esc(f.title)}" placeholder="Например, встреча с командой" aria-label="Название события" required /></label>
        <label class="field"><span>Начало</span><input id="calendar-event-starts" name="startsAt" type="datetime-local" value="${esc(toLocalInput(f.startsAt))}" aria-label="Начало" required /></label>
        <label class="field"><span>Конец</span><input id="calendar-event-ends" name="endsAt" type="datetime-local" value="${esc(toLocalInput(f.endsAt))}" aria-label="Конец" /></label>
        <label class="field full"><span>Описание</span><textarea id="calendar-event-notes" name="notes" rows="2" placeholder="Заметки к событию" aria-label="Описание">${esc(f.notes)}</textarea></label>
        <label class="field"><span>Место</span><input id="calendar-event-location" name="location" type="text" value="${esc(f.location)}" placeholder="Ссылка или адрес" aria-label="Место" /></label>
        <label class="field"><span>Комната</span><select id="calendar-event-room" name="roomId" aria-label="Комната"><option value="">Без комнаты</option>${roomOptions}</select></label>
        <label class="row full" style="gap:6px"><input id="calendar-event-allday" name="allDay" type="checkbox"${f.allDay ? " checked" : ""} /><span>Весь день</span></label>
      </div>
      ${f.error ? `<div class="field-error" role="alert">${esc(f.error)}</div>` : ""}
      <div class="sheet-actions">
        <button class="btn ghost" type="button" data-action="calendar-event-close">Отмена</button>
        <button class="btn pri" type="submit" data-action="calendar-event-save"${f.busy ? " disabled" : ""}>${f.busy ? "Сохраняю…" : f.mode === "edit" ? "Сохранить" : "Создать событие"}</button>
      </div>
    </form>
  </div>`;
}

export interface CalendarDetailItem {
  id: string;
  kind: string;
  title: string;
  date: string;
  startsAt: string | null;
  endsAt?: string | null;
  allDay: boolean;
  status: string;
  roomId?: string | null;
  roomName?: string | null;
  source?: { type: string; id: string };
}

function fmtRange(item: CalendarDetailItem): string {
  if (item.allDay) return "Весь день";
  const fmt = (iso: string | null | undefined): string => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  };
  const start = fmt(item.startsAt);
  const end = fmt(item.endsAt);
  return end && end !== start ? `${start} — ${end}` : start;
}

export function calendarDetailHtml(item: CalendarDetailItem | null | undefined): string {
  if (!item) return "";
  const kindLabel: Record<string, string> = { meeting: "Встреча", task: "Задача", order: "Поручение", reminder: "Напоминание" };
  const isEvent = item.kind === "meeting" && item.source?.type === "event";
  const sourceId = item.source?.id ?? item.id.replace(/^[a-z]+:/, "");
  return `<div class="sheet-overlay" role="presentation">
    <div class="sheet-card detail-card" role="dialog" aria-modal="true" aria-label="${esc(item.title)}">
      <div class="row between"><b>${esc(item.title)}</b><button class="iconb" type="button" data-action="calendar-detail-close" aria-label="Закрыть" data-tip="Закрыть">✕</button></div>
      <div class="kv"><span>Тип</span><span>${esc(kindLabel[item.kind] ?? item.kind)}</span></div>
      <div class="kv"><span>Когда</span><span>${esc(fmtRange(item) || item.date)}</span></div>
      <div class="kv"><span>Статус</span><span>${esc(item.status)}</span></div>
      ${item.roomName || item.roomId ? `<div class="kv"><span>Комната</span><span>${esc(item.roomName || item.roomId)}</span></div>` : ""}
      ${item.roomId ? `<button class="btn sec" type="button" data-action="calendar-item-open-room" data-room-id="${esc(item.roomId)}">Открыть комнату</button>` : ""}
      <div class="sheet-actions">
        ${isEvent ? `<button class="btn ghost" type="button" data-action="calendar-item-delete" data-id="${esc(item.id)}" data-source-id="${esc(sourceId)}">Удалить</button><button class="btn sec" type="button" data-action="calendar-item-edit" data-id="${esc(item.id)}">Редактировать</button>` : ""}
        ${item.kind === "reminder" ? `<button class="btn ghost" type="button" data-action="reminder-delete" data-id="${esc(sourceId)}">Удалить напоминание</button>` : ""}
        ${item.kind === "task" || item.kind === "order" ? `<button class="btn sec" type="button" data-action="task-open" data-task-id="${esc(sourceId)}">Открыть задачу</button>` : ""}
        <button class="btn pri" type="button" data-action="calendar-detail-close">Закрыть</button>
      </div>
    </div>
  </div>`;
}
