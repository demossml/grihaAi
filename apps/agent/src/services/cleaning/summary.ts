/**
 * Shift/day summary for cleaning checks (P06). Pure aggregation + formatting.
 * Timezone: Europe/Moscow (UTC+3, no DST), consistent with reminders.
 */
import type { CleaningCheckRecord } from "./types.js";
import { startOfMskDay } from "./run-check.js";

export interface CleaningSummaryCounts {
  total: number;
  ok: number;
  remarks: number;
  bad: number;
  unknown: number;
  needsReview: number;
  escalated: number;
  confirmed: number;
  dismissed: number;
  zones: Array<{ zone: string; count: number }>;
}

export function summarizeCleaningChecks(records: CleaningCheckRecord[]): CleaningSummaryCounts {
  const zones = new Map<string, number>();
  const counts: CleaningSummaryCounts = {
    total: records.length,
    ok: 0,
    remarks: 0,
    bad: 0,
    unknown: 0,
    needsReview: 0,
    escalated: 0,
    confirmed: 0,
    dismissed: 0,
    zones: [],
  };
  for (const r of records) {
    if (r.verdict === "ok") counts.ok++;
    else if (r.verdict === "remarks") counts.remarks++;
    else if (r.verdict === "bad") counts.bad++;
    else counts.unknown++;
    if (r.status === "needs_review") counts.needsReview++;
    if (r.status === "escalated") counts.escalated++;
    if (r.status === "confirmed") counts.confirmed++;
    if (r.status === "dismissed") counts.dismissed++;
    const zone = (r.zone || "не указана").trim() || "не указана";
    zones.set(zone, (zones.get(zone) ?? 0) + 1);
  }
  counts.zones = [...zones.entries()]
    .map(([zone, count]) => ({ zone, count }))
    .sort((a, b) => b.count - a.count || a.zone.localeCompare(b.zone));
  return counts;
}

export function mskDayLabel(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
  }).format(now);
}

/** Current MSK day [from, to) as ISO instants. */
export function mskDayRange(now: Date = new Date()): { from: string; to: string } {
  const from = startOfMskDay(now);
  const to = new Date(new Date(from).getTime() + 24 * 60 * 60 * 1000).toISOString();
  return { from, to };
}

/** "YYYY-MM-DD" (MSK) → [from, to) ISO. Invalid input → undefined. */
export function parseDayRange(
  from?: string,
  to?: string,
): { from?: string; to?: string } | undefined {
  const parse = (value: string | undefined, endExclusive: boolean): string | undefined => {
    if (!value) return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    const iso = day
      ? new Date(`${trimmed}T00:00:00+03:00`)
      : new Date(trimmed);
    if (Number.isNaN(iso.getTime())) return undefined;
    return endExclusive
      ? new Date(iso.getTime() + 24 * 60 * 60 * 1000).toISOString()
      : iso.toISOString();
  };
  const f = parse(from, false);
  const t = parse(to, true);
  if ((from && !f) || (to && !t)) return undefined;
  return { from: f, to: t };
}

export function formatCleaningSummary(
  counts: CleaningSummaryCounts,
  opts: { dayLabel?: string; chatTitle?: string; threadId?: string } = {},
): string {
  const title = opts.chatTitle?.trim();
  const scope = title ? `${title}${opts.threadId ? ` · тема ${opts.threadId}` : ""}` : "Уборка";
  const header = `🧹 ${scope}${opts.dayLabel ? ` · ${opts.dayLabel}` : ""}`;
  if (counts.total === 0) {
    return [header, "Проверок нет."].join("\n");
  }
  const lines = [
    header,
    `Всего проверок: ${counts.total}`,
    `Вердикты: ок ${counts.ok} · замечания ${counts.remarks} · плохо ${counts.bad} · не видно ${counts.unknown}`,
  ];
  const attention = counts.needsReview + counts.escalated;
  if (attention > 0) lines.push(`Требуют внимания: ${attention} (на проверке/эскалация)`);
  if (counts.confirmed > 0 || counts.dismissed > 0) {
    lines.push(`Подтверждено/отклонено: ${counts.confirmed}/${counts.dismissed}`);
  }
  if (counts.zones.length > 0) {
    lines.push(
      `Зоны: ${counts.zones
        .slice(0, 5)
        .map((z) => `${z.zone} ${z.count}`)
        .join(" · ")}`,
    );
  }
  return lines.join("\n");
}
