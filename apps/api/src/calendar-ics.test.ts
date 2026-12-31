import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IcsUrlError, assertSafeIcsUrl, importIcsEvents, parseIcs } from "./app/calendar-ics.js";
import { openSecretaryStore } from "@griha/secretary-data";

const sample = (lines: string[]): string => ["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"].join("\r\n");

describe("assertSafeIcsUrl", () => {
  it("accepts public https", () => {
    assert.equal(assertSafeIcsUrl("https://calendar.example.com/team.ics").hostname, "calendar.example.com");
  });
  const bad = [
    "http://example.com/a.ics",
    "file:///etc/passwd",
    "https://localhost/a.ics",
    "https://127.0.0.1/a.ics",
    "https://10.1.2.3/a.ics",
    "https://192.168.0.5/a.ics",
    "https://172.16.0.1/a.ics",
    "https://169.254.169.254/latest",
    "https://[::1]/a.ics",
    "https://printer.local/a.ics",
    "not a url",
  ];
  for (const url of bad) {
    it(`rejects ${url}`, () => {
      assert.throws(() => assertSafeIcsUrl(url), IcsUrlError);
    });
  }
});

describe("parseIcs", () => {
  it("parses a UTC event", () => {
    const events = parseIcs(sample(["BEGIN:VEVENT", "UID:1", "SUMMARY:Standup", "DTSTART:20270105T090000Z", "DTEND:20270105T093000Z", "END:VEVENT"]));
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { uid: "1", summary: "Standup", startsAt: "2027-01-05T09:00:00.000Z", endsAt: "2027-01-05T09:30:00.000Z", allDay: false });
  });
  it("parses all-day events and defaults the end to next day", () => {
    const events = parseIcs(sample(["BEGIN:VEVENT", "UID:2", "SUMMARY:Отпуск", "DTSTART;VALUE=DATE:20270110", "END:VEVENT"]));
    assert.equal(events[0]?.allDay, true);
    assert.equal(events[0]?.startsAt, "2027-01-10T00:00:00.000Z");
    assert.equal(events[0]?.endsAt, "2027-01-11T00:00:00.000Z");
  });
  it("unfolds folded descriptions and unescapes commas", () => {
    const events = parseIcs(sample(["BEGIN:VEVENT", "UID:3", "SUMMARY:Встреча\\,", "  команда", "DTSTART:20270201T100000Z", "END:VEVENT"]));
    assert.equal(events[0]?.summary, "Встреча, команда");
  });
  it("ignores malformed VEVENT without DTSTART", () => {
    assert.equal(parseIcs(sample(["BEGIN:VEVENT", "UID:4", "SUMMARY:Без даты", "END:VEVENT"])).length, 0);
  });
});

describe("importIcsEvents", () => {
  it("imports once and skips duplicates by source_ref", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000222", "Owner");
      const events = parseIcs(sample(["BEGIN:VEVENT", "UID:evt-1", "SUMMARY:Созвон", "DTSTART:20270301T100000Z", "DTEND:20270301T110000Z", "END:VEVENT"]));
      const first = importIcsEvents(store, { tenantId: owner.tenantId, ownerId: owner.id, connectionId: "conn-1", events });
      assert.deepEqual(first, { imported: 1, skipped: 0 });
      const second = importIcsEvents(store, { tenantId: owner.tenantId, ownerId: owner.id, connectionId: "conn-1", events });
      assert.deepEqual(second, { imported: 0, skipped: 1 });
      const list = store.listCalendarEventsForUser(owner.tenantId, owner.id, "2027-03-01T00:00:00.000Z", "2027-03-02T00:00:00.000Z");
      assert.equal(list.length, 1);
      assert.equal(list[0]?.source, "ics");
    } finally {
      store.close();
    }
  });
});
