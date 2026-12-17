/**
 * Нормализация ответа 6.7 Coffee /timesheet (или уже готовых rows) в данные
 * для PDF-шаблона timesheet-report.
 */
import type { TimesheetReportData } from "./report-schemas.js";

const MATCH_LABELS: Record<string, string> = {
  ok: "Ок",
  expected: "Ожидается",
  absent: "Отсутствует",
  replacement: "Замена",
  unscheduled: "Вне графика",
  off_but_worked: "Работа в выходной",
  off: "Выходной",
  late: "Опоздание",
  early: "Ранний уход",
  open_shift: "Смена открыта",
  no_plan: "Без плана",
  unknown_employee: "Не определён",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function roundHours(minutes: number): number {
  return Math.round((minutes / 60) * 10) / 10;
}

function timeFromMs(ms: unknown): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Moscow",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(ms));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${map.hour ?? "00"}:${map.minute ?? "00"}`;
  } catch {
    return "";
  }
}

function shiftLabel(rec: Record<string, unknown>): string {
  const start = str(rec.plannedStart);
  const end = str(rec.plannedEnd);
  if (start && end) return `${start}–${end}`;
  const actual = Array.isArray(rec.actual) ? rec.actual : [];
  const first = actual.map((row) => asRecord(row)).find((row) => row !== null);
  if (first) {
    const s = timeFromMs(first.startedAt);
    const e = timeFromMs(first.endedAt);
    if (s && e) return `${s}–${e}`;
  }
  return "—";
}

export function normalizeCoffeeTimesheetToReport(rawInput: unknown): TimesheetReportData {
  const raw = asRecord(rawInput) ?? {};
  const nested = asRecord(raw.data);
  const source = nested && (Array.isArray(nested.reconciliation) || Array.isArray(nested.rows) || Array.isArray(nested.planned))
    ? nested
    : raw;

  const month = str(source.month) || undefined;
  const storeName = str(source.storeName) || undefined;
  const generatedAtLabel = new Date().toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  // Already normalized input.
  const normalizedRows = Array.isArray(source.rows) ? source.rows.map(asRecord).filter((r): r is Record<string, unknown> => r !== null) : null;
  if (normalizedRows && normalizedRows.length > 0) {
    const rows = normalizedRows.map((row) => ({
      date: str(row.date) || str(row.day) || "—",
      employee: str(row.employee) || str(row.employeeName) || "Сотрудник",
      ...(str(row.shift) ? { shift: str(row.shift) } : {}),
      hours: num(row.hours),
      ...(num(row.overtime) ? { overtime: num(row.overtime) } : {}),
      ...(str(row.status) ? { status: str(row.status) } : {}),
      ...(str(row.notes) ? { notes: str(row.notes) } : {}),
    }));
    const hours = rows.reduce((s, r) => s + r.hours, 0);
    const overtime = rows.reduce((s, r) => s + (r.overtime ?? 0), 0);
    return {
      title: str(source.title) || (storeName ? `Табель — ${storeName}` : "Табель учёта рабочего времени"),
      ...(storeName ? { storeName } : {}),
      ...(month ? { month } : {}),
      generatedAtLabel,
      summary: {
        shifts: rows.length,
        hours,
        overtime,
        pending: rows.filter((r) => /ожид|pending/i.test(r.status ?? "")).length,
        employees: new Set(rows.map((r) => r.employee)).size,
      },
      rows,
    };
  }

  const reconciliation = Array.isArray(source.reconciliation)
    ? source.reconciliation.map(asRecord).filter((r): r is Record<string, unknown> => r !== null)
    : [];

  const rows = reconciliation.map((rec) => {
    const plannedMinutes = num(rec.plannedMinutes);
    const actualMinutes = num(rec.actualMinutes);
    const overtimeMinutes = plannedMinutes > 0 && actualMinutes > plannedMinutes ? actualMinutes - plannedMinutes : 0;
    const match = str(rec.match);
    const warnings = Array.isArray(rec.warnings) ? rec.warnings.map((w) => str(w)).filter(Boolean) : [];
    return {
      date: str(rec.day) || "—",
      employee: str(rec.employeeName) || "Сотрудник не определён",
      shift: shiftLabel(rec),
      hours: roundHours(actualMinutes),
      ...(overtimeMinutes > 0 ? { overtime: roundHours(overtimeMinutes) } : {}),
      status: MATCH_LABELS[match] ?? (str(rec.planStatus) || "—"),
      ...(warnings.length ? { notes: warnings.join("; ") } : {}),
    };
  });

  const employeeMap = new Map<string, { shifts: number; hours: number; overtime: number; pending: number }>();
  for (const row of rows) {
    const item = employeeMap.get(row.employee) ?? { shifts: 0, hours: 0, overtime: 0, pending: 0 };
    item.shifts += 1;
    item.hours += row.hours ?? 0;
    item.overtime += row.overtime ?? 0;
    if (/ожид|pending/i.test(row.status ?? "")) item.pending += 1;
    employeeMap.set(row.employee, item);
  }
  const employees = [...employeeMap.entries()]
    .map(([name, item]) => ({
      name,
      shifts: item.shifts,
      hours: Math.round(item.hours * 10) / 10,
      overtime: Math.round(item.overtime * 10) / 10,
      status: item.pending > 0 ? "Есть ожидающие" : "Готово",
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));

  const totalHours = Math.round(rows.reduce((s, r) => s + (r.hours ?? 0), 0) * 10) / 10;
  const totalOvertime = Math.round(rows.reduce((s, r) => s + (r.overtime ?? 0), 0) * 10) / 10;
  const pending = rows.filter((r) => /ожид|pending/i.test(r.status ?? "")).length;

  return {
    title: storeName ? `Табель — ${storeName}` : "Табель учёта рабочего времени",
    ...(storeName ? { storeName } : {}),
    ...(month ? { month } : {}),
    generatedAtLabel,
    summary: {
      shifts: rows.length,
      hours: totalHours,
      overtime: totalOvertime,
      pending,
      employees: employees.length,
    },
    employees,
    rows,
    footerNote: "Источник: 6.7 Coffee /timesheet",
  };
}
