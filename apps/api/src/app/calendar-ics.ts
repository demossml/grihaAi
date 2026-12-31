/**
 * W13: подписка на внешний .ics (read-only) + SSRF-guard.
 */
import type { SecretaryStore } from "@griha/secretary-data";

export interface ParsedIcsEvent {
  uid: string;
  summary: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
}

export class IcsUrlError extends Error {
  constructor(public readonly code: "invalid_url" | "insecure_scheme" | "private_address") {
    super(code);
  }
}

const PRIVATE_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;

/** Запрет не-https, localhost, приватных диапазонов и IPv6 loopback. */
export function assertSafeIcsUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new IcsUrlError("invalid_url");
  }
  if (url.protocol !== "https:") throw new IcsUrlError("insecure_scheme");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (PRIVATE_HOST_RE.test(host) || host.endsWith(".local") || host.endsWith(".internal")) throw new IcsUrlError("private_address");
  return url;
}

function unescapeIcs(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

function parseIcsDate(value: string): { iso: string; allDay: boolean } | null {
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (dateOnly) {
    const iso = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00.000Z`;
    return Number.isFinite(Date.parse(iso)) ? { iso, allDay: true } : null;
  }
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(value);
  if (!dateTime) return null;
  const iso = `${dateTime[1]}-${dateTime[2]}-${dateTime[3]}T${dateTime[4]}:${dateTime[5]}:${dateTime[6]}.000Z`;
  return Number.isFinite(Date.parse(iso)) ? { iso, allDay: false } : null;
}

/** Парсит VEVENT-блоки (summary, dtstart/dtend, uid). Без RRULE — одно событие на VEVENT. */
export function parseIcs(text: string): ParsedIcsEvent[] {
  const unfolded = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").replace(/\r\n/g, "\n");
  const events: ParsedIcsEvent[] = [];
  let current: Record<string, string> | null = null;
  for (const line of unfolded.split("\n")) {
    if (line === "BEGIN:VEVENT") {
      current = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (current) {
        const start = parseIcsDate(current.DTSTART ?? "");
        const endRaw = current.DTEND ? parseIcsDate(current.DTEND) : null;
        if (start && current.SUMMARY) {
          const endsAt = endRaw?.iso ?? new Date(Date.parse(start.iso) + (start.allDay ? 86_400_000 : 3_600_000)).toISOString();
          events.push({
            uid: current.UID ?? `${current.DTSTART}-${current.SUMMARY}`.slice(0, 120),
            summary: unescapeIcs(current.SUMMARY).slice(0, 300),
            startsAt: start.iso,
            endsAt,
            allDay: start.allDay,
          });
        }
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const keyRaw = line.slice(0, colon);
    const key = keyRaw.split(";")[0]!.toUpperCase();
    const value = line.slice(colon + 1).trim();
    if (key === "SUMMARY" || key === "UID" || key === "DTSTART" || key === "DTEND") current[key] = value;
  }
  return events;
}

/** Добавляет VALARM/экранирование в экспорт (W13.2). */
export function icsValarm(): string {
  return "BEGIN:VALARM\nTRIGGER:-PT15M\nACTION:DISPLAY\nDESCRIPTION:Напоминание\r\nEND:VALARM\n";
}

/** Импорт распарсенных событий в календарь пользователя; идемпотентно по source_ref. */
export function importIcsEvents(
  store: SecretaryStore,
  input: { tenantId: string; ownerId: string; connectionId: string; events: ParsedIcsEvent[]; timezone?: string },
): { imported: number; skipped: number } {
  let imported = 0;
  let skipped = 0;
  for (const event of input.events) {
    const sourceRef = `ics:${input.connectionId}:${event.uid}`;
    if (store.findCalendarEventBySourceRef(input.tenantId, sourceRef)) {
      skipped += 1;
      continue;
    }
    store.createCalendarEvent({
      tenantId: input.tenantId,
      ownerId: input.ownerId,
      title: event.summary,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      allDay: event.allDay,
      timezone: input.timezone ?? "Europe/Moscow",
      source: "ics",
      sourceRef,
    });
    imported += 1;
  }
  return { imported, skipped };
}
