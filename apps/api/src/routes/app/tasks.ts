import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { localYMD } from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const TaskCreate = z.object({
  title: z.string().trim().min(1).max(300),
  details: z.string().max(4000).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueAt: z.string().datetime().optional(),
  timezone: z.string().max(80).optional(),
  conversationId: z.string().min(1).optional(),
  roomId: z.string().min(1).optional(),
  assigneeUserId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});
const TaskPatch = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  details: z.string().max(4000).optional(),
  status: z.enum(["open", "in_progress", "done", "cancelled"]).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueAt: z.string().datetime().optional(),
  assigneeUserId: z.string().min(1).nullable().optional(),
  version: z.number().int().min(1).optional(),
});
const TaskAction = z.object({
  reason: z.string().max(500).optional(),
  version: z.number().int().min(1).optional(),
});
const ReminderBeforeInput = z.object({
  days: z.number().int().min(0).max(30).optional(),
  hours: z.number().int().min(0).max(720).optional(),
  minutes: z.number().int().min(0).max(43200).optional(),
});
const ReminderScheduleInput = z.union([
  z.object({ kind: z.literal("once"), at: z.string().datetime() }),
  z.object({ kind: z.literal("rrule"), rrule: z.string().min(4).max(200), dtstart: z.string().datetime() }),
]);
const ReminderCreate = z.object({
  text: z.string().trim().min(1).max(500),
  schedule: ReminderScheduleInput.optional(),
  kind: z.enum(["absolute", "relative"]).optional(),
  before: ReminderBeforeInput.optional(),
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
  before: ReminderBeforeInput.optional(),
});
const EventCreate = z.object({
  title: z.string().trim().min(1).max(300),
  details: z.string().max(4000).optional(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  allDay: z.boolean().optional(),
  timezone: z.string().max(80).optional(),
  location: z.string().max(300).optional(),
  roomId: z.string().min(1).optional(),
  conversationId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});
const EventPatch = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  details: z.string().max(4000).optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  allDay: z.boolean().optional(),
  location: z.string().max(300).optional(),
  status: z.enum(["scheduled", "cancelled"]).optional(),
  version: z.number().int().min(1).optional(),
});
const SchedulePrefsPatch = z.object({
  quietStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  quietEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  digestAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  defaultChannel: z.enum(["telegram", "webpush", "both"]).optional(),
  followupAfterMin: z.number().int().min(0).max(1440).optional(),
});

const MAX_RANGE_MS = 62 * 24 * 60 * 60 * 1000;

function versionConflict(currentVersion: number): AppError {
  return new AppError(409, "version_conflict", { currentVersion });
}

export function createTaskRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  /** Проверка комнаты: существует, тот же тенант, актор — участник; для записи — owner/editor. */
  const requireRoom = (roomId: string, tenantId: string, userId: string, write: boolean): void => {
    const conv = store.getConversation(roomId);
    if (!conv || conv.tenantId !== tenantId || conv.kind !== "group") throw new AppError(404, "conversation_not_found");
    const role = store.getEffectiveConversationRole(roomId, userId);
    if (role === null) throw new AppError(404, "conversation_not_found");
    if (write && role === "viewer") throw new AppError(403, "conversation_read_only");
  };

  /** Исполнитель поручения: обязана быть комната; исполнитель — участник и не viewer. */
  const requireAssignee = (roomId: string | undefined, assigneeUserId: string, tenantId: string): void => {
    if (!roomId) throw new AppError(400, "validation_error", { reason: "assignee_requires_room" });
    const role = store.getEffectiveConversationRole(roomId, assigneeUserId);
    if (role === null) throw new AppError(400, "assignee_not_room_member", { roomId, assigneeUserId });
    if (role === "viewer") throw new AppError(400, "assignee_is_viewer", { roomId, assigneeUserId });
    void tenantId;
  };

  app.get("/tasks", (c) => {
    try {
      const user = appUser(c);
      const statusParam = c.req.query("status");
      const scopeParam = c.req.query("scope");
      if (scopeParam && scopeParam !== "mine" && scopeParam !== "rooms" && scopeParam !== "all") throw new AppError(400, "validation_error");
      const tasks = store.listTasksFiltered(user.tenantId, user.id, {
        ...(statusParam ? { status: statusParam.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
        ...(scopeParam ? { scope: scopeParam as "mine" | "rooms" | "all" } : {}),
        ...(c.req.query("from") ? { from: c.req.query("from")! } : {}),
        ...(c.req.query("to") ? { to: c.req.query("to")! } : {}),
      });
      const now = Date.now();
      return c.json({
        ok: true,
        tasks: tasks.map((t) => ({ ...t, overdue: t.status !== "done" && t.status !== "cancelled" && Boolean(t.dueAt && new Date(t.dueAt).getTime() < now) })),
      });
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
        if (store.getEffectiveConversationRole(conv.id, user.id) === "viewer") throw new AppError(403, "conversation_read_only");
      }
      let roomId = parsed.data.roomId;
      if (roomId) requireRoom(roomId, user.tenantId, user.id, true);
      else if (parsed.data.conversationId) {
        const conv = store.getConversation(parsed.data.conversationId);
        if (conv?.kind === "group") {
          requireRoom(conv.id, user.tenantId, user.id, true);
          roomId = conv.id;
        }
      }
      if (parsed.data.assigneeUserId) requireAssignee(roomId, parsed.data.assigneeUserId, user.tenantId);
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
        ...(roomId ? { roomId } : {}),
        ...(parsed.data.assigneeUserId ? { assigneeUserId: parsed.data.assigneeUserId, assignedByUserId: user.id } : {}),
        ...(parsed.data.idempotencyKey ? { idempotencyKey: parsed.data.idempotencyKey } : {}),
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
      const id = c.req.param("id");
      const cur = store.getTask(id);
      if (!cur || cur.tenantId !== user.tenantId) throw new AppError(404, "task_not_found");
      if (parsed.data.assigneeUserId) requireAssignee(cur.roomId, parsed.data.assigneeUserId, user.tenantId);
      const { assigneeUserId, ...rest } = parsed.data;
      const patch = { ...rest, ...(assigneeUserId ? { assigneeUserId } : {}) };
      const res = store.updateTaskActor(id, user.tenantId, user.id, patch);
      if (!res.ok) {
        if (res.reason === "not_found") throw new AppError(404, "task_not_found");
        if (res.reason === "forbidden") {
          // viewer комнаты/общего чата: как и раньше — 404 (не раскрываем существование чужой записи)
          const convId = cur.roomId ?? cur.conversationId;
          if (convId && store.getEffectiveConversationRole(convId, user.id) === "viewer") throw new AppError(404, "task_not_found");
          throw new AppError(403, "forbidden");
        }
        throw versionConflict(res.currentVersion ?? 0);
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.update", targetType: "task", targetId: id });
      return c.json({ ok: true, task: res.task });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  for (const action of ["accept", "decline", "complete", "reopen"] as const) {
    app.post(`/tasks/:id/${action}`, async (c) => {
      try {
        const user = appUser(c);
        const parsed = TaskAction.safeParse(await c.req.json().catch(() => ({})));
        if (!parsed.success) throw new AppError(400, "validation_error");
        const id = c.req.param("id");
        const res = store.taskAction(id, user.tenantId, user.id, action, {
          ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
          ...(parsed.data.version !== undefined ? { version: parsed.data.version } : {}),
        });
        if (!res.ok) {
          if (res.reason === "not_found") throw new AppError(404, "task_not_found");
          if (res.reason === "forbidden") throw new AppError(403, "forbidden");
          if (res.reason === "invalid_state") throw new AppError(400, "validation_error", { reason: "invalid_state" });
          throw versionConflict(res.currentVersion ?? 0);
        }
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: `task.${action}`, targetType: "task", targetId: id });
        return c.json({ ok: true, task: res.task });
      } catch (error) {
        return appErrorResponse(error);
      }
    });
  }

  app.delete("/tasks/:id", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => ({}));
      const parsed = TaskAction.safeParse(body ?? {});
      const res = store.cancelTask(c.req.param("id"), user.tenantId, user.id, parsed.success && parsed.data.version !== undefined ? { version: parsed.data.version } : {});
      if (!res.ok) {
        if (res.reason === "not_found") throw new AppError(404, "task_not_found");
        if (res.reason === "forbidden") throw new AppError(403, "forbidden");
        if (res.reason === "version_conflict") throw versionConflict(res.currentVersion ?? 0);
        throw new AppError(400, "validation_error");
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.cancel", targetType: "task", targetId: res.task.id });
      return c.json({ ok: true, task: res.task });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  // ---------- events & calendar ----------
  const parseRange = (fromRaw: string | undefined, toRaw: string | undefined): { from: string; to: string } => {
    const to = toRaw ? new Date(toRaw) : new Date(Date.now() + 7 * 86_400_000);
    const from = fromRaw ? new Date(fromRaw) : new Date();
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) throw new AppError(400, "validation_error");
    if (to.getTime() < from.getTime() || to.getTime() - from.getTime() > MAX_RANGE_MS) throw new AppError(400, "validation_error", { reason: "range_too_large" });
    return { from: from.toISOString(), to: to.toISOString() };
  };

  app.get("/events", (c) => {
    try {
      const user = appUser(c);
      const { from, to } = parseRange(c.req.query("from"), c.req.query("to"));
      return c.json({ ok: true, events: store.listCalendarEvents(user.tenantId, user.id, from, to) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/events", async (c) => {
    try {
      const user = appUser(c);
      const parsed = EventCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (new Date(parsed.data.endsAt).getTime() < new Date(parsed.data.startsAt).getTime()) throw new AppError(400, "validation_error", { reason: "ends_before_starts" });
      let roomId = parsed.data.roomId;
      if (roomId) requireRoom(roomId, user.tenantId, user.id, true);
      else if (parsed.data.conversationId) {
        const conv = store.getConversation(parsed.data.conversationId);
        if (conv && conv.tenantId === user.tenantId && conv.kind === "group") {
          requireRoom(conv.id, user.tenantId, user.id, true);
          roomId = conv.id;
        }
      }
      const event = store.createCalendarEvent({
        tenantId: user.tenantId,
        userId: user.id,
        title: parsed.data.title,
        startsAt: parsed.data.startsAt,
        endsAt: parsed.data.endsAt,
        ...(parsed.data.allDay ? { allDay: true } : {}),
        ...(parsed.data.timezone ? { timezone: parsed.data.timezone } : { timezone: user.timezone ?? "Europe/Moscow" }),
        ...(parsed.data.details ? { details: parsed.data.details } : {}),
        ...(parsed.data.location ? { location: parsed.data.location } : {}),
        ...(roomId ? { roomId } : {}),
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
        source: "pwa",
        ...(parsed.data.idempotencyKey ? { idempotencyKey: parsed.data.idempotencyKey } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "event.create", targetType: "event", targetId: event.id });
      return c.json({ ok: true, event });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/events/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = EventPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const res = store.updateEventActor(c.req.param("id"), user.tenantId, user.id, parsed.data);
      if (!res.ok) {
        if (res.reason === "not_found") throw new AppError(404, "event_not_found");
        if (res.reason === "forbidden") throw new AppError(403, "forbidden");
        if (res.reason === "invalid_state") throw new AppError(400, "validation_error", { reason: "ends_before_starts" });
        throw versionConflict(res.currentVersion ?? 0);
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "event.update", targetType: "event", targetId: res.event.id });
      return c.json({ ok: true, event: res.event });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/events/:id/cancel", async (c) => {
    try {
      const user = appUser(c);
      const parsed = TaskAction.safeParse((await c.req.json().catch(() => ({}))) ?? {});
      const res = store.updateEventActor(c.req.param("id"), user.tenantId, user.id, {
        status: "cancelled",
        ...(parsed.success && parsed.data.version !== undefined ? { version: parsed.data.version } : {}),
      });
      if (!res.ok) {
        if (res.reason === "not_found") throw new AppError(404, "event_not_found");
        if (res.reason === "forbidden") throw new AppError(403, "forbidden");
        if (res.reason === "version_conflict") throw versionConflict(res.currentVersion ?? 0);
        throw new AppError(400, "validation_error");
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "event.cancel", targetType: "event", targetId: res.event.id });
      return c.json({ ok: true, event: res.event });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/events/:id", async (c) => {
    try {
      const user = appUser(c);
      const res = store.updateEventActor(c.req.param("id"), user.tenantId, user.id, { status: "cancelled" });
      if (!res.ok) {
        if (res.reason === "not_found") throw new AppError(404, "event_not_found");
        if (res.reason === "forbidden") throw new AppError(403, "forbidden");
        throw new AppError(400, "validation_error");
      }
      return c.json({ ok: true, event: res.event });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/calendar", (c) => {
    try {
      const user = appUser(c);
      const { from, to } = parseRange(c.req.query("from"), c.req.query("to"));
      const tz = user.timezone ?? "Europe/Moscow";
      const events = store.listCalendarEvents(user.tenantId, user.id, from, to);
      const tasks = store.listTasksFiltered(user.tenantId, user.id, { from, to }).filter((t) => t.status !== "cancelled");
      const days = new Map<string, { date: string; events: typeof events; tasks: typeof tasks; reminders: Array<{ id: string; text: string; nextRunAt?: string; status: string }> }>();
      const bucket = (iso: string) => {
        const date = localYMD(iso, tz);
        let d = days.get(date);
        if (!d) {
          d = { date, events: [], tasks: [], reminders: [] };
          days.set(date, d);
        }
        return d;
      };
      for (const e of events) {
        const a = localYMD(e.startsAt, tz);
        const b = localYMD(e.endsAt, tz);
        const d = bucket(e.startsAt);
        d.events.push(e);
        if (a !== b) {
          // Событие через полночь: показываем в обоих днях (для сетки).
          bucket(new Date(new Date(e.startsAt).getTime() + 86_400_000).toISOString()).events.push(e);
        }
      }
      for (const t of tasks) if (t.dueAt) bucket(t.dueAt).tasks.push(t);
      for (const r of store.listReminders(user.tenantId, user.id)) {
        if (r.status === "active" && r.nextRunAt && r.nextRunAt >= from && r.nextRunAt <= to) {
          bucket(r.nextRunAt).reminders.push({ id: r.id, text: r.text, status: r.status, ...(r.nextRunAt ? { nextRunAt: r.nextRunAt } : {}) });
        }
      }
      return c.json({ ok: true, timezone: tz, from, to, days: [...days.values()].sort((x, y) => (x.date < y.date ? -1 : 1)) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  // ---------- schedule prefs ----------
  app.get("/schedule-prefs", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, prefs: store.getSchedulePrefs(user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/schedule-prefs", async (c) => {
    try {
      const user = appUser(c);
      const parsed = SchedulePrefsPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      return c.json({ ok: true, prefs: store.updateSchedulePrefs(user.id, parsed.data) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  // ---------- reminders ----------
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
      const tz = parsed.data.timezone ?? user.timezone ?? "Europe/Moscow";
      if (parsed.data.kind === "relative") {
        if (!parsed.data.taskId || !parsed.data.before) throw new AppError(400, "validation_error", { reason: "relative_requires_task_and_before" });
        const task = store.getTask(parsed.data.taskId);
        if (!task || task.tenantId !== user.tenantId || task.userId !== user.id) throw new AppError(404, "task_not_found");
        if (!task.dueAt) throw new AppError(400, "validation_error", { reason: "task_has_no_due" });
        const before = parsed.data.before;
        const totalMin = (before.days ?? 0) * 1440 + (before.hours ?? 0) * 60 + (before.minutes ?? 0);
        if (totalMin > 30 * 1440) throw new AppError(400, "validation_error", { reason: "before_too_large" });
        const nextRunAt = new Date(new Date(task.dueAt).getTime() - totalMin * 60_000).toISOString();
        const reminder = store.createReminder({
          tenantId: user.tenantId,
          userId: user.id,
          text: parsed.data.text,
          schedule: { kind: "once", at: nextRunAt },
          nextRunAt,
          timezone: tz,
          ...(parsed.data.channel ? { channel: parsed.data.channel } : {}),
          taskId: task.id,
          kind: "relative",
          before,
        });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "reminder.create", targetType: "reminder", targetId: reminder.id });
        return c.json({ ok: true, reminder });
      }
      if (!parsed.data.schedule) throw new AppError(400, "validation_error", { reason: "schedule_required" });
      const schedule = parsed.data.schedule;
      const nextRunAt = schedule.kind === "once" ? schedule.at : schedule.dtstart;
      const reminder = store.createReminder({
        tenantId: user.tenantId,
        userId: user.id,
        text: parsed.data.text,
        schedule,
        nextRunAt,
        timezone: tz,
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
      const id = c.req.param("id");
      const schedule = parsed.data.schedule;
      if (parsed.data.status) {
        const set = store.setReminderStatus(id, user.tenantId, user.id, parsed.data.status);
        if (!set) throw new AppError(404, "reminder_not_found");
      }
      const { status: _status, ...rest } = parsed.data;
      const reminder = store.updateReminder(id, user.tenantId, user.id, {
        ...rest,
        ...(schedule ? { nextRunAt: schedule.kind === "once" ? schedule.at : schedule.dtstart } : {}),
      });
      if (!reminder) throw new AppError(404, "reminder_not_found");
      return c.json({ ok: true, reminder });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/reminders/:id/done", (c) => {
    try {
      const user = appUser(c);
      const reminder = store.completeReminder(c.req.param("id"), user.tenantId, user.id);
      if (!reminder) throw new AppError(404, "reminder_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "reminder.done", targetType: "reminder", targetId: reminder.id });
      return c.json({ ok: true, reminder });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/reminders/:id/snooze", async (c) => {
    try {
      const user = appUser(c);
      const parsed = z.object({ minutes: z.number().int().min(1).max(7 * 24 * 60).optional() }).safeParse((await c.req.json().catch(() => ({}))) ?? {});
      if (!parsed.success) throw new AppError(400, "validation_error");
      const reminder = store.snoozeReminder(c.req.param("id"), user.tenantId, user.id, parsed.data.minutes ?? 15);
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
