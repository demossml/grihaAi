import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { applyTaskAction, taskPermissions, type TaskAction } from "@griha/secretary-core";

const TaskCreate = z.object({
  title: z.string().trim().min(1).max(300),
  details: z.string().max(4000).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueAt: z.string().datetime().optional(),
  timezone: z.string().max(80).optional(),
  conversationId: z.string().min(1).optional(),
});
const TaskPatch = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  details: z.string().max(4000).optional(),
  status: z.enum(["open", "in_progress", "done", "cancelled"]).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueAt: z.string().datetime().optional(),
});
const RoomTaskCreate = z.object({
  title: z.string().trim().min(1).max(300),
  details: z.string().max(4000).optional(),
  assigneeId: z.string().min(1),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueAt: z.string().datetime().optional(),
  sourceMessageId: z.string().min(1).optional(),
});
const ReminderScheduleInput = z.union([
  z.object({ kind: z.literal("once"), at: z.string().datetime() }),
  z.object({ kind: z.literal("rrule"), rrule: z.string().min(4).max(200), dtstart: z.string().datetime() }),
]);
const ReminderCreate = z.object({
  text: z.string().trim().min(1).max(500),
  schedule: ReminderScheduleInput,
  timezone: z.string().max(80).optional(),
  channel: z.enum(["telegram", "webpush", "both"]).optional(),
  taskId: z.string().optional(),
});
const ReminderPatch = z.object({
  text: z.string().trim().min(1).max(500).optional(),
  schedule: ReminderScheduleInput.optional(),
  timezone: z.string().max(80).optional(),
  channel: z.enum(["telegram", "webpush", "both"]).optional(),
  status: z.enum(["active", "paused", "done", "cancelled"]).optional(),
});

export function createTaskRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/tasks", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, tasks: store.listTasks(user.tenantId, user.id, c.req.query("status")) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/tasks", async (c) => {
    try {
      const user = appUser(c);
      const parsed = TaskCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.conversationId) {
        const conv = store.getConversation(parsed.data.conversationId);
        if (!conv || conv.tenantId !== user.tenantId || !store.canAccessConversation(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
        if (store.getConversationRole(conv.id, user.id) === "viewer") throw new AppError(403, "conversation_read_only");
      }
      const task = store.createTask({
        tenantId: user.tenantId,
        userId: user.id,
        title: parsed.data.title,
        ...(parsed.data.details ? { details: parsed.data.details } : {}),
        ...(parsed.data.priority ? { priority: parsed.data.priority } : {}),
        ...(parsed.data.dueAt ? { dueAt: parsed.data.dueAt } : {}),
        ...(parsed.data.timezone ? { timezone: parsed.data.timezone } : { timezone: user.timezone ?? "Europe/Moscow" }),
        source: "pwa",
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.create", targetType: "task", targetId: task.id });
      return c.json({ ok: true, task });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/tasks/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = TaskPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const task = store.updateTask(c.req.param("id"), user.tenantId, user.id, parsed.data);
      if (!task) throw new AppError(404, "task_not_found");
      return c.json({ ok: true, task });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/tasks/:id", (c) => {
    try {
      const user = appUser(c);
      if (!store.deleteTask(c.req.param("id"), user.tenantId, user.id)) throw new AppError(404, "task_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/reminders", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, reminders: store.listReminders(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/reminders", async (c) => {
    try {
      const user = appUser(c);
      const parsed = ReminderCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const schedule = parsed.data.schedule;
      const nextRunAt = schedule.kind === "once" ? schedule.at : schedule.dtstart;
      const reminder = store.createReminder({
        tenantId: user.tenantId,
        userId: user.id,
        text: parsed.data.text,
        schedule,
        nextRunAt,
        ...(parsed.data.timezone ? { timezone: parsed.data.timezone } : { timezone: user.timezone ?? "Europe/Moscow" }),
        ...(parsed.data.channel ? { channel: parsed.data.channel } : {}),
        ...(parsed.data.taskId ? { taskId: parsed.data.taskId } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "reminder.create", targetType: "reminder", targetId: reminder.id });
      return c.json({ ok: true, reminder });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/reminders/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = ReminderPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const schedule = parsed.data.schedule;
      const reminder = store.updateReminder(c.req.param("id"), user.tenantId, user.id, {
        ...parsed.data,
        ...(schedule ? { nextRunAt: schedule.kind === "once" ? schedule.at : schedule.dtstart } : {}),
      });
      if (!reminder) throw new AppError(404, "reminder_not_found");
      return c.json({ ok: true, reminder });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/reminders/:id/snooze", async (c) => {
    try {
      const user = appUser(c);
      const parsed = z.object({ minutes: z.number().int().min(1).max(7 * 24 * 60) }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const nextRunAt = new Date(Date.now() + parsed.data.minutes * 60_000).toISOString();
      const reminder = store.updateReminder(c.req.param("id"), user.tenantId, user.id, { status: "active", nextRunAt });
      if (!reminder) throw new AppError(404, "reminder_not_found");
      return c.json({ ok: true, reminder });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/reminders/:id", (c) => {
    try {
      const user = appUser(c);
      if (!store.deleteReminder(c.req.param("id"), user.tenantId, user.id)) throw new AppError(404, "reminder_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/tasks/:id/accept", (c) => runTaskAction(store, c, "accept"));
  app.post("/tasks/:id/decline", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
    return runTaskAction(store, c, "decline", body.reason);
  });
  app.post("/tasks/:id/status", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { status?: string };
    const map: Record<string, TaskAction> = { in_progress: "start", done: "complete", open: "reopen", cancelled: "cancel" };
    const action = body.status ? map[body.status] : undefined;
    if (!action) return appErrorResponse(new AppError(400, "validation_error"));
    return runTaskAction(store, c, action);
  });

  app.post("/tasks/:id/comments", async (c) => {
    try {
      const user = appUser(c);
      const parsed = z.object({ text: z.string().trim().min(1).max(2000) }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const task = store.getTask(c.req.param("id"));
      if (!task || task.tenantId !== user.tenantId) throw new AppError(404, "task_not_found");
      const roomRole = task.roomId ? store.getConversationRole(task.roomId, user.id) : null;
      if (!taskPermissions(task, { userId: user.id, roomRole }).canComment) throw new AppError(403, "forbidden");
      const event = store.addTaskEvent({ taskId: task.id, tenantId: user.tenantId, actorId: user.id, type: "commented", payload: { text: parsed.data.text } });
      return c.json({ ok: true, event });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/rooms/:id/tasks", (c) => {
    try {
      const user = appUser(c);
      const roomId = c.req.param("id");
      const conv = store.getConversation(roomId);
      if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "room_not_found");
      if (store.getConversationRole(roomId, user.id) === null) throw new AppError(403, "room_forbidden");
      const tasks = store.listTasks(user.tenantId, user.id, c.req.query("status") ?? undefined).filter((t) => (t.roomId ?? t.conversationId) === roomId && t.visibility === "room");
      return c.json({ ok: true, tasks });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/rooms/:id/tasks", async (c) => {
    try {
      const user = appUser(c);
      const roomId = c.req.param("id");
      const conv = store.getConversation(roomId);
      if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "room_not_found");
      const role = store.getConversationRole(roomId, user.id);
      if (role === null || role === "viewer") throw new AppError(403, "room_forbidden");
      const parsed = RoomTaskCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const members = store.listConversationMembers(roomId).map((m) => m.userId);
      if (!members.includes(parsed.data.assigneeId)) throw new AppError(409, "assignee_not_in_room");
      if (parsed.data.sourceMessageId) {
        const existing = store.findTaskBySourceMessage(user.tenantId, roomId, parsed.data.sourceMessageId);
        if (existing) return c.json({ ok: true, task: existing, deduplicated: true });
      }
      const task = store.createTask({
        tenantId: user.tenantId,
        userId: user.id,
        title: parsed.data.title,
        ...(parsed.data.details ? { details: parsed.data.details } : {}),
        ...(parsed.data.dueDate ? { dueDate: parsed.data.dueDate } : {}),
        ...(parsed.data.dueAt ? { dueAt: parsed.data.dueAt } : {}),
        ...(parsed.data.dueDate && !parsed.data.dueAt ? { allDay: true } : {}),
        kind: "order",
        roomId,
        assignerId: user.id,
        assigneeId: parsed.data.assigneeId,
        visibility: "room",
        ...(parsed.data.sourceMessageId ? { sourceMessageId: parsed.data.sourceMessageId } : {}),
        timezone: user.timezone ?? "Europe/Moscow",
        source: "room",
      });
      store.addTaskEvent({ taskId: task.id, tenantId: user.tenantId, actorId: user.id, type: "created" });
      store.addTaskEvent({ taskId: task.id, tenantId: user.tenantId, actorId: user.id, type: "assigned", payload: { assigneeId: parsed.data.assigneeId } });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "room_task.create", targetType: "task", targetId: task.id });
      return c.json({ ok: true, task }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/messages/:id/read", (c) => {
    try {
      const user = appUser(c);
      const msg = store.getMessage(c.req.param("id"));
      if (!msg) throw new AppError(404, "message_not_found");
      const conv = store.getConversation(msg.conversationId);
      if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "message_not_found");
      if (!store.canAccessConversation(msg.conversationId, user.tenantId, user.id)) throw new AppError(403, "forbidden");
      const readAt = store.markMessageRead(msg.id, user.id);
      return c.json({ ok: true, readAt });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/conversations/:id/receipts", (c) => {
    try {
      const user = appUser(c);
      const conv = store.getConversation(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "conversation_not_found");
      if (!store.canAccessConversation(conv.id, user.tenantId, user.id)) throw new AppError(403, "forbidden");
      return c.json({ ok: true, receipts: store.listMessageReceipts(user.tenantId, conv.id, 50) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}

async function runTaskAction(store: SecretaryStore, c: Context, action: TaskAction, reason?: string): Promise<Response> {
  try {
    const user = appUser(c);
    const task = store.getTask(c.req.param("id") ?? "");
    if (!task || task.tenantId !== user.tenantId) throw new AppError(404, "task_not_found");
    const roomId = task.roomId ?? task.conversationId ?? null;
    const roomRole = roomId ? store.getConversationRole(roomId, user.id) : null;
    const result = applyTaskAction(task, action, { userId: user.id, roomRole }, new Date().toISOString(), reason);
    if (!result.ok) {
      if (result.code === "forbidden") throw new AppError(403, "forbidden");
      if (result.code === "reason_required") throw new AppError(400, "decline_reason_required");
      throw new AppError(409, "invalid_transition");
    }
    const updated = store.updateTaskFields(task.id, user.tenantId, user.id, result.patch);
    if (!updated) throw new AppError(404, "task_not_found");
    store.addTaskEvent({ taskId: task.id, tenantId: user.tenantId, actorId: user.id, type: action === "accept" ? "accepted" : action === "decline" ? "declined" : action === "complete" ? "completed" : action === "reopen" ? "reopened" : action === "cancel" ? "cancelled" : "status_changed", payload: { from: task.status, to: result.next } });
    store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: `task.${action}`, targetType: "task", targetId: task.id });
    return c.json({ ok: true, task: updated });
  } catch (error) {
    return appErrorResponse(error);
  }
}
