/**
 * W12: уведомления о задачах и поручениях.
 * Идемпотентность — через idempotency_key (уникальный индекс notifications(tenant_id, idempotency_key)).
 */
import type { SecretaryStore } from "@griha/secretary-data";
import type { TaskRecord } from "@griha/secretary-core";

export type TaskNotifyEvent = "assigned" | "accepted" | "declined" | "done" | "comment" | "due_soon" | "overdue";

export interface NotifyTaskOptions {
  actorId?: string;
  date?: string;
  comment?: string;
}

function verb(event: TaskNotifyEvent): string {
  switch (event) {
    case "assigned": return "Вам поручена задача";
    case "accepted": return "Поручение принято";
    case "declined": return "Поручение отклонено";
    case "done": return "Поручение выполнено";
    case "comment": return "Новый комментарий к задаче";
    case "due_soon": return "Срок задачи истекает";
    case "overdue": return "Задача просрочена";
  }
}

/** Адресат уведомления: для assigned — исполнитель, для остальных — постановщик. */
export function taskNotifyRecipient(task: TaskRecord, event: TaskNotifyEvent, actorId?: string): string | null {
  if (event === "assigned") return task.assigneeId ?? null;
  const author = task.assignerId ?? task.userId;
  if (event === "comment") return actorId === task.assigneeId ? author : (task.assigneeId ?? author);
  return author;
}

export function taskNotifyKey(task: TaskRecord, event: TaskNotifyEvent, date?: string): string {
  return event === "due_soon" || event === "overdue" ? `task:${task.id}:${event}:${date ?? ""}` : `task:${task.id}:${event}`;
}

/** Ставит уведомление в очередь; возвращает false, если дубль или адресат совпал с актором. */
export function notifyTaskEvent(store: SecretaryStore, task: TaskRecord, event: TaskNotifyEvent, options: NotifyTaskOptions = {}): boolean {
  const recipientId = taskNotifyRecipient(task, event, options.actorId);
  if (!recipientId) return false;
  if (event !== "assigned" && recipientId === options.actorId) return false;
  if (event === "assigned" && recipientId === (options.actorId ?? task.assignerId)) return false;
  const recipient = store.getUser(recipientId);
  if (!recipient || recipient.tenantId !== task.tenantId) return false;
  const channels: Array<"telegram" | "webpush"> = event === "comment" ? ["webpush"] : recipient.telegramId ? ["webpush", "telegram"] : ["webpush"];
  const dueSuffix = task.dueDate ? ` · до ${task.dueDate}` : task.dueAt ? ` · до ${task.dueAt.slice(0, 16).replace("T", " ")}` : "";
  const body = event === "comment" ? `${task.title}${options.comment ? `: ${options.comment.slice(0, 120)}` : ""}` : `${task.title}${dueSuffix}`;
  const result = store.createNotification({
    tenantId: task.tenantId,
    userId: recipientId,
    kind: "task",
    channels,
    payload: { title: verb(event), body, url: `/task/${task.id}`, tag: `task-${task.id}`, data: { taskId: task.id, event } },
    idempotencyKey: taskNotifyKey(task, event, options.date),
  });
  return result.created;
}

/**
 * W12.3: фоновая проверка сроков.
 * Возвращает количество поставленных уведомлений и список созданных повторяющихся задач.
 */
export function runTasksTick(store: SecretaryStore, now: Date = new Date()): { dueSoon: number; overdue: number; recurred: number } {
  const nowMs = now.getTime();
  const today = now.toISOString().slice(0, 10);
  let dueSoon = 0;
  let overdue = 0;
  const rows = store.listAllActiveTasksWithDue();
  for (const task of rows) {
    const dueIso = task.dueAt ?? (task.dueDate ? `${task.dueDate}T09:00:00.000Z` : null);
    if (!dueIso) continue;
    const dueMs = Date.parse(dueIso);
    if (!Number.isFinite(dueMs)) continue;
    const diff = dueMs - nowMs;
    if (diff > 0 && diff <= 24 * 3_600_000) {
      if (notifyTaskEvent(store, task, "due_soon", { date: task.dueDate ?? today })) dueSoon += 1;
    } else if (diff < 0) {
      if (notifyTaskEvent(store, task, "overdue", { date: today })) overdue += 1;
    }
  }
  return { dueSoon, overdue, recurred: 0 };
}
