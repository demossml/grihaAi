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
      appUser(c);
      return c.json({
        ok: true,
        sources: [
          { id: "grisha", connected: true },
          { id: "google", connected: false },
          { id: "caldav", connected: false },
        ],
      });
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
      const lines: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Griha//Calendar 2027//RU", "CALSCALE:GREGORIAN"];
      for (const day of range.days) {
        for (const item of day.items) {
          if (item.allDay) {
            lines.push("BEGIN:VEVENT", `UID:${item.id}@griha`, `DTSTART;VALUE=DATE:${item.date.replace(/-/g, "")}`,
              `DTEND;VALUE=DATE:${addDays(item.date, 1).replace(/-/g, "")}`, `SUMMARY:${icsEscape(item.title)}`, "END:VEVENT");
          } else if (item.startsAt) {
            const endsAt = item.endsAt ?? new Date(new Date(item.startsAt).getTime() + 30 * 60_000).toISOString();
            lines.push("BEGIN:VEVENT", `UID:${item.id}@griha`, `DTSTART:${icsDateTime(item.startsAt)}`,
              `DTEND:${icsDateTime(endsAt)}`, `SUMMARY:${icsEscape(item.title)}`, "END:VEVENT");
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
