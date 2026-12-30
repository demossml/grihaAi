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
}

export interface ReminderItem {
  id: string;
  text: string;
  nextRunAt?: string;
  status: string;
  timezone: string;
  channel: string;
  schedule: { kind: string; at?: string; dtstart?: string; rrule?: string };
}

export function tasksScreenHtml(input: { tasks: TaskItem[]; reminders: ReminderItem[]; programs?: { orders: StandingOrderItem[]; loading: boolean } }): string {
  const tasks = input.tasks.length
    ? input.tasks
        .map(
          (t) => `<div class="provider-item">
            <div class="row between"><b>${esc(t.title)}</b><span class="chip ${t.status === "done" ? "ok" : "warn"}">${esc(t.status)}</span></div>
            ${t.dueAt ? `<div class="tiny">Срок: ${esc(fmtDate(t.dueAt))}</div>` : ""}
            <div class="row-actions">
              ${t.status !== "done" ? `<button class="btn small sec" data-action="task-done" data-id="${esc(t.id)}">Готово</button>` : ""}
              <button class="btn small sec" data-action="task-delete" data-id="${esc(t.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Задач пока нет</div></div>`;
  const reminders = input.reminders.length
    ? input.reminders
        .map(
          (r) => `<div class="provider-item">
            <div class="row between"><b>${esc(r.text)}</b><span class="chip ${r.status === "active" ? "ok" : ""}">${esc(r.status)}</span></div>
            <div class="tiny">${r.nextRunAt ? esc(fmtDate(r.nextRunAt)) : ""} · ${esc(r.channel)}</div>
            <div class="row-actions">
              <button class="btn small sec" data-action="reminder-snooze" data-id="${esc(r.id)}">+15 мин</button>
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
    <div class="section-title">Задачи (${input.tasks.length})</div>
    <div class="card">${tasks}</div>
    <div class="section-title">Напоминания (${input.reminders.length})</div>
    <div class="card">${reminders}</div>
    ${input.programs ? programsSectionHtml(input.programs) : ""}
  `;
}
