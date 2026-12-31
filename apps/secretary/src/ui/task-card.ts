/**
 * W11.6: безопасный рендер карточки поручения из ui_json-пейлоада.
 * Строгий whitelist полей, никакого HTML из payload.
 */
import { esc } from "../lib/html.js";

export interface TaskCardPayload {
  type: "task_card";
  taskId: string;
  title: string;
  status: "open" | "accepted" | "in_progress" | "done" | "declined" | "cancelled";
  assigneeName?: string;
  dueDate?: string;
  permission: { accept: boolean; decline: boolean; complete: boolean };
}

export interface TaskCardView {
  task: { id: string; title: string; status: string; dueDate?: string; assigneeName?: string };
  canAccept: boolean;
  canDecline: boolean;
  canComplete: boolean;
}

const ID_RE = /^[\w:-]{1,80}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["open", "accepted", "in_progress", "done", "declined", "cancelled"] as const;

function asString(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

/** Возвращает null, если пейлоад невалиден — тогда карточка не рисуется. */
export function sanitizeTaskCard(raw: unknown): TaskCardPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  if (data.type !== "task_card") return null;
  const taskId = asString(data.taskId, 80);
  if (!taskId || !ID_RE.test(taskId)) return null;
  const title = asString(data.title, 200);
  if (!title) return null;
  const status = typeof data.status === "string" && (STATUSES as readonly string[]).includes(data.status) ? (data.status as TaskCardPayload["status"]) : "open";
  const assigneeName = asString(data.assigneeName, 120);
  const dueDate = typeof data.dueDate === "string" && DATE_RE.test(data.dueDate) ? data.dueDate : undefined;
  const permissionRaw = data.permission && typeof data.permission === "object" && !Array.isArray(data.permission) ? (data.permission as Record<string, unknown>) : {};
  const permission = {
    accept: permissionRaw.accept === true,
    decline: permissionRaw.decline === true,
    complete: permissionRaw.complete === true,
  };
  return {
    type: "task_card",
    taskId,
    title,
    status,
    permission,
    ...(assigneeName ? { assigneeName } : {}),
    ...(dueDate ? { dueDate } : {}),
  };
}

const STATUS_LABEL: Record<TaskCardPayload["status"], string> = {
  open: "открыто",
  accepted: "принято",
  in_progress: "в работе",
  done: "готово",
  declined: "отклонено",
  cancelled: "отменено",
};

export function taskCardMessageHtml(raw: unknown): string {
  const payload = sanitizeTaskCard(raw);
  if (!payload) return "";
  const done = payload.status === "done";
  const label = STATUS_LABEL[payload.status];
  const head = `<div class="gcard-head"><span class="orb orb-sm" aria-hidden="true"></span><b>Гриша · задача обновлена</b></div>`;
  const title = `<div class="gcard-title">${done ? "<s>" : ""}${esc(payload.title)}${done ? "</s>" : ""}</div>`;
  const status = `<div class="gcard-status"><span aria-hidden="true">→</span> ${esc(label)}</div>`;
  const meta = payload.assigneeName || payload.dueDate
    ? `<small class="gcard-meta">${payload.assigneeName ? `${done ? "Отмечено" : "Исполнитель"}: ${esc(payload.assigneeName)}` : ""}${payload.assigneeName && payload.dueDate ? " · " : ""}${payload.dueDate ? `срок ${esc(payload.dueDate)}` : ""}</small>`
    : "";
  const pills = `<div class="gcard-pills"><span class="pill ${payload.status === "open" ? "neu" : payload.status === "declined" || payload.status === "cancelled" ? "err" : "ok"}">${esc(label)}</span><span class="pill neu">задача</span></div>`;
  const actions: string[] = [];
  if (payload.permission.accept && payload.status === "open") actions.push(`<button class="btn small" type="button" data-action="task-accept" data-task-id="${esc(payload.taskId)}">Принять</button>`);
  if (payload.permission.decline && payload.status === "open") actions.push(`<button class="btn small sec" type="button" data-action="task-decline" data-task-id="${esc(payload.taskId)}">Отклонить</button>`);
  if (payload.permission.complete && !done && payload.status !== "declined" && payload.status !== "cancelled") actions.push(`<button class="btn small" type="button" data-action="task-complete" data-task-id="${esc(payload.taskId)}">Готово</button>`);
  actions.push(`<button class="btn small ghost" type="button" data-action="task-open" data-task-id="${esc(payload.taskId)}">Открыть</button>`);
  const actionsHtml = `<div class="task-card-actions">${actions.join("")}</div>`;
  return `<div class="gcard task-card" role="group" aria-label="Поручение ${esc(payload.taskId)}">${head}${title}${status}${meta}${pills}${actionsHtml}</div>`;
}
