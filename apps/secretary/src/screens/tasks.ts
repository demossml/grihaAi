/** Tasks and reminders screen (pure renderer). */
import { esc, fmtDate, icon } from "../lib/html.js";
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
        .map((t) => {
          const status = t.status === "done" ? "ok" : t.status === "declined" || t.status === "cancelled" ? "err" : "warn";
          return `<div class="gcard task-card" data-task-id="${esc(t.id)}">
            <div class="ghead"><span class="orb" aria-hidden="true"></span><span>Задача</span></div>
            <b>${esc(t.title)}</b>
            ${t.details ? `<small>${esc(t.details)}</small>` : ""}
            ${t.dueAt ? `<small>Срок: ${esc(fmtDate(t.dueAt))}</small>` : ""}
            <div class="grow-row"><span class="pill ${status}">${esc(t.status)}</span>
              <button class="btn sec" type="button" data-action="task-open" data-task-id="${esc(t.id)}">Открыть</button>
              ${t.status !== "done" ? `<button class="btn sec" type="button" data-action="task-done" data-id="${esc(t.id)}">Готово</button>` : ""}
              <button class="btn ghost" type="button" data-action="task-delete" data-id="${esc(t.id)}">Удалить</button>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="emptybox"><span class="orb" aria-hidden="true"></span><b>Задач пока нет</b><small>Добавьте задачу или попросите Гришу поставить её из чата.</small></div>`;
  const reminders = input.reminders.length
    ? input.reminders
        .map((r) => `<div class="gcard task-card" data-reminder-id="${esc(r.id)}">
          <div class="ghead"><span class="orb" aria-hidden="true"></span><span>Напоминание</span></div>
          <b>${esc(r.text)}</b>
          <small>${r.nextRunAt ? esc(fmtDate(r.nextRunAt)) : ""} · ${esc(r.channel)}</small>
          <div class="grow-row"><span class="pill ${r.status === "active" ? "ok" : "neu"}">${esc(r.status)}</span>
            <button class="btn sec" type="button" data-action="reminder-snooze" data-id="${esc(r.id)}">+15 мин</button>
            <button class="btn ghost" type="button" data-action="reminder-delete" data-id="${esc(r.id)}">Удалить</button>
          </div>
        </div>`)
        .join("")
    : `<div class="emptybox"><span class="orb" aria-hidden="true"></span><b>Напоминаний пока нет</b><small>Попросите Гришу напомнить о важном.</small></div>`;
  return `<div class="screen tasks-screen">
    <div class="row tasks-forms">
      <div class="card">
        <b>Новая задача</b>
        <label class="field"><span>Что сделать?</span><input id="task-title" type="text" placeholder="Что сделать?" /></label>
        <label class="field"><span>Срок</span><input id="task-due" type="datetime-local" /></label>
        <div class="btn-row"><button class="btn pri" type="button" data-action="create-task">${icon("plus")}<span>Добавить задачу</span></button></div>
      </div>
      <div class="card">
        <b>Новое напоминание</b>
        <label class="field"><span>О чём напомнить?</span><input id="reminder-text" type="text" placeholder="О чём напомнить?" /></label>
        <label class="field"><span>Когда</span><input id="reminder-at" type="datetime-local" /></label>
        <div class="btn-row"><button class="btn pri" type="button" data-action="create-reminder">${icon("plus")}<span>Добавить напоминание</span></button></div>
        <small class="muted">Напоминания доставляются в Telegram/Web Push после настройки канала.</small>
      </div>
    </div>
    <div class="section-title">Задачи (${input.tasks.length})</div>
    <div class="cards-list tasks-list">${tasks}</div>
    <div class="section-title">Напоминания (${input.reminders.length})</div>
    <div class="cards-list reminders-list">${reminders}</div>
    ${input.programs ? programsSectionHtml(input.programs) : ""}
  </div>`;
}
