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

/** Local wall-clock parts of an instant in a timezone. */
export function zonedParts(iso: string, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  return localParts(new Date(iso), timeZone);
}

/** "HH:MM" in the given timezone. */
export function localHHMM(iso: string, timeZone: string): string {
  const p = localParts(new Date(iso), timeZone);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** "YYYY-MM-DD" in the given timezone. */
export function localYMD(iso: string, timeZone: string): string {
  const p = localParts(new Date(iso), timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Local wall-clock date+time in a timezone → UTC ISO instant (two-pass, DST-safe). */
export function zonedDateTimeToIso(ymd: string, hhmm: string, timeZone: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const naive = Date.UTC(y, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0, 0);
  const off1 = tzOffsetMs(new Date(naive), timeZone);
  const off2 = tzOffsetMs(new Date(naive - off1), timeZone);
  return new Date(naive - off2).toISOString();
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Тихие часы: если локальное время получателя внутри [quietStart, quietEnd) (окно может
 * переходить полночь) — вернуть момент, когда доставка снова разрешена (quietEnd в TZ),
 * не позже чем через 12 часов. Если тихих часов сейчас нет — undefined.
 */
export function quietDeferUntil(nowIso: string, timeZone: string, quietStart: string, quietEnd: string): string | undefined {
  const start = hhmmToMinutes(quietStart);
  const end = hhmmToMinutes(quietEnd);
  if (start === end) return undefined;
  const p = localParts(new Date(nowIso), timeZone);
  const cur = p.hour * 60 + p.minute;
  const inQuiet = start < end ? cur >= start && cur < end : cur >= start || cur < end;
  if (!inQuiet) return undefined;
  // Дата, когда заканчивается окно: сегодня, если конец позже «сейчас» и окно не переходит полночь; иначе завтра.
  const wraps = start > end;
  const endMinuteCandidate = end;
  const endIsTomorrow = wraps && cur >= start ? true : endMinuteCandidate <= cur;
  const dayShift = endIsTomorrow ? 1 : 0;
  const dayNaive = new Date(Date.UTC(p.year, p.month - 1, p.day + dayShift));
  const ymd = `${dayNaive.getUTCFullYear()}-${String(dayNaive.getUTCMonth() + 1).padStart(2, "0")}-${String(dayNaive.getUTCDate()).padStart(2, "0")}`;
  let candidate = zonedDateTimeToIso(ymd, quietEnd, timeZone);
  const maxDefer = new Date(nowIso).getTime() + 12 * 60 * 60 * 1000;
  if (new Date(candidate).getTime() > maxDefer) candidate = new Date(maxDefer).toISOString();
  return candidate;
}

const WEEKDAY_BY_CODE: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 0 };

/**
 * Следующее срабатывание RRULE-напоминания после `afterIso` (строго позже).
 * Поддерживает FREQ=DAILY/WEEKLY/MONTHLY, INTERVAL, BYDAY, BYMONTHDAY (1..31 и -1).
 * Без BYDAY/BYMONTHDAY поведение совпадает с прежним nextRecurrence (DAILY +n дней,
 * WEEKLY +7n дней, MONTHLY +n месяцев с клампингом числа).
 */
export function nextOccurrence(schedule: { kind: string; rrule?: string; dtstart?: string }, afterIso: string, timeZone: string = appTimeZone()): string | undefined {
  if (schedule.kind !== "rrule" || !schedule.rrule) return undefined;
  const parts: Record<string, string> = {};
  for (const part of schedule.rrule.split(";")) {
    const [k, v] = part.split("=", 2);
    if (k && v !== undefined) parts[k.trim().toUpperCase()] = v.trim();
  }
  const freq = (parts.FREQ ?? "").toUpperCase();
  const interval = Math.max(1, Number(parts.INTERVAL ?? "1") || 1);
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY") return undefined;
  const after = new Date(afterIso);
  if (!Number.isFinite(after.getTime())) return undefined;
  const byday = (parts.BYDAY ?? "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const bymonthday = (parts.BYMONTHDAY ?? "").split(",").map((x) => Number(x.trim())).filter((n) => Number.isFinite(n) && n !== 0);
  if (byday.length === 0 && bymonthday.length === 0) {
    if (freq === "DAILY") return addTimeInTimeZone(afterIso, { days: interval }, timeZone);
    if (freq === "WEEKLY") return addTimeInTimeZone(afterIso, { days: 7 * interval }, timeZone);
    return addTimeInTimeZone(afterIso, { months: interval }, timeZone);
  }
  const dtstartIso = schedule.dtstart && Number.isFinite(new Date(schedule.dtstart).getTime()) ? schedule.dtstart : afterIso;
  const st = localParts(new Date(dtstartIso), timeZone);
  const hhmm = `${String(st.hour).padStart(2, "0")}:${String(st.minute).padStart(2, "0")}`;
  const second = st.second;
  const ymdToIso = (y: number, m: number, d: number): string => {
    const naive = Date.UTC(y, m - 1, d, st.hour, st.minute, second);
    const off1 = tzOffsetMs(new Date(naive), timeZone);
    const off2 = tzOffsetMs(new Date(naive - off1), timeZone);
    return new Date(naive - off2).toISOString();
  };
  const afterMs = after.getTime();

  if (freq === "WEEKLY" && byday.length > 0) {
    const days = new Set(byday.map((c) => WEEKDAY_BY_CODE[c]).filter((n) => n !== undefined));
    const startDay = Date.UTC(st.year, st.month - 1, st.day);
    // Понедельник недели dtstart — для учёта INTERVAL.
    const startWeekday = new Date(startDay).getUTCDay();
    const mondayOffset = (startWeekday + 6) % 7;
    const startMonday = startDay - mondayOffset * 86_400_000;
    const cur = localParts(after, timeZone);
    let cursor = Date.UTC(cur.year, cur.month - 1, cur.day) + 86_400_000; // начинаем со следующего дня
    for (let i = 0; i < 400; i++, cursor += 86_400_000) {
      const wd = new Date(cursor).getUTCDay();
      if (!days.has(wd)) continue;
      const weeksSince = Math.round((cursor - ((wd + 6) % 7) * 86_400_000 - startMonday) / (7 * 86_400_000));
      if (weeksSince % interval !== 0) continue;
      const c = new Date(cursor);
      const iso = ymdToIso(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate());
      if (new Date(iso).getTime() > afterMs) return iso;
    }
    return undefined;
  }

  if (freq === "MONTHLY" && bymonthday.length > 0) {
    const cur = localParts(after, timeZone);
    let y = cur.year;
    let m = cur.month;
    const startIndex = st.year * 12 + (st.month - 1);
    for (let i = 0; i < 60; i++) {
      const idx = y * 12 + (m - 1);
      if ((idx - startIndex) % interval === 0) {
        const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const targets = bymonthday
          .map((d) => (d < 0 ? daysInMonth + 1 + d : Math.min(d, daysInMonth)))
          .filter((d) => d >= 1 && d <= daysInMonth)
          .sort((a, b) => a - b);
        for (const d of targets) {
          const iso = ymdToIso(y, m, d);
          if (new Date(iso).getTime() > afterMs) return iso;
        }
      }
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return undefined;
  }

  // DAILY с BYDAY: ограничение на дни недели.
  if (freq === "DAILY" && byday.length > 0) {
    const days = new Set(byday.map((c) => WEEKDAY_BY_CODE[c]).filter((n) => n !== undefined));
    const cur = localParts(after, timeZone);
    let cursor = Date.UTC(cur.year, cur.month - 1, cur.day);
    for (let i = 0; i < 400; i++, cursor += 86_400_000) {
      const c = new Date(cursor);
      if (!days.has(c.getUTCDay())) continue;
      const iso = ymdToIso(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate());
      if (new Date(iso).getTime() > afterMs) return iso;
    }
    return undefined;
  }
  void hhmm;
  return undefined;
}

/** ISO 8601 duration (PT30M, P1D, PT1H30M) → миллисекунды; null, если не распознана. */
export function parseIsoDurationMs(value: string): number | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(value.trim());
  if (!m) return null;
  const n = (i: number) => (m[i] ? Number(m[i]) : 0);
  const ms = n(1) * 604_800_000 + n(2) * 86_400_000 + n(3) * 3_600_000 + n(4) * 60_000 + n(5) * 1_000;
  return ms > 0 ? ms : null;
}
