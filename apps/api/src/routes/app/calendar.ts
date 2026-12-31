import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import {
  addDays,
  buildCalendarRange,
  dateInTimeZone,
  type CalendarItem,
  type CalendarRange,
} from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { IcsUrlError, assertSafeIcsUrl, importIcsEvents, parseIcs } from "../../app/calendar-ics.js";
import { CaldavError, caldavSync } from "../../app/caldav.js";

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const RangeQuery = z.object({
  from: DateStr.optional(),
  to: DateStr.optional(),
  tz: z.string().min(1).max(80).optional(),
});
const EventCreate = z.object({
  title: z.string().trim().min(1).max(300),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  allDay: z.boolean().optional(),
  notes: z.string().max(4000).optional(),
  roomId: z.string().min(1).optional(),
  location: z.string().max(300).optional(),
  meetLink: z.string().url().optional(),
  attendeeIds: z.array(z.string().min(1)).max(100).optional(),
  timezone: z.string().max(80).optional(),
});
const EventPatch = EventCreate.partial().extend({
  status: z.enum(["confirmed", "tentative", "cancelled"]).optional(),
});
const Rsvp = z.object({ rsvp: z.enum(["accepted", "declined", "tentative", "needs_action"]) });

function icsEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function icsDateTime(iso: string): string {
  return iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function createCalendarRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  function rangeFor(user: { tenantId: string; id: string; timezone?: string }, from: string, to: string, tz: string): CalendarRange {
    const fromIso = `${addDays(from, -1)}T00:00:00.000Z`;
    const toIso = `${addDays(to, 2)}T00:00:00.000Z`;
    const tasks = store.listTasksForRange(user.tenantId, user.id, fromIso, toIso);
    const events = store.listCalendarEventsForUser(user.tenantId, user.id, fromIso, toIso);
    const reminders = store.listReminders(user.tenantId, user.id);
    const roomNames: Record<string, string> = {};
    for (const t of tasks) {
      const rid = t.roomId ?? t.conversationId;
      if (rid && !roomNames[rid]) roomNames[rid] = store.getConversation(rid)?.title ?? rid;
    }
    return buildCalendarRange({
      from,
      to,
      tz,
      userId: user.id,
      tasks,
      events,
      reminders,
      now: new Date().toISOString(),
      roomNames,
    });
  }

  app.get("/calendar", (c) => {
    try {
      const user = appUser(c);
      const query = RangeQuery.safeParse(c.req.query());
      if (!query.success) throw new AppError(400, "validation_error");
      const tz = query.data.tz ?? user.timezone ?? "Europe/Moscow";
      const today = dateInTimeZone(new Date().toISOString(), tz);
      const from = query.data.from ?? today;
      const to = query.data.to ?? addDays(from, 6);
      if (to < from) throw new AppError(400, "invalid_range");
      const range = rangeFor(user, from, to, tz);
      return c.json({ ok: true, ...range });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/calendar/day", (c) => {
    try {
      const user = appUser(c);
      const date = DateStr.safeParse(c.req.query("date"));
      if (!date.success) throw new AppError(400, "validation_error");
      const tz = c.req.query("tz") || user.timezone || "Europe/Moscow";
      const range = rangeFor(user, date.data, date.data, tz);
      return c.json({ ok: true, day: range.days[0] });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/calendar/sources", (c) => {
    try {
      const user = appUser(c);
      const connections = store.listCalendarConnections(user.tenantId, user.id);
      return c.json({
        ok: true,
        sources: [
          { id: "grisha", connected: true },
          { id: "ics", connected: connections.length > 0, connections: connections.map((conn) => ({ id: conn.id, name: conn.name, status: conn.status, lastSyncAt: conn.lastSyncAt, error: conn.error })) },
          { id: "google", connected: false, configured: Boolean(process.env.GOOGLE_CLIENT_ID) },
          { id: "caldav", connected: connections.some((conn) => conn.provider === "caldav"), connections: connections.filter((conn) => conn.provider === "caldav").map((conn) => ({ id: conn.id, name: conn.name, url: conn.url, status: conn.status, lastSyncAt: conn.lastSyncAt, error: conn.error })) },
        ],
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  const ConnectionCreate = z.object({
    provider: z.enum(["ics", "caldav"]).optional(),
    url: z.string().min(8).max(2000),
    name: z.string().trim().min(1).max(120).optional(),
    username: z.string().min(1).max(200).optional(),
    password: z.string().min(1).max(400).optional(),
  });

  app.post("/calendar/connections", async (c) => {
    try {
      const user = appUser(c);
      const parsed = ConnectionCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      let url: URL;
      try {
        url = assertSafeIcsUrl(parsed.data.url.trim());
      } catch (error) {
        const code = error instanceof IcsUrlError ? error.code : "invalid_url";
        throw new AppError(code === "insecure_scheme" ? 400 : 422, code);
      }
      const isCaldav = parsed.data.provider === "caldav";
      if (isCaldav && (!parsed.data.username || !parsed.data.password)) throw new AppError(400, "caldav_credentials_required");
      const connection = store.createCalendarConnection({
        tenantId: user.tenantId,
        userId: user.id,
        provider: isCaldav ? "caldav" : "ics",
        name: parsed.data.name ?? url.hostname,
        url: url.toString(),
        ...(isCaldav && parsed.data.username && parsed.data.password ? { auth: { username: parsed.data.username, password: parsed.data.password } } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "calendar.connection.create", targetType: "calendar_connection", targetId: connection.id });
      return c.json({ ok: true, connection }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/calendar/connections/:id", (c) => {
    try {
      const user = appUser(c);
      const deleted = store.deleteCalendarConnection(c.req.param("id") ?? "", user.tenantId, user.id);
      if (!deleted) throw new AppError(404, "connection_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/calendar/connections/:id/sync", async (c) => {
    try {
      const user = appUser(c);
      const connection = store.listCalendarConnections(user.tenantId, user.id).find((item) => item.id === (c.req.param("id") ?? ""));
      if (!connection) throw new AppError(404, "connection_not_found");
      let url: URL;
      try {
        url = assertSafeIcsUrl(connection.url);
      } catch (error) {
        throw new AppError(422, error instanceof IcsUrlError ? error.code : "invalid_url");
      }
      if (connection.provider === "caldav") {
        const auth = store.getCalendarConnectionAuth(connection.id, user.tenantId, user.id);
        if (!auth) throw new AppError(422, "caldav_credentials_required");
        const now = Date.now();
        const fromIso = new Date(now - 30 * 86_400_000).toISOString();
        const toIso = new Date(now + 90 * 86_400_000).toISOString();
        try {
          const icsList = await caldavSync(url, auth, fromIso, toIso, (input, init) => fetch(input, init));
          const events = icsList.flatMap((ics) => parseIcs(ics));
          const result = importIcsEvents(store, { tenantId: user.tenantId, ownerId: user.id, connectionId: connection.id, events, timezone: user.timezone ?? "Europe/Moscow" });
          store.touchCalendarConnection(connection.id, { status: "active", error: null, lastSyncAt: new Date().toISOString() });
          store.logCalendarSync({ connectionId: connection.id, direction: "in", ok: true, entityRef: `${result.imported}/${events.length}` });
          return c.json({ ok: true, ...result });
        } catch (error) {
          const message = error instanceof CaldavError ? error.code : error instanceof Error ? error.message : "caldav_sync_failed";
          store.touchCalendarConnection(connection.id, { status: "error", error: message.slice(0, 200) });
          store.logCalendarSync({ connectionId: connection.id, direction: "in", ok: false, error: message.slice(0, 200) });
          throw error instanceof AppError ? error : new AppError(502, error instanceof CaldavError ? error.code : "caldav_sync_failed");
        }
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch(url, { signal: controller.signal, headers: { Accept: "text/calendar" } });
        if (!response.ok) throw new AppError(502, "ics_fetch_failed");
        const text = (await response.text()).slice(0, 1_000_000);
        const events = parseIcs(text);
        const result = importIcsEvents(store, { tenantId: user.tenantId, ownerId: user.id, connectionId: connection.id, events, timezone: user.timezone ?? "Europe/Moscow" });
        store.touchCalendarConnection(connection.id, { status: "active", error: null, lastSyncAt: new Date().toISOString() });
        store.logCalendarSync({ connectionId: connection.id, direction: "in", ok: true, entityRef: `${result.imported}/${events.length}` });
        return c.json({ ok: true, ...result });
      } catch (error) {
        const message = error instanceof Error ? error.message : "sync_failed";
        store.touchCalendarConnection(connection.id, { status: "error", error: message.slice(0, 200) });
        store.logCalendarSync({ connectionId: connection.id, direction: "in", ok: false, error: message.slice(0, 200) });
        throw error instanceof AppError ? error : new AppError(502, "ics_fetch_failed");
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/calendar/events", async (c) => {
    try {
      const user = appUser(c);
      const parsed = EventCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.endsAt < parsed.data.startsAt) throw new AppError(400, "invalid_range");
      if (parsed.data.roomId) {
        const conv = store.getConversation(parsed.data.roomId);
        if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "room_not_found");
        if (store.getConversationRole(conv.id, user.id) === null) throw new AppError(403, "room_forbidden");
      }
      for (const attendeeId of parsed.data.attendeeIds ?? []) {
        const attendee = store.getUser(attendeeId);
        if (!attendee || attendee.tenantId !== user.tenantId) throw new AppError(404, "attendee_not_found");
      }
      const event = store.createCalendarEvent({
        tenantId: user.tenantId,
        ownerId: user.id,
        title: parsed.data.title,
        startsAt: parsed.data.startsAt,
        endsAt: parsed.data.endsAt,
        ...(parsed.data.allDay !== undefined ? { allDay: parsed.data.allDay } : {}),
        ...(parsed.data.notes ? { notes: parsed.data.notes } : {}),
        ...(parsed.data.roomId ? { roomId: parsed.data.roomId } : {}),
        ...(parsed.data.location ? { location: parsed.data.location } : {}),
        ...(parsed.data.meetLink ? { meetLink: parsed.data.meetLink } : {}),
        ...(parsed.data.timezone ? { timezone: parsed.data.timezone } : { timezone: user.timezone ?? "Europe/Moscow" }),
        ...(parsed.data.attendeeIds ? { attendeeIds: parsed.data.attendeeIds } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "calendar.event.create", targetType: "calendar_event", targetId: event.id });
      return c.json({ ok: true, event }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/calendar/events/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = EventPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const event = store.updateCalendarEvent(c.req.param("id"), user.tenantId, user.id, parsed.data);
      if (!event) throw new AppError(404, "event_not_found");
      return c.json({ ok: true, event });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/calendar/events/:id", (c) => {
    try {
      const user = appUser(c);
      const event = store.updateCalendarEvent(c.req.param("id"), user.tenantId, user.id, { status: "cancelled" });
      if (!event) throw new AppError(404, "event_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/calendar/events/:id/rsvp", async (c) => {
    try {
      const user = appUser(c);
      const parsed = Rsvp.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (!store.setEventRsvp(c.req.param("id"), user.id, parsed.data.rsvp)) throw new AppError(404, "event_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/calendar/export.ics", (c) => {
    try {
      const user = appUser(c);
      const tz = user.timezone ?? "Europe/Moscow";
      const from = dateInTimeZone(new Date().toISOString(), tz);
      const to = addDays(from, 90);
      const range = rangeFor(user, from, to, tz);
      const lines: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Griha//Calendar 2027//RU", "CALSCALE:GREGORIAN", "X-WR-CALNAME:Гриша"];
      for (const day of range.days) {
        for (const item of day.items) {
          if (item.allDay) {
            lines.push("BEGIN:VEVENT", `UID:${item.id}@griha`, `DTSTART;VALUE=DATE:${item.date.replace(/-/g, "")}`,
              `DTEND;VALUE=DATE:${addDays(item.date, 1).replace(/-/g, "")}`, `SUMMARY:${icsEscape(item.title)}`, "END:VEVENT");
          } else if (item.startsAt) {
            const endsAt = item.endsAt ?? new Date(new Date(item.startsAt).getTime() + 30 * 60_000).toISOString();
            lines.push("BEGIN:VEVENT", `UID:${item.id}@griha`, `DTSTART:${icsDateTime(item.startsAt)}`,
              `DTEND:${icsDateTime(endsAt)}`, `SUMMARY:${icsEscape(item.title)}`, "BEGIN:VALARM", "TRIGGER:-PT15M", "ACTION:DISPLAY", "DESCRIPTION:Напоминание", "END:VALARM", "END:VEVENT");
          }
        }
      }
      lines.push("END:VCALENDAR");
      return new Response(lines.join("\r\n"), {
        status: 200,
        headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'attachment; filename="griha-calendar.ics"' },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}

export type { CalendarItem };
