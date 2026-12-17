/**
 * timesheet-report: красивый PDF-табель (A4 landscape): сводка, сотрудники,
 * детальная таблица смен. Используется агентом для ответа PDF по запросу «табель».
 */
import type { RenderRequest } from "@griha/render-contracts";
import { renderPdfBuffer } from "../pdf.js";
import { SpecBuilder, type Spec } from "./spec.js";
import { REPORT_COLORS } from "../layout/tokens.js";
import { buildReportShellSpec } from "../layout/shell.js";
import { addReportTable } from "../layout/table.js";

export interface TimesheetReportRow {
  date: string;
  employee: string;
  shift?: string;
  hours?: number;
  overtime?: number;
  status?: string;
  notes?: string;
}

export interface TimesheetReportEmployee {
  name: string;
  shifts?: number;
  hours?: number;
  overtime?: number;
  status?: string;
}

export interface TimesheetReportInput {
  title?: string;
  storeName?: string;
  month?: string;
  generatedAtLabel?: string;
  summary?: {
    shifts?: number;
    hours?: number;
    overtime?: number;
    pending?: number;
    employees?: number;
  };
  employees?: TimesheetReportEmployee[];
  rows: TimesheetReportRow[];
  footerNote?: string;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function hoursLabel(value: unknown): string {
  const n = num(value);
  return `${n.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} ч`;
}

export function buildTimesheetReportSpec(input: TimesheetReportInput): Spec {
  const title = input.title?.trim() || "Табель учёта рабочего времени";
  const subtitle = [
    input.storeName ? `Точка: ${input.storeName}` : "",
    input.month ? `Период: ${input.month}` : "",
    input.generatedAtLabel ? `Сформировано: ${input.generatedAtLabel}` : "",
  ].filter(Boolean);

  return buildReportShellSpec(
    {
      documentTitle: title,
      subtitleLines: subtitle,
      footerText: input.footerNote ?? "Табель сформирован автоматически",
      orientation: "landscape",
    },
    (b: SpecBuilder) => {
      const summary = input.summary ?? {};
      const rows = input.rows ?? [];
      const employees = input.employees ?? [];
      const shifts = num(summary.shifts ?? rows.length);
      const hours = num(summary.hours ?? rows.reduce((s, r) => s + num(r.hours), 0));
      const overtime = num(summary.overtime ?? rows.reduce((s, r) => s + num(r.overtime), 0));
      const pending = num(summary.pending ?? rows.filter((r) => /ожид|pending/i.test(r.status ?? "")).length);

      b.add("Heading", { text: "Сводка", level: "h2", color: REPORT_COLORS.accent });
      addReportTable(b, {
        columns: [
          { header: "Смен", align: "center", width: "25%" },
          { header: "Часов", align: "center", width: "25%" },
          { header: "Переработка", align: "center", width: "25%" },
          { header: "Ожидают", align: "center", width: "25%" },
        ],
        rows: [[String(shifts), hoursLabel(hours), hoursLabel(overtime), String(pending)]],
        fontSize: 10,
      });
      b.add("Spacer", { height: 10 });

      if (employees.length > 0) {
        b.add("Heading", { text: "Сотрудники", level: "h2", color: REPORT_COLORS.accent });
        addReportTable(b, {
          columns: [
            { header: "Сотрудник", align: "left", width: "34%" },
            { header: "Смен", align: "center", width: "12%" },
            { header: "Часов", align: "right", width: "16%" },
            { header: "Переработка", align: "right", width: "16%" },
            { header: "Статус", align: "left", width: "22%" },
          ],
          rows: employees.map((e) => [
            e.name,
            String(num(e.shifts)),
            hoursLabel(e.hours),
            hoursLabel(e.overtime),
            e.status ?? "",
          ]),
          fontSize: 9,
        });
        b.add("Spacer", { height: 10 });
      }

      b.add("Heading", { text: "Смены", level: "h2", color: REPORT_COLORS.accent });
      if (rows.length === 0) {
        b.add("Text", { text: "Нет данных о сменах.", fontSize: 10, color: REPORT_COLORS.muted });
        return;
      }
      addReportTable(b, {
        columns: [
          { header: "Дата", align: "left", width: "12%" },
          { header: "Сотрудник", align: "left", width: "18%" },
          { header: "Смена", align: "center", width: "13%" },
          { header: "Часы", align: "right", width: "9%" },
          { header: "Переработка", align: "right", width: "11%" },
          { header: "Статус", align: "left", width: "15%" },
          { header: "Примечание", align: "left", width: "22%" },
        ],
        rows: rows.map((r) => [
          r.date,
          r.employee,
          r.shift ?? "",
          hoursLabel(r.hours),
          r.overtime ? hoursLabel(r.overtime) : "—",
          r.status ?? "",
          r.notes ?? "",
        ]),
        fontSize: 8.5,
      });
    },
  );
}

export async function renderTimesheetReport(
  request: RenderRequest,
): Promise<{ buffer: Buffer; warnings: string[]; pages?: number }> {
  const data = (request.data ?? {}) as Record<string, unknown>;
  const input: TimesheetReportInput = {
    title: typeof data.title === "string" ? data.title : request.title,
    storeName: typeof data.storeName === "string" ? data.storeName : undefined,
    month: typeof data.month === "string" ? data.month : undefined,
    generatedAtLabel: typeof data.generatedAtLabel === "string" ? data.generatedAtLabel : undefined,
    summary: typeof data.summary === "object" && data.summary !== null ? (data.summary as TimesheetReportInput["summary"]) : undefined,
    employees: Array.isArray(data.employees) ? (data.employees as TimesheetReportEmployee[]) : undefined,
    rows: Array.isArray(data.rows) ? (data.rows as TimesheetReportRow[]) : [],
    footerNote: typeof data.footerNote === "string" ? data.footerNote : undefined,
  };
  const buffer = await renderPdfBuffer(buildTimesheetReportSpec(input));
  return { buffer, warnings: [] };
}
