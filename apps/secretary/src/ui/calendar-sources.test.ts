import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarSourcesHtml, parseCalendarSources } from "./calendar-sources.js";

test("parseCalendarSources читает ответ /calendar/sources", () => {
  const parsed = parseCalendarSources({
    ok: true,
    sources: [
      { id: "grisha", connected: true },
      { id: "ics", connected: true, connections: [{ id: "c1", name: "Команда <x>", status: "error", lastSyncAt: null, error: "ics_fetch_failed" }] },
      { id: "google", connected: false, configured: true },
    ],
  });
  assert.equal(parsed.ics.length, 1);
  assert.equal(parsed.ics[0]?.name, "Команда <x>");
  assert.deepEqual(parsed.google, { configured: true, connected: false });
  assert.deepEqual(parseCalendarSources(null), { ics: [], google: { configured: false, connected: false } });
});

test("calendarSourcesHtml: кнопки Google и .ics зависят от состояния", () => {
  const unconfigured = calendarSourcesHtml({ ics: [], google: { configured: false, connected: false } });
  assert.match(unconfigured, /disabled title="Не заданы GRIHA_GOOGLE_CLIENT_ID\/SECRET"/);
  assert.match(unconfigured, /data-action="calendar-ics-add"/);
  const configured = calendarSourcesHtml({ ics: [], google: { configured: true, connected: false } });
  assert.match(configured, /data-action="connector-connect" data-provider="google_calendar"/);
  const connected = calendarSourcesHtml({ ics: [], google: { configured: true, connected: true } });
  assert.match(connected, /data-action="connector-disconnect" data-provider="google_calendar"/);
});

test("calendarSourcesHtml: строки подключений и форма добавления экранируются", () => {
  const html = calendarSourcesHtml(
    { ics: [{ id: "c1", name: "A&B", status: "active", lastSyncAt: null, error: null }], google: { configured: false, connected: false } },
    { adding: true, url: '"><script>', name: "x", busy: true, error: "bad <url>" },
  );
  assert.match(html, /data-action="calendar-ics-sync" data-id="c1"/);
  assert.match(html, /data-action="calendar-ics-delete" data-id="c1"/);
  assert.match(html, /A&amp;B/);
  assert.match(html, /Сохраняю…/);
  assert.match(html, /bad &lt;url&gt;/);
  assert.doesNotMatch(html, /<script>/);
});
