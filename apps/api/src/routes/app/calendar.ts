import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import type { EventRecord, TaskRecord, ReminderRecord } from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const EventCreate = z.object({
  title: z.string().trim().min(1).max(300),
  details: z.string().max(4000).optional(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  allDay: z.boolean().optional(),
  timezone: z.string().max(80).optional(),
  location: z.string().max(500).optional(),
  roomId: z.string().min(1).optional(),
  conversationId: z.string().min(1).optional(),
  idempotencyKey: z.string().max(120).optional(),
});
const EventPatch = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  details: z.string().max(4000).optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  allDay: z.boolean().optional(),
  timezone: z.string().max(80).optional(),
  location: z.string().max(500).optional(),
  status: z.enum(["scheduled", "cancelled"]).optional(),
  version: z.number().int().positive().optional(),
});
const HHMM = z.string().regex(/^\d{2}:\d{2}$/).refine((value) => {
  const [hour, minute] = value.split(":").map(Number);
  return Number.isFinite(hour) && Number.isFinite(minute) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
});
const SchedulePrefsPatch = z.object({
  quietStart: HHMM.optional(),
  quietEnd: HHMM.optional(),
  digestAt: HHMM.optional(),
  defaultChannel: z.enum(["telegram", "webpush", "both"]).optional(),
  followupAfterMin: z.number().int().min(0).max(1440).optional(),
});

function localDate(iso: string, tz: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso.slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`);
  return new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

function dayList(fromDate: string, toDate: string, maxDays = 62): string[] {
  const start = Date.parse(`${fromDate}T00:00:00Z`);
  const end = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  const out: string[] = [];
  for (let t = start; t <= end && out.length <= maxDays; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

function eventJson(event: EventRecord): Record<string, unknown> { return { ...event }; }

function resolveEventRoom(store: SecretaryStore, user: { tenantId: string; id: string }, input: { roomId?: string; conversationId?: string }): string | undefined {
  if (input.roomId) {
    const conv = store.getConversation(input.roomId);
    if (!conv || conv.tenantId !== user.tenantId || conv.kind !== "group") throw new AppError(404, "room_not_found");
    const role = store.getConversationRole(conv.id, user.id);
    if (!role) throw new AppError(404, "room_not_found");
    if (role === "viewer") throw new AppError(403, "conversation_read_only");
    return conv.id;
  }
  if (input.conversationId) {
    const conv = store.getConversation(input.conversationId);
    if (!conv || conv.tenantId !== user.tenantId || !store.canAccessConversation(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
    if (conv.kind === "group") {
      const role = store.getConversationRole(conv.id, user.id);
      if (role === "viewer") throw new AppError(403, "conversation_read_only");
      return conv.id;
    }
  }
  return undefined;
}

export function createCalendarRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    if (process.env.GRIHA_CALENDAR_TASKS_DISABLED === "1") {
      return c.json({ ok: false, error: "feature_disabled" }, 404);
    }
    await next();
  });

  app.get("/events", (c) => {
    try {
      const user = appUser(c);
      const scopeRaw = c.req.query("scope");
      const scope = scopeRaw === "mine" || scopeRaw === "rooms" ? scopeRaw : "all";
      const events = store.listCalendarEvents(user.tenantId, user.id, {
        ...(c.req.query("from") ? { from: c.req.query("from")! } : {}),
        ...(c.req.query("to") ? { to: c.req.query("to")! } : {}),
        ...(c.req.query("roomId") ? { roomId: c.req.query("roomId")! } : {}),
        scope,
      });
      return c.json({ ok: true, events: events.map(eventJson) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.post("/events", async (c) => {
    try {
      const user = appUser(c);
      const parsed = EventCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const data = parsed.data;
      if (Date.parse(data.endsAt) < Date.parse(data.startsAt)) throw new AppError(400, "validation_error");
      const roomId = resolveEventRoom(store, user, data);
      if (data.idempotencyKey) {
        const existing = store.listCalendarEvents(user.tenantId, user.id, { includeCancelled: true }).find((e) => e.idempotencyKey === data.idempotencyKey);
        if (existing) return c.json({ ok: true, event: eventJson(existing), deduplicated: true });
      }
      const event = store.createCalendarEvent({
        tenantId: user.tenantId, userId: user.id, title: data.title,
        ...(data.details ? { details: data.details } : {}),
        startsAt: data.startsAt, endsAt: data.endsAt, allDay: data.allDay ?? false,
        timezone: data.timezone ?? store.getUser(user.id)?.timezone ?? "Europe/Moscow",
        ...(data.location ? { location: data.location } : {}),
        ...(roomId ? { roomId } : {}),
        ...(data.conversationId ? { conversationId: data.conversationId } : {}),
        source: "pwa",
        ...(data.idempotencyKey ? { idempotencyKey: data.idempotencyKey } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "event.create", targetType: "event", targetId: event.id });
      return c.json({ ok: true, event: eventJson(event) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.patch("/events/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = EventPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const cur = store.getCalendarEvent(c.req.param("id"));
      if (!cur || cur.tenantId !== user.tenantId) throw new AppError(404, "event_not_found");
      if (!store.canEditEvent(cur, user.tenantId, user.id)) throw new AppError(404, "event_not_found");
      if (parsed.data.version !== undefined && parsed.data.version !== cur.version) {
        return c.json({ ok: false, error: "version_conflict", details: { currentVersion: cur.version } }, 409);
      }
      const startsAt = parsed.data.startsAt ?? cur.startsAt;
      const endsAt = parsed.data.endsAt ?? cur.endsAt;
      if (Date.parse(endsAt) < Date.parse(startsAt)) throw new AppError(400, "validation_error");
      const event = store.updateCalendarEvent(cur.id, user.tenantId, user.id, parsed.data);
      if (!event) return c.json({ ok: false, error: "version_conflict", details: { currentVersion: store.getCalendarEvent(cur.id)?.version ?? cur.version } }, 409);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "event.update", targetType: "event", targetId: event.id });
      return c.json({ ok: true, event: eventJson(event) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.post("/events/:id/cancel", (c) => {
    try {
      const user = appUser(c);
      const cur = store.getCalendarEvent(c.req.param("id"));
      if (!cur || cur.tenantId !== user.tenantId || !store.canEditEvent(cur, user.tenantId, user.id)) throw new AppError(404, "event_not_found");
      const event = store.cancelCalendarEvent(cur.id, user.tenantId, user.id);
      if (!event) throw new AppError(404, "event_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "event.cancel", targetType: "event", targetId: event.id });
      return c.json({ ok: true, event: eventJson(event) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.delete("/events/:id", (c) => {
    try {
      const user = appUser(c);
      const cur = store.getCalendarEvent(c.req.param("id"));
      if (!cur || cur.tenantId !== user.tenantId || !store.canEditEvent(cur, user.tenantId, user.id)) throw new AppError(404, "event_not_found");
      const event = store.cancelCalendarEvent(cur.id, user.tenantId, user.id);
      if (!event) throw new AppError(404, "event_not_found");
      return c.json({ ok: true, event: eventJson(event) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.get("/calendar", (c) => {
    try {
      const user = appUser(c);
      const from = c.req.query("from");
      const to = c.req.query("to");
      if (!from || !to) throw new AppError(400, "validation_error");
      const fromMs = Date.parse(from);
      const toMs = Date.parse(to);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) throw new AppError(400, "validation_error");
      if (toMs - fromMs > 62 * 86_400_000) throw new AppError(400, "validation_error");
      const scopeRaw = c.req.query("scope");
      const scope = scopeRaw === "mine" || scopeRaw === "rooms" ? scopeRaw : "all";
      const tz = store.getUser(user.id)?.timezone ?? "Europe/Moscow";
      const fromDate = localDate(from, tz);
      const toDate = localDate(to, tz);
      const days = dayList(fromDate, toDate);
      const now = new Date().toISOString();
      const events = store.listCalendarEvents(user.tenantId, user.id, { from, to, scope });
      const tasks = store.queryTasks(user.tenantId, user.id, { scope, statuses: ["open", "in_progress", "done"], from, to });
      const reminders = store.listReminders(user.tenantId, user.id).filter((r) =>
        r.status !== "cancelled" && r.status !== "done" && r.nextRunAt && r.nextRunAt >= from && r.nextRunAt <= to &&
        (scope === "all" || (scope === "mine" ? !r.conversationId : Boolean(r.conversationId))),
      );
      const buckets = new Map<string, Array<Record<string, unknown>>>(days.map((d) => [d, []]));
      const push = (date: string, item: Record<string, unknown>): void => { const b = buckets.get(date); if (b) b.push(item); };
      for (const ev of events) {
        const startDate = localDate(ev.startsAt, tz);
        const endDate = localDate(ev.endsAt, tz);
        for (const day of days) {
          if (day >= startDate && day <= endDate) {
            push(day, { kind: "meeting", id: ev.id, title: ev.title, at: ev.startsAt, endAt: ev.endsAt, status: ev.status, overdue: false, roomId: ev.roomId ?? null, assigneeUserId: null, taskId: null, eventId: ev.id, reminderId: null, allDay: ev.allDay });
          }
        }
      }
      for (const task of tasks) {
        if (!task.dueAt) continue;
        const date = localDate(task.dueAt, tz);
        push(date, { kind: "task", id: task.id, title: task.title, at: task.dueAt, endAt: null, status: task.status, overdue: Boolean(task.dueAt < now && (task.status === "open" || task.status === "in_progress")), roomId: task.roomId ?? null, assigneeUserId: task.assigneeUserId ?? null, taskId: task.id, eventId: null, reminderId: null });
      }
      for (const rem of reminders) {
        if (!rem.nextRunAt) continue;
        const date = localDate(rem.nextRunAt, tz);
        push(date, { kind: "reminder", id: rem.id, title: rem.text, at: rem.nextRunAt, endAt: null, status: rem.status, overdue: false, roomId: rem.conversationId ?? null, assigneeUserId: null, taskId: rem.taskId ?? null, eventId: null, reminderId: rem.id });
      }
      const resultDays = days.map((date) => {
        const items = (buckets.get(date) ?? []).sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));
        const counts = { meeting: 0, task: 0, reminder: 0 };
        for (const item of items) { if (item.kind === "meeting") counts.meeting++; else if (item.kind === "task") counts.task++; else counts.reminder++; }
        return { date, counts, items };
      });
      return c.json({ ok: true, from, to, timezone: tz, days: resultDays });
    } catch (error) { return appErrorResponse(error); }
  });

  app.get("/schedule-prefs", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, prefs: store.getSchedulePrefs(user.id) });
    } catch (error) { return appErrorResponse(error); }
  });

  app.patch("/schedule-prefs", async (c) => {
    try {
      const user = appUser(c);
      const parsed = SchedulePrefsPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const prefs = store.updateSchedulePrefs(user.id, parsed.data);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "schedule_prefs.update", targetType: "user_settings", targetId: user.id });
      return c.json({ ok: true, prefs });
    } catch (error) { return appErrorResponse(error); }
  });

  return app;
}
