/** Tasks and reminders screen (pure renderer). */
import { esc, fmtDate } from "../lib/html.js";
import { programsSectionHtml } from "./panels.js";
import type { StandingOrderItem } from "../types.js";

export interface TaskItem {
  id: string;
  title: string;
  details?: string;
  status: string;
  dueAt?: string;
  priority?: string;
  timezone: string;
  roomId?: string | null;
  assigneeUserId?: string | null;
  assignedByUserId?: string | null;
  acceptedAt?: string | null;
  declineReason?: string | null;
  version?: number;
  overdue?: boolean;
}

export interface ReminderItem {
  id: string;
  text: string;
  nextRunAt?: string;
  status: string;
  timezone: string;
  channel: string;
  schedule: { kind: string; at?: string; dtstart?: string; rrule?: string };
  kind?: string;
  taskId?: string;
}

const FILTERS: Array<{ id: string; label: string }> = [
  { id: "all", label: "Все" },
  { id: "mine", label: "Мои" },
  { id: "rooms", label: "Комнаты" },
  { id: "overdue", label: "Просрочено" },
  { id: "done", label: "Готово" },
  { id: "cancelled", label: "Отменённые" },
];

function isOverdue(t: TaskItem, now = new Date().toISOString()): boolean {
  return Boolean(t.overdue || (t.dueAt && t.dueAt < now && (t.status === "open" || t.status === "in_progress")));
}

function taskCard(t: TaskItem, reminders: ReminderItem[] = []): string {
  const overdue = isOverdue(t);
  const linkedReminders = reminders.filter((r) => r.taskId === t.id && r.status !== "done" && r.status !== "cancelled");
  const isAssignment = Boolean(t.roomId && t.assigneeUserId);
  const pendingAssignment = isAssignment && t.status === "open" && !t.acceptedAt;
  return `<div class="provider-item task-card" data-task-id="${esc(t.id)}">
    <div class="row between"><b>${esc(t.title)}</b><span class="chip ${t.status === "done" ? "ok" : overdue ? "err" : "warn"}">${esc(overdue ? "просрочено" : t.status)}</span></div>
    ${t.dueAt ? `<div class="tiny">Срок: ${esc(fmtDate(t.dueAt))}${t.priority === "high" ? " · важная" : ""}</div>` : ""}
    ${t.details ? `<div class="tiny">${esc(t.details)}</div>` : ""}
    ${linkedReminders.length ? linkedReminders.map((r) => `<div class="tiny">Напоминание: ${esc(r.text)}${r.nextRunAt ? ` · ${esc(fmtDate(r.nextRunAt))}` : ""}${r.kind === "relative" ? " · за N до срока" : ""}</div>`).join("") : ""}
    ${isAssignment ? `<div class="row task-assignment-meta"><span class="chip">поручение</span><span class="tiny">Поручил: ${esc(t.assignedByUserId ?? "—")}</span><span class="tiny">Делает: ${esc(t.assigneeUserId ?? "—")}</span>${t.declineReason ? `<span class="tiny">Причина: ${esc(t.declineReason)}</span>` : ""}</div>` : ""}
    <div class="row-actions">
      ${pendingAssignment ? `<button class="btn small" data-action="task-accept" data-id="${esc(t.id)}">Принять</button><button class="btn small danger" data-action="task-decline" data-id="${esc(t.id)}">Отклонить</button>` : ""}
      ${t.status !== "done" && t.status !== "cancelled" ? `<button class="btn small sec" data-action="task-done" data-id="${esc(t.id)}">Готово</button>` : ""}
      ${t.status !== "done" && t.status !== "cancelled" ? `<button class="btn small sec" data-action="calendar-reschedule" data-id="${esc(t.id)}">Перенести</button>` : ""}
      ${t.status === "done" || t.status === "cancelled" ? `<button class="btn small sec" data-action="task-reopen" data-id="${esc(t.id)}">Вернуть</button>` : ""}
      <button class="btn small sec" data-action="task-delete" data-id="${esc(t.id)}">Удалить</button>
    </div>
  </div>`;
}

export function tasksScreenHtml(input: { tasks: TaskItem[]; reminders: ReminderItem[]; programs?: { orders: StandingOrderItem[]; loading: boolean }; filter?: string }): string {
  const filter = input.filter && FILTERS.some((f) => f.id === input.filter) ? input.filter : "all";
  const now = new Date().toISOString();
  const active = input.tasks.filter((t) => t.status !== "cancelled");
  const overdue = active.filter((t) => isOverdue(t, now) && t.status !== "done");
  const visible = input.tasks.filter((t) => {
    if (filter === "all") return t.status !== "cancelled";
    if (filter === "mine") return t.status !== "cancelled" && !t.roomId;
    if (filter === "rooms") return t.status !== "cancelled" && Boolean(t.roomId);
    if (filter === "overdue") return isOverdue(t, now) && t.status !== "done" && t.status !== "cancelled";
    if (filter === "done") return t.status === "done";
    if (filter === "cancelled") return t.status === "cancelled";
    return true;
  });
  const nonOverdue = filter === "overdue" ? [] : visible.filter((t) => !(isOverdue(t, now) && t.status !== "done" && t.status !== "cancelled"));
  const filtersHtml = `<div class="tasks-filters row" role="group" aria-label="Фильтры задач">${FILTERS.map((f) => `<button class="btn small ${filter === f.id ? "pri" : "sec"}" type="button" data-action="tasks-filter" data-filter="${f.id}" aria-pressed="${filter === f.id}">${esc(f.label)}${f.id === "overdue" && overdue.length ? ` (${overdue.length})` : ""}</button>`).join("")}</div>`;
  const tasksHtml = filter === "overdue"
    ? (overdue.length ? overdue.map((t) => taskCard(t, input.reminders)).join("") : `<div class="empty"><div class="tiny">Просроченных задач нет</div></div>`)
    : `${filter !== "done" && filter !== "cancelled" && overdue.length ? `<div class="task-overdue-block"><div class="section-title" style="color:var(--destructive)">Просрочено (${overdue.length})</div>${overdue.map((t) => taskCard(t, input.reminders)).join("")}</div>` : ""}${nonOverdue.length ? nonOverdue.map((t) => taskCard(t, input.reminders)).join("") : `<div class="empty"><div class="tiny">Задач пока нет</div></div>`}`;
  const reminders = input.reminders.length
    ? input.reminders
        .map(
          (r) => `<div class="provider-item">
            <div class="row between"><b>${esc(r.text)}</b><span class="chip ${r.status === "active" ? "ok" : ""}">${esc(r.status)}</span></div>
            <div class="tiny">${r.nextRunAt ? esc(fmtDate(r.nextRunAt)) : ""} · ${esc(r.channel)}${r.kind === "relative" ? " · относительно срока" : ""}</div>
            <div class="row-actions">
              <button class="btn small sec" data-action="reminder-snooze" data-id="${esc(r.id)}">+15 мин</button>
              <button class="btn small sec" data-action="reminder-done" data-id="${esc(r.id)}">Готово</button>
              <button class="btn small sec" data-action="reminder-delete" data-id="${esc(r.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Напоминаний пока нет</div></div>`;
  return `
    <div class="card">
      <div class="card-title">Новая задача</div>
      <input id="task-title" type="text" placeholder="Что сделать?" />
      <div style="height:6px"></div>
      <input id="task-due" type="datetime-local" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="create-task">Добавить задачу</button></div>
    </div>
    <div class="card">
      <div class="card-title">Новое напоминание</div>
      <input id="reminder-text" type="text" placeholder="О чём напомнить?" />
      <div style="height:6px"></div>
      <input id="reminder-at" type="datetime-local" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="create-reminder">Добавить напоминание</button></div>
      <div class="tiny" style="margin-top:6px">Напоминания доставляются в Telegram/Web Push после настройки канала.</div>
    </div>
    ${filtersHtml}
    <div class="section-title">Задачи (${visible.length})</div>
    <div class="card tasks-list">${tasksHtml}</div>
    <div class="section-title">Напоминания (${input.reminders.length})</div>
    <div class="card">${reminders}</div>
    ${input.programs ? programsSectionHtml(input.programs) : ""}
  `;
}
