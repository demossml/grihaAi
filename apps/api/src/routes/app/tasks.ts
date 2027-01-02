import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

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

  return app;
}
