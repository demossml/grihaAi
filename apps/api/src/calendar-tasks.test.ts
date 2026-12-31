import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 7);
let home = "";
let app: ReturnType<typeof createApp>;
let cookie = "";

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: { ...(init.headers ?? {}), Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}) },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cal-"));
  process.env.GRISH_AI_HOME = home;
  app = createApp({
    apiKey: "test-key",
    secretary: { config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") } },
  });
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("calendar & tasks API", () => {
  it("projects tasks into the calendar range and exports ics", async () => {
    const created = await authed("/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Оплатить хостинг", dueAt: "2027-01-05T09:00:00.000Z" }) });
    assert.equal(created.status, 200);
    const cal = await authed("/api/app/calendar?from=2027-01-01&to=2027-01-07&tz=Europe/Moscow");
    assert.equal(cal.status, 200);
    const body = (await cal.json()) as { days: Array<{ date: string; items: Array<{ title: string; kind: string }> }> };
    assert.equal(body.days.length, 7);
    const day = body.days.find((d) => d.date === "2027-01-05");
    assert.ok(day && day.items.some((i) => i.title === "Оплатить хостинг" && i.kind === "task"));

    const ics = await authed("/api/app/calendar/export.ics");
    assert.equal(ics.status, 200);
    const text = await ics.text();
    assert.match(text, /BEGIN:VCALENDAR/);
    assert.match(text, /SUMMARY:Оплатить хостинг/);
  });

  it("creates, updates and cancels calendar events with rsvp", async () => {
    const ev = await authed("/api/app/calendar/events", {
      method: "POST",
      body: JSON.stringify({ title: "Встреча с Дмитрием", startsAt: "2027-01-06T11:00:00.000Z", endsAt: "2027-01-06T11:30:00.000Z" }),
    });
    assert.equal(ev.status, 201);
    const event = ((await ev.json()) as { event: { id: string } }).event;
    const rsvp = await authed(`/api/app/calendar/events/${event.id}/rsvp`, { method: "POST", body: JSON.stringify({ rsvp: "tentative" }) });
    assert.equal(rsvp.status, 200);
    const patched = await authed(`/api/app/calendar/events/${event.id}`, { method: "PATCH", body: JSON.stringify({ title: "Встреча перенесена" }) });
    assert.equal(patched.status, 200);
    const day = await authed("/api/app/calendar/day?date=2027-01-06&tz=Europe/Moscow");
    const json = (await day.json()) as { day: { items: Array<{ title: string; kind: string }> } };
    assert.ok(json.day.items.some((i) => i.kind === "meeting" && i.title === "Встреча перенесена"));
    const del = await authed(`/api/app/calendar/events/${event.id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    const day2 = await authed("/api/app/calendar/day?date=2027-01-06&tz=Europe/Moscow");
    const json2 = (await day2.json()) as { day: { items: Array<{ kind: string }> } };
    assert.equal(json2.day.items.filter((i) => i.kind === "meeting").length, 0);
    const sources = await authed("/api/app/calendar/sources");
    const src = (await sources.json()) as { sources: Array<{ id: string; connected: boolean }> };
    assert.equal(src.sources[0].id, "grisha");
    assert.equal(src.sources[0].connected, true);
  });

  it("rejects invalid calendar range and task transitions on unknown tasks", async () => {
    const bad = await authed("/api/app/calendar?from=2027-01-07&to=2027-01-01");
    assert.equal(bad.status, 400);
    const missing = await authed("/api/app/tasks/does-not-exist/accept", { method: "POST", body: "{}" });
    assert.equal(missing.status, 404);
  });
});

describe("calendar events validation", () => {
  it("rejects unknown attendees and bad ranges", async () => {
    const badAttendee = await authed("/api/app/calendar/events", {
      method: "POST",
      body: JSON.stringify({ title: "X", startsAt: "2027-01-06T11:00:00.000Z", endsAt: "2027-01-06T11:30:00.000Z", attendeeIds: ["ghost"] }),
    });
    assert.equal(badAttendee.status, 404);
    const badRange = await authed("/api/app/calendar/events", {
      method: "POST",
      body: JSON.stringify({ title: "X", startsAt: "2027-01-06T12:00:00.000Z", endsAt: "2027-01-06T11:00:00.000Z" }),
    });
    assert.equal(badRange.status, 400);
  });
});
