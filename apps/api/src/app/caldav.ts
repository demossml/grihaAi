/**
 * Q5: read-only CalDAV-синхронизация (PROPFIND + REPORT calendar-query).
 * Без внешних зависимостей: разбор XML минимальный, события парсятся существующим parseIcs.
 */
import { assertSafeIcsUrl } from "./calendar-ics.js";

export class CaldavError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

export interface CaldavAuth {
  username: string;
  password: string;
}

export type FetchLike = (input: URL | string, init?: RequestInit) => Promise<Response>;

const MAX_BODY = 1_000_000;
const TIMEOUT_MS = 10_000;

function basicAuth(auth: CaldavAuth): string {
  return `Basic ${Buffer.from(`${auth.username}:${auth.password}`, "utf8").toString("base64")}`;
}

async function davRequest(url: URL, method: string, auth: CaldavAuth, headers: Record<string, string>, body: string | undefined, fetchImpl: FetchLike): Promise<string> {
  const safe = assertSafeIcsUrl(url.toString());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(safe, {
      method,
      headers: { Authorization: basicAuth(auth), ...headers },
      ...(body !== undefined ? { body } : {}),
      signal: controller.signal,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) throw new CaldavError("redirect_not_allowed");
    if (response.status === 401 || response.status === 403) throw new CaldavError("caldav_auth_failed");
    if (response.status === 404) throw new CaldavError("caldav_not_found");
    if (response.status >= 400) throw new CaldavError("caldav_http_error");
    const text = await response.text();
    if (text.length > MAX_BODY) throw new CaldavError("caldav_too_large");
    return text;
  } catch (error) {
    if (error instanceof CaldavError) throw error;
    throw new CaldavError("caldav_fetch_failed");
  } finally {
    clearTimeout(timer);
  }
}

export function extractHrefs(xml: string, tag: "calendar-home-set" | "calendar" | "response"): string[] {
  const hrefs: string[] = [];
  const blockRe = tag === "calendar-home-set"
    ? /<(?:[\w-]+:)?calendar-home-set[^>]*>[\s\S]*?<(?:[\w-]+:)?href[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/gi
    : new RegExp(`<(?:[\\w-]+:)?${tag}[^>]*>[\\s\\S]*?<(?:[\\w-]+:)?href[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?href>`, "gi");
  for (const match of xml.matchAll(blockRe)) {
    const href = match[1]?.trim();
    if (href) hrefs.push(href);
  }
  return [...new Set(hrefs)];
}

export function extractCalendarData(xml: string): string[] {
  const out: string[] = [];
  for (const match of xml.matchAll(/<(?:[\w-]+:)?calendar-data[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?calendar-data>/gi)) {
    const raw = match[1] ?? "";
    out.push(raw.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim());
  }
  return out;
}

/** Находит URL корневого календаря пользователя (calendar-home-set) через PROPFIND. */
export async function caldavHomeSet(baseUrl: URL, auth: CaldavAuth, fetchImpl: FetchLike): Promise<URL> {
  const body = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`;
  const xml = await davRequest(baseUrl, "PROPFIND", auth, { Depth: "0", "Content-Type": "application/xml; charset=utf-8" }, body, fetchImpl);
  const principalHref = extractHrefs(xml, "response")[0];
  if (!principalHref) throw new CaldavError("caldav_principal_not_found");
  const principalUrl = new URL(principalHref, baseUrl);
  const homeXml = await davRequest(principalUrl, "PROPFIND", auth, { Depth: "0", "Content-Type": "application/xml; charset=utf-8" }, `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:calendar-home-set/></d:prop></d:propfind>`, fetchImpl);
  const homeHref = extractHrefs(homeXml, "calendar-home-set")[0];
  if (!homeHref) throw new CaldavError("caldav_home_not_found");
  return new URL(homeHref, principalUrl);
}

/** REPORT calendar-query за диапазон; возвращает ICS-строки событий. */
export async function caldavFetchEvents(calendarUrl: URL, auth: CaldavAuth, fromIso: string, toIso: string, fetchImpl: FetchLike): Promise<string[]> {
  const from = fromIso.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const to = toIso.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const body = `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${from}" end="${to}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
  const xml = await davRequest(calendarUrl, "REPORT", auth, { Depth: "1", "Content-Type": "application/xml; charset=utf-8" }, body, fetchImpl);
  return extractCalendarData(xml);
}

/** Полный цикл: discover home-set → взять календарь по URL пользователя или первый из home-set. */
export async function caldavSync(calendarUrlOrBase: URL, auth: CaldavAuth, fromIso: string, toIso: string, fetchImpl: FetchLike): Promise<string[]> {
  const base = assertSafeIcsUrl(calendarUrlOrBase.toString());
  const calendarsXml = await davRequest(base, "PROPFIND", auth, { Depth: "1", "Content-Type": "application/xml; charset=utf-8" }, `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`, fetchImpl);
  const calendarHrefs = extractHrefs(calendarsXml, "calendar");
  if (calendarHrefs.length > 0) {
    const first = new URL(calendarHrefs[0] ?? "", base);
    return caldavFetchEvents(first, auth, fromIso, toIso, fetchImpl);
  }
  const home = await caldavHomeSet(base, auth, fetchImpl);
  const homeXml = await davRequest(home, "PROPFIND", auth, { Depth: "1", "Content-Type": "application/xml; charset=utf-8" }, `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`, fetchImpl);
  const hrefs = extractHrefs(homeXml, "response").filter((href) => href.endsWith("/") && !href.endsWith("/inbox/") && !href.endsWith("/outbox/"));
  if (hrefs.length === 0) throw new CaldavError("caldav_no_calendars");
  const target = new URL(hrefs[hrefs.length > 1 ? 1 : 0] ?? "", home);
  return caldavFetchEvents(target, auth, fromIso, toIso, fetchImpl);
}
