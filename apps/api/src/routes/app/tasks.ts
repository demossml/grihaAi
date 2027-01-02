import { Hono } from "hono";
import { z } from "zod";
import { applyTaskAction, type SecretaryStore } from "@griha/secretary-data";
import type { TaskRecord, ReminderBefore } from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { assertTaskActionToken } from "../../app/notifications/task-action.js";

const TaskCreate = z.object({
  title: z.string().trim().min(1).max(300),
  details: z.string().max(4000).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueAt: z.string().datetime().optional(),
  timezone: z.string().max(80).optional(),
  conversationId: z.string().min(1).optional(),
  roomId: z.string().min(1).optional(),
  assigneeUserId: z.string().min(1).optional(),
  idempotencyKey: z.string().max(120).optional(),
});
const TaskPatch = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  details: z.string().max(4000).optional(),
  status: z.enum(["open", "in_progress", "done", "cancelled"]).optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueAt: z.string().datetime().optional(),
  assigneeUserId: z.string().min(1).nullable().optional(),
  version: z.number().int().positive().optional(),
});
const ReminderScheduleInput = z.union([
  z.object({ kind: z.literal("once"), at: z.string().datetime() }),
  z.object({ kind: z.literal("rrule"), rrule: z.string().min(4).max(200), dtstart: z.string().datetime() }),
]);
const ReminderBeforeSchema = z.object({
  days: z.number().int().min(0).max(30).optional(),
  hours: z.number().int().min(0).max(720).optional(),
  minutes: z.number().int().min(0).max(43200).optional(),
});
const ReminderCreate = z.object({
  text: z.string().trim().min(1).max(500),
  schedule: ReminderScheduleInput.optional(),
  kind: z.enum(["absolute", "relative"]).optional(),
  before: ReminderBeforeSchema.optional(),
  timezone: z.string().max(80).optional(),
  channel: z.enum(["telegram", "webpush", "both"]).optional(),
  taskId: z.string().optional(),
  conversationId: z.string().optional(),
  scope: z.enum(["personal", "chat"]).optional(),
});
const ReminderPatch = z.object({
  text: z.string().trim().min(1).max(500).optional(),
  schedule: ReminderScheduleInput.optional(),
  before: ReminderBeforeSchema.optional(),
  kind: z.enum(["absolute", "relative"]).optional(),
  timezone: z.string().max(80).optional(),
  channel: z.enum(["telegram", "webpush", "both"]).optional(),
  status: z.enum(["active", "paused", "done", "cancelled"]).optional(),
});

function nowIso(store: SecretaryStore): string {
  return new Date().toISOString();
}

function taskJson(task: TaskRecord, now = new Date().toISOString()): Record<string, unknown> {
  return {
    ...task,
    overdue: Boolean(task.dueAt && task.dueAt < now && (task.status === "open" || task.status === "in_progress")),
  };
}

function resolveRoomAndAccess(store: SecretaryStore, user: { tenantId: string; id: string }, input: { roomId?: string; conversationId?: string }, requireWrite: boolean): string | undefined {
  const candidate = input.roomId || input.conversationId;
  if (input.roomId) {
    const conv = store.getConversation(input.roomId);
    if (!conv || conv.tenantId !== user.tenantId || conv.kind !== "group") throw new AppError(404, "room_not_found");
    const role = store.getConversationRole(conv.id, user.id);
    if (!role) throw new AppError(404, "room_not_found");
    if (requireWrite && role === "viewer") throw new AppError(403, "conversation_read_only");
    return conv.id;
  }
  if (input.conversationId) {
    const conv = store.getConversation(input.conversationId);
    if (!conv || conv.tenantId !== user.tenantId || !store.canAccessConversation(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
    if (conv.kind === "group") {
      const role = store.getConversationRole(conv.id, user.id);
      if (requireWrite && role === "viewer") throw new AppError(403, "conversation_read_only");
      return conv.id;
    }
  }
  return undefined;
}

function validateAssignee(store: SecretaryStore, user: { tenantId: string; id: string }, roomId: string | undefined, assigneeUserId: string | null | undefined): void {
  if (!assigneeUserId) return;
  if (!roomId) throw new AppError(400, "assignee_requires_room", { reason: "assignee_requires_room" });
  const role = store.getConversationRole(roomId, assigneeUserId);
  if (!role) throw new AppError(400, "assignee_not_room_member", { roomId, assigneeUserId });
  if (role === "viewer") throw new AppError(400, "assignee_is_viewer", { roomId, assigneeUserId });
}

export interface TaskRoutesOptions {
  taskActionSecret?: Buffer;
  nowMs?: () => number;
}

export function createTaskRoutes(store: SecretaryStore, options: TaskRoutesOptions = {}): Hono {
  const app = new Hono();
  const taskActionSecret = options.taskActionSecret;
  const nowMs = options.nowMs ?? (() => Date.now());

  function consumeActionToken(
    header: string | undefined,
    user: { id: string; tenantId: string },
    expected: { taskId?: string; reminderId?: string },
  ): void {
    if (!header) return;
    if (!taskActionSecret) throw new AppError(401, "task_action_token_invalid");
    const verified = assertTaskActionToken({
      token: header,
      secret: taskActionSecret,
      userId: user.id,
      tenantId: user.tenantId,
      ...expected,
      nowMs: nowMs(),
    });
    if (!store.consumePushActionNonce(verified.nonce, verified.expiresAtMs)) throw new AppError(409, "task_action_token_reused");
  }

  function actionError(result: { error?: string }): never {
    if (result.error === "task_not_found") throw new AppError(404, "task_not_found");
    if (result.error === "reminder_not_found") throw new AppError(404, "reminder_not_found");
    if (result.error === "forbidden") throw new AppError(403, "forbidden");
    throw new AppError(400, "validation_error");
  }

  app.get("/tasks", (c) => {
    try {
      const user = appUser(c);
      const now = nowIso(store);
      const statusQuery = c.req.query("status");
      const statuses = statusQuery ? statusQuery.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
      const scopeRaw = c.req.query("scope");
      const scope = scopeRaw === "mine" || scopeRaw === "rooms" ? scopeRaw : "all";
      const tasks = store.queryTasks(user.tenantId, user.id, {
        ...(statuses ? { statuses } : {}),
        scope,
        ...(c.req.query("from") ? { from: c.req.query("from") } : {}),
        ...(c.req.query("to") ? { to: c.req.query("to") } : {}),
        ...(c.req.query("dueOn") ? { dueOn: c.req.query("dueOn") } : {}),
      });
      return c.json({ ok: true, tasks: tasks.map((task) => taskJson(task, now)) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/tasks", async (c) => {
    try {
      const user = appUser(c);
      const parsed = TaskCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const roleRoom = resolveRoomAndAccess(store, user, parsed.data, true);
      validateAssignee(store, user, roleRoom, parsed.data.assigneeUserId);
      const timezone = parsed.data.timezone ?? store.getUser(user.id)?.timezone ?? "Europe/Moscow";
      const dedupKey = parsed.data.idempotencyKey;
      if (dedupKey) {
        const existing = store.listTasks(user.tenantId, user.id).find((t) => t.idempotencyKey === dedupKey);
        if (existing) return c.json({ ok: true, task: taskJson(existing), deduplicated: true });
      } else if (parsed.data.title && parsed.data.dueAt) {
        const normalized = parsed.data.title.trim().toLowerCase().replace(/\s+/g, " ");
        const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
        const existing = store.listTasks(user.tenantId, user.id).find((t) =>
          t.status !== "cancelled" && t.createdAt >= dayAgo && t.dueAt === parsed.data.dueAt &&
          (t.roomId ?? null) === (roleRoom ?? null) &&
          t.title.trim().toLowerCase().replace(/\s+/g, " ") === normalized,
        );
        if (existing) return c.json({ ok: true, task: taskJson(existing), deduplicated: true });
      }
      const task = store.createTask({
        tenantId: user.tenantId,
        userId: user.id,
        title: parsed.data.title,
        ...(parsed.data.details ? { details: parsed.data.details } : {}),
        ...(parsed.data.priority ? { priority: parsed.data.priority } : {}),
        ...(parsed.data.dueAt ? { dueAt: parsed.data.dueAt } : {}),
        timezone,
        source: parsed.data.roomId ? "room" : "pwa",
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
        ...(roleRoom ? { roomId: roleRoom } : {}),
        ...(parsed.data.assigneeUserId ? { assigneeUserId: parsed.data.assigneeUserId, assignedByUserId: user.id } : {}),
        ...(parsed.data.idempotencyKey ? { idempotencyKey: parsed.data.idempotencyKey } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.create", targetType: "task", targetId: task.id });
      return c.json({ ok: true, task: taskJson(task) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/tasks/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = TaskPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const cur = store.getTask(c.req.param("id"));
      if (!cur || cur.tenantId !== user.tenantId) throw new AppError(404, "task_not_found");
      if (!store.canEditTask(cur, user.tenantId, user.id)) throw new AppError(404, "task_not_found");
      if (parsed.data.version !== undefined && parsed.data.version !== cur.version) {
        return c.json({ ok: false, error: "version_conflict", details: { currentVersion: cur.version } }, 409);
      }
      if (parsed.data.assigneeUserId !== undefined) {
        const roomId = cur.roomId ?? cur.conversationId;
        validateAssignee(store, user, roomId, parsed.data.assigneeUserId);
      }
      const patch: Parameters<typeof store.updateTask>[3] = {};
      if (parsed.data.title !== undefined) patch.title = parsed.data.title;
      if (parsed.data.details !== undefined) patch.details = parsed.data.details;
      if (parsed.data.status !== undefined) patch.status = parsed.data.status;
      if (parsed.data.priority !== undefined) patch.priority = parsed.data.priority;
      if (parsed.data.dueAt !== undefined) patch.dueAt = parsed.data.dueAt;
      if (parsed.data.version !== undefined) patch.version = parsed.data.version;
      if (typeof parsed.data.assigneeUserId === "string") patch.assigneeUserId = parsed.data.assigneeUserId;
      const task = store.updateTask(cur.id, user.tenantId, user.id, patch);
      if (!task) return c.json({ ok: false, error: "version_conflict", details: { currentVersion: store.getTask(cur.id)?.version ?? cur.version } }, 409);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.update", targetType: "task", targetId: task.id });
      return c.json({ ok: true, task: taskJson(task) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/tasks/:id/accept", (c) => {
    try {
      const user = appUser(c);
      const result = applyTaskAction(store, { tenantId: user.tenantId, actorUserId: user.id, taskId: c.req.param("id"), action: "accept", source: "api" });
      if (!result.ok) actionError(result);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.accept", targetType: "task", targetId: c.req.param("id") });
      console.log(`[task-action] source=api actorId=${user.id} taskId=${c.req.param("id")} action=accept ok=true`);
      return c.json({ ok: true, task: taskJson(result.task!) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.post("/tasks/:id/decline", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => ({})) as { reason?: string };
      const result = applyTaskAction(store, {
        tenantId: user.tenantId,
        actorUserId: user.id,
        taskId: c.req.param("id"),
        action: "decline",
        ...(typeof body?.reason === "string" ? { reason: body.reason.slice(0, 1000) } : {}),
        source: "api",
      });
      if (!result.ok) actionError(result);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.decline", targetType: "task", targetId: c.req.param("id") });
      console.log(`[task-action] source=api actorId=${user.id} taskId=${c.req.param("id")} action=decline ok=true`);
      return c.json({ ok: true, task: taskJson(result.task!) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.post("/tasks/:id/complete", (c) => {
    try {
      const user = appUser(c);
      consumeActionToken(c.req.header("x-griha-action-token"), user, { taskId: c.req.param("id") });
      const result = applyTaskAction(store, { tenantId: user.tenantId, actorUserId: user.id, taskId: c.req.param("id"), action: "complete", source: "api" });
      if (!result.ok) actionError(result);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.complete", targetType: "task", targetId: c.req.param("id") });
      console.log(`[task-action] source=api actorId=${user.id} taskId=${c.req.param("id")} action=complete ok=true`);
      return c.json({ ok: true, task: taskJson(result.task!) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.post("/tasks/:id/reopen", (c) => {
    try {
      const user = appUser(c);
      const result = applyTaskAction(store, { tenantId: user.tenantId, actorUserId: user.id, taskId: c.req.param("id"), action: "reopen", source: "api" });
      if (!result.ok) actionError(result);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.reopen", targetType: "task", targetId: c.req.param("id") });
      return c.json({ ok: true, task: taskJson(result.task!) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.post("/tasks/:id/snooze", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => ({})) as { minutes?: number };
      const minutes = body?.minutes === undefined ? 15 : Number(body.minutes);
      consumeActionToken(c.req.header("x-griha-action-token"), user, { taskId: c.req.param("id") });
      const result = applyTaskAction(store, { tenantId: user.tenantId, actorUserId: user.id, taskId: c.req.param("id"), action: "snooze", minutes, nowIso: new Date(nowMs()).toISOString(), source: "api" });
      if (!result.ok) actionError(result);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.snooze", targetType: "task", targetId: c.req.param("id"), meta: { minutes } });
      console.log(`[task-action] source=api actorId=${user.id} taskId=${c.req.param("id")} action=snooze ok=true`);
      return c.json({ ok: true, task: result.task ? taskJson(result.task) : undefined, reminder: result.reminder });
    } catch (error) { return appErrorResponse(error); }
  });

  app.delete("/tasks/:id", (c) => {
    try {
      const user = appUser(c);
      const cur = store.getTask(c.req.param("id"));
      if (!cur || cur.tenantId !== user.tenantId || !store.canEditTask(cur, user.tenantId, user.id)) throw new AppError(404, "task_not_found");
      const task = store.cancelTask(cur.id, user.tenantId, user.id);
      if (!task) throw new AppError(404, "task_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "task.cancel", targetType: "task", targetId: task.id });
      return c.json({ ok: true, task: taskJson(task) });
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
      const data = parsed.data;
      const kind = data.kind ?? (data.schedule ? "absolute" : data.before ? "relative" : "absolute");
      if (kind === "absolute" && !data.schedule) throw new AppError(400, "validation_error");
      if (kind === "relative") {
        if (!data.taskId || !data.before) throw new AppError(400, "validation_error");
        const task = store.getTask(data.taskId);
        if (!task || task.tenantId !== user.tenantId || !store.canEditTask(task, user.tenantId, user.id)) throw new AppError(404, "task_not_found");
        if (!task.dueAt) throw new AppError(400, "validation_error");
      }
      if (data.taskId && kind === "absolute") {
        const task = store.getTask(data.taskId);
        if (!task || task.tenantId !== user.tenantId || !store.canEditTask(task, user.tenantId, user.id)) throw new AppError(404, "task_not_found");
      }
      const prefs = store.getSchedulePrefs(user.id);
      const before: ReminderBefore | undefined = data.before;
      const schedule = data.schedule ?? (kind === "relative" && data.taskId ? (() => {
        const task = store.getTask(data.taskId)!;
        const delta = ((before?.days ?? 0) * 86_400 + (before?.hours ?? 0) * 3_600 + (before?.minutes ?? 0) * 60) * 1000;
        return { kind: "once" as const, at: new Date(Date.parse(task.dueAt!) - delta).toISOString() };
      })() : undefined);
      const reminder = store.createReminder({
        tenantId: user.tenantId,
        userId: user.id,
        text: data.text,
        ...(schedule ? { schedule } : {}),
        kind,
        ...(before ? { before } : {}),
        ...(data.timezone ? { timezone: data.timezone } : { timezone: store.getUser(user.id)?.timezone ?? "Europe/Moscow" }),
        channel: data.channel ?? prefs.defaultChannel,
        ...(data.taskId ? { taskId: data.taskId } : {}),
        ...(data.conversationId ? { conversationId: data.conversationId } : {}),
        ...(data.scope ? { scope: data.scope } : {}),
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
        ...(parsed.data.status === "cancelled" || parsed.data.status === "paused" ? { clearFollowup: true } : {}),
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
      consumeActionToken(c.req.header("x-griha-action-token"), user, { reminderId: c.req.param("id") });
      const reminder = store.updateReminder(c.req.param("id"), user.tenantId, user.id, { status: "done", clearNextRunAt: true, clearFollowup: true });
      if (!reminder) throw new AppError(404, "reminder_not_found");
      console.log(`[task-action] source=api actorId=${user.id} reminderId=${c.req.param("id")} action=reminder_done ok=true`);
      return c.json({ ok: true, reminder });
    } catch (error) { return appErrorResponse(error); }
  });

  app.post("/reminders/:id/snooze", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => ({})) as { minutes?: number };
      const minutes = body?.minutes === undefined ? 15 : Number(body.minutes);
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) throw new AppError(400, "validation_error");
      consumeActionToken(c.req.header("x-griha-action-token"), user, { reminderId: c.req.param("id") });
      const nextRunAt = new Date(nowMs() + minutes * 60_000).toISOString();
      const reminder = store.updateReminder(c.req.param("id"), user.tenantId, user.id, { status: "active", nextRunAt, clearFollowup: true });
      if (!reminder) throw new AppError(404, "reminder_not_found");
      console.log(`[task-action] source=api actorId=${user.id} reminderId=${c.req.param("id")} action=snooze ok=true`);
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
