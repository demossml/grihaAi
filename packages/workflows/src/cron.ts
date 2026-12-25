export interface CronFields {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
}

function parseField(raw: string, min: number, max: number, label: string): Set<number> {
  const result = new Set<number>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) throw new Error(`cron_${label}_empty`);
    const [rangePart, stepPart] = trimmed.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) throw new Error(`cron_${label}_step`);
    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart?.includes("-")) {
      const [a, b] = rangePart.split("-");
      start = Number(a);
      end = Number(b);
    } else {
      start = Number(rangePart);
      end = stepPart === undefined ? start : max;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) throw new Error(`cron_${label}_range`);
    for (let value = start; value <= end; value += step) result.add(value);
  }
  if (result.size === 0) throw new Error(`cron_${label}_empty`);
  return result;
}

export function parseCronExpression(expression: string): CronFields {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("cron_requires_5_fields");
  return {
    minutes: parseField(parts[0]!, 0, 59, "minute"),
    hours: parseField(parts[1]!, 0, 23, "hour"),
    days: parseField(parts[2]!, 1, 31, "day"),
    months: parseField(parts[3]!, 1, 12, "month"),
    weekdays: parseField(parts[4]!, 0, 6, "weekday"),
  };
}

function zonedParts(date: Date, timeZone: string): { minute: number; hour: number; day: number; month: number; weekday: number } {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    minute: "2-digit",
    hour: "2-digit",
    day: "2-digit",
    month: "2-digit",
    weekday: "short",
  });
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) map[part.type] = part.value;
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    minute: Number(map.minute),
    hour: Number(map.hour) % 24,
    day: Number(map.day),
    month: Number(map.month),
    weekday: weekdayMap[map.weekday ?? "Sun"] ?? 0,
  };
}

export function nextCronTime(expression: string, from: Date = new Date(), timeZone = "UTC"): Date {
  const fields = parseCronExpression(expression);
  const candidate = new Date(from.getTime());
  candidate.setUTCSeconds(0, 0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  const maxMinutes = 366 * 24 * 60;
  for (let i = 0; i < maxMinutes; i += 1) {
    const parts = zonedParts(candidate, timeZone);
    if (
      fields.minutes.has(parts.minute) &&
      fields.hours.has(parts.hour) &&
      fields.days.has(parts.day) &&
      fields.months.has(parts.month) &&
      fields.weekdays.has(parts.weekday)
    ) {
      return new Date(candidate.getTime());
    }
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  }
  throw new Error("cron_no_occurrence_within_year");
}
