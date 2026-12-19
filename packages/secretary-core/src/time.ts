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
