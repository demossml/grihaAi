import type { ReminderRecord, TaskRecord } from "@griha/secretary-core";
import type { SecretaryStore } from "./store.js";

export type TaskActionName = "complete" | "snooze" | "accept" | "decline" | "reopen" | "done";

export interface ApplyTaskActionInput {
  tenantId: string;
  actorUserId: string;
  action: TaskActionName;
  taskId?: string;
  reminderId?: string;
  minutes?: number;
  reason?: string;
  /** Injectable clock for tests. */
  nowIso?: string;
  source?: "api" | "telegram" | "sw";
}

export interface ApplyTaskActionResult {
  ok: boolean;
  error?: "task_not_found" | "reminder_not_found" | "forbidden" | "invalid_state" | "validation_error";
  task?: TaskRecord;
  reminder?: ReminderRecord;
}

/**
 * Single AC-checked action layer shared by HTTP routes, Telegram callbacks and
 * the service worker. Every action is evaluated for the concrete actor:
 * personal resources require ownership; room tasks follow §5 (assignee /
 * assigner / room owner can close; room editors can manage).
 */
export function applyTaskAction(store: SecretaryStore, input: ApplyTaskActionInput): ApplyTaskActionResult {
  const { tenantId, actorUserId, action } = input;
  const nowIso = input.nowIso ?? new Date().toISOString();
  const taskId = input.taskId?.trim() || undefined;
  const reminderId = input.reminderId?.trim() || undefined;

  const mapTaskError = (error?: string): ApplyTaskActionResult => ({
    ok: false,
    error: error === "not_found" ? "task_not_found" : error === "forbidden" ? "forbidden" : "invalid_state",
  });

  if (action === "snooze") {
    const minutes = input.minutes ?? 15;
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) return { ok: false, error: "validation_error" };
    const nextRunAt = new Date(Date.parse(nowIso) + minutes * 60_000).toISOString();
    if (reminderId) {
      const reminder = store.getReminder(reminderId);
      if (!reminder || reminder.tenantId !== tenantId) return { ok: false, error: "reminder_not_found" };
      if (reminder.userId !== actorUserId) return { ok: false, error: "forbidden" };
      const updated = store.updateReminder(reminder.id, tenantId, actorUserId, { status: "active", nextRunAt, clearFollowup: true });
      if (!updated) return { ok: false, error: "reminder_not_found" };
      return { ok: true, reminder: updated, ...(taskId ? (() => { const t = store.getTask(taskId); return t ? { task: t } : {}; })() : {}) };
    }
    if (!taskId) return { ok: false, error: "validation_error" };
    const task = store.getTask(taskId);
    if (!task || task.tenantId !== tenantId || !store.canEditTask(task, tenantId, actorUserId)) return { ok: false, error: "task_not_found" };
    const prefs = store.getSchedulePrefs(actorUserId);
    const reminder = store.createReminder({
      tenantId,
      userId: actorUserId,
      createdBy: actorUserId,
      text: `Напоминание: ${task.title}`,
      schedule: { kind: "once", at: nextRunAt },
      timezone: task.timezone,
      channel: prefs.defaultChannel,
      taskId: task.id,
      scope: "personal",
    });
    return { ok: true, task, reminder };
  }

  if (action === "done") {
    if (!reminderId) return { ok: false, error: "validation_error" };
    const reminder = store.getReminder(reminderId);
    if (!reminder || reminder.tenantId !== tenantId) return { ok: false, error: "reminder_not_found" };
    if (reminder.userId !== actorUserId) return { ok: false, error: "forbidden" };
    const updated = store.updateReminder(reminder.id, tenantId, actorUserId, { status: "done", clearNextRunAt: true, clearFollowup: true });
    return updated ? { ok: true, reminder: updated } : { ok: false, error: "reminder_not_found" };
  }

  if (!taskId) return { ok: false, error: "validation_error" };
  const task = store.getTask(taskId);
  if (!task || task.tenantId !== tenantId) return { ok: false, error: "task_not_found" };
  if (!store.listTasks(tenantId, actorUserId).some((item) => item.id === task.id)) return { ok: false, error: "task_not_found" };

  if (action === "accept") {
    const result = store.acceptTask(task.id, tenantId, actorUserId);
    if (result.error) return mapTaskError(result.error);
    return { ok: true, task: result.task };
  }
  if (action === "decline") {
    const result = store.declineTask(task.id, tenantId, actorUserId, input.reason);
    if (result.error) return mapTaskError(result.error);
    return { ok: true, task: result.task };
  }
  if (action === "reopen") {
    const result = store.reopenTask(task.id, tenantId, actorUserId);
    if (result.error) return mapTaskError(result.error);
    return { ok: true, task: result.task };
  }
  if (action === "complete") {
    const result = store.completeTask(task.id, tenantId, actorUserId);
    if (result.error) return mapTaskError(result.error);
    let reminder: ReminderRecord | undefined;
    if (reminderId) {
      const currentReminder = store.getReminder(reminderId);
      if (currentReminder && currentReminder.tenantId === tenantId && currentReminder.userId === actorUserId) {
        reminder = store.updateReminder(reminderId, tenantId, actorUserId, { status: "done", clearNextRunAt: true, clearFollowup: true }) ?? undefined;
      }
    }
    return { ok: true, task: result.task, ...(reminder ? { reminder } : {}) };
  }
  return { ok: false, error: "validation_error" };
}
