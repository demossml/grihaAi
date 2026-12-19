/**
 * Timezone-aware day/month boundaries for token budgets (R-09).
 * Default timezone comes from GRIHA_TZ (Europe/Moscow) — budgets roll over at
 * local midnight, not UTC.
 */
export const APP_TIMEZONE_DEFAULT = "Europe/Moscow";

export function appTimeZone(): string {
  return process.env.GRIHA_TZ?.trim() || APP_TIMEZONE_DEFAULT;
}

function tzOffsetMs(date: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) map[part.type] = part.value;
  const asUtc = Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day), Number(map.hour), Number(map.minute), Number(map.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function localMidnightUtc(now: Date, timeZone: string, monthStart: boolean): Date {
  const offset = tzOffsetMs(now, timeZone);
  const local = new Date(now.getTime() + offset);
  const naive = Date.UTC(
    local.getUTCFullYear(),
    monthStart ? local.getUTCMonth() : local.getUTCMonth(),
    monthStart ? 1 : local.getUTCDate(),
    0,
    0,
    0,
  );
  // Second pass: resolve the offset at the local midnight instant itself (DST-safe).
  const offset2 = tzOffsetMs(new Date(naive - offset), timeZone);
  return new Date(naive - offset2);
}

export function startOfDayInTimeZone(now: Date, timeZone: string = appTimeZone()): Date {
  return localMidnightUtc(now, timeZone, false);
}

export function startOfMonthInTimeZone(now: Date, timeZone: string = appTimeZone()): Date {
  return localMidnightUtc(now, timeZone, true);
}

function localParts(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const map: Record<string, string> = {};
  for (const part of dtf.formatToParts(date)) map[part.type] = part.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/**
 * R-28: add days/months to an ISO instant in a local timezone (DST-safe; MONTHLY clamps
 * e.g. 31 Jan + 1 month → 28/29 Feb). Returns undefined for an invalid input.
 */
export function addTimeInTimeZone(
  iso: string,
  delta: { days?: number; months?: number },
  timeZone: string = appTimeZone(),
): string | undefined {
  const base = new Date(iso);
  if (!Number.isFinite(base.getTime())) return undefined;
  const p = localParts(base, timeZone);
  let year = p.year;
  let month = p.month; // 1..12
  let day = p.day;
  if (delta.months) {
    const total = year * 12 + (month - 1) + delta.months;
    year = Math.floor(total / 12);
    month = (total % 12 + 12) % 12 + 1;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    day = Math.min(day, daysInMonth);
  }
  if (delta.days) {
    const shifted = new Date(Date.UTC(year, month - 1, day + delta.days));
    year = shifted.getUTCFullYear();
    month = shifted.getUTCMonth() + 1;
    day = shifted.getUTCDate();
  }
  const naive = Date.UTC(year, month - 1, day, p.hour, p.minute, p.second);
  // Resolve the offset at the target instant (two-pass, DST-safe).
  const offset1 = tzOffsetMs(new Date(naive), timeZone);
  const offset2 = tzOffsetMs(new Date(naive - offset1), timeZone);
  return new Date(naive - offset2).toISOString();
}
