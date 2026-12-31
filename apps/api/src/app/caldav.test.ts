import { test } from "node:test";
import assert from "node:assert/strict";
import { CaldavError, caldavFetchEvents, caldavHomeSet, caldavSync, extractCalendarData, extractHrefs } from "./caldav.js";

const auth = { username: "u", password: "p" };
const base = new URL("https://dav.example.com/");

function xmlResponse(body: string, status = 207): Response {
  return new Response(body, { status, headers: { "content-type": "application/xml" } });
}

test("extractHrefs и extractCalendarData разбирают типовой ответ", () => {
  const principal = `<d:multistatus><d:response><d:href>/principals/anna/</d:href></d:response></d:multistatus>`;
  assert.deepEqual(extractHrefs(principal, "response"), ["/principals/anna/"]);
  const home = `<d:response><d:propstat><d:prop><c:calendar-home-set><d:href>/cal/anna/</d:href></c:calendar-home-set></d:prop></d:propstat></d:response>`;
  assert.deepEqual(extractHrefs(home, "calendar-home-set"), ["/cal/anna/"]);
  const report = `<d:response><d:prop><c:calendar-data>BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:1\nEND:VEVENT\nEND:VCALENDAR</c:calendar-data></d:prop></d:response>`;
  assert.equal(extractCalendarData(report).length, 1);
  assert.match(extractCalendarData(report)[0] ?? "", /BEGIN:VEVENT/);
});

test("caldavFetchEvents: REPORT с Basic-авторизацией и тайм-рейнджем", async () => {
  let seen: { method?: string; auth?: string; body?: string; depth?: string } = {};
  const fakeFetch = async (_url: URL | string, init?: RequestInit): Promise<Response> => {
    seen = { method: init?.method, auth: String((init?.headers as Record<string, string>)?.Authorization ?? ""), body: String(init?.body ?? ""), depth: String((init?.headers as Record<string, string>)?.Depth ?? "") };
    return xmlResponse(`<d:response><d:prop><c:calendar-data>BEGIN:VCALENDAR&#10;BEGIN:VEVENT&#10;UID:x&#10;END:VEVENT&#10;END:VCALENDAR</c:calendar-data></d:prop></d:response>`);
  };
  const events = await caldavFetchEvents(new URL("https://dav.example.com/cal/anna/"), auth, "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", fakeFetch);
  assert.equal(events.length, 1);
  assert.match(events[0] ?? "", /UID:x/);
  assert.equal(seen.method, "REPORT");
  assert.equal(seen.depth, "1");
  assert.equal(seen.auth, `Basic ${Buffer.from("u:p").toString("base64")}`);
  assert.match(seen.body ?? "", /time-range start="20261201T000000Z" end="20270101T000000Z"/);
});

test("caldavFetchEvents: ошибки авторизации, редиректа и сети", async () => {
  await assert.rejects(() => caldavFetchEvents(base, auth, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", async () => xmlResponse("", 401)), (e: unknown) => e instanceof CaldavError && e.code === "caldav_auth_failed");
  await assert.rejects(() => caldavFetchEvents(base, auth, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", async () => new Response("", { status: 302, headers: { location: "https://evil.example.com/" } })), (e: unknown) => e instanceof CaldavError && e.code === "redirect_not_allowed");
  await assert.rejects(() => caldavFetchEvents(base, auth, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", async () => { throw new Error("dns"); }), (e: unknown) => e instanceof CaldavError && e.code === "caldav_fetch_failed");
});

test("caldavHomeSet и caldavSync: discover и приватный IP запрещены", async () => {
  const fakeFetch = async (url: URL | string): Promise<Response> => {
    const href = String(url);
    if (href.endsWith("/principals/anna/")) return xmlResponse(`<d:response><d:prop><c:calendar-home-set><d:href>/cal/anna/</d:href></c:calendar-home-set></d:prop></d:response>`);
    if (href.endsWith("/cal/anna/")) return xmlResponse(`<d:response><d:href>/cal/anna/work/</d:href><d:resourcetype><c:calendar/></d:resourcetype></d:response>`);
    if (href.endsWith("/cal/anna/work/")) return xmlResponse(`<d:response><c:calendar-data>BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:ok\nEND:VEVENT\nEND:VCALENDAR</c:calendar-data></d:response>`);
    return xmlResponse(`<d:response><d:href>/principals/anna/</d:href></d:response>`);
  };
  const home = await caldavHomeSet(base, auth, fakeFetch);
  assert.equal(home.toString(), "https://dav.example.com/cal/anna/");
  const events = await caldavSync(base, auth, "2026-12-01T00:00:00.000Z", "2026-12-31T00:00:00.000Z", fakeFetch);
  assert.equal(events.length, 1);
  assert.match(events[0] ?? "", /UID:ok/);
  await assert.rejects(() => caldavSync(new URL("http://127.0.0.1/"), auth, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", fakeFetch));
});
