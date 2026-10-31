/**
 * Сборка XLSX через exceljs: единый стиль, реальные формулы Excel и
 * автоматический пересчёт при открытии (calcProperties.fullCalcOnLoad).
 *
 * Данные приходят только из БД/инструментов — LLM не задаёт формулы
 * произвольным текстом. Формулы итогов строит сам builder.
 */
import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export const EXCEL_COLORS = {
  accent: "FF2B6CB0",
  dark: "FF2D3748",
  muted: "FF718096",
  border: "FFE2E8F0",
  stripe: "FFF7FAFC",
  headBg: "FFEDF2F7",
  totalBg: "FFE6F0F9",
  warning: "FFFFF3CD",
  white: "FFFFFFFF",
} as const;

export const EXPORTS_DIR = path.join(homedir(), ".grish-ai", "exports");

export type ExcelCellType = "text" | "number" | "money" | "date" | "percent";

export type ExcelCellValue =
  | string
  | number
  | Date
  | null
  | undefined
  | { formula: string };

export interface ExcelColumn {
  key: string;
  header: string;
  type?: ExcelCellType;
  width?: number;
}

export interface ExcelSheetSpec {
  name: string;
  title?: string;
  subtitle?: string;
  columns: ExcelColumn[];
  rows: Array<Record<string, ExcelCellValue>>;
  /** Строка ИТОГО с формулами SUM по числовым колонкам. */
  totals?: boolean;
  autoFilter?: boolean;
  /** Заливка строки (например, проблемные чеки). Возвращает ARGB. */
  rowFill?: (row: Record<string, ExcelCellValue>, index: number) => string | undefined;
}

export interface ExcelWorkbookSpec {
  title: string;
  subtitle?: string;
  fileName?: string;
  sheets: ExcelSheetSpec[];
}

const HEADER_ROW = 3;
const DATA_FIRST_ROW = HEADER_ROW + 1;

const NUM_FORMATS: Record<ExcelCellType, string> = {
  text: "@",
  number: "#,##0",
  money: "#,##0.00",
  date: "dd.mm.yyyy",
  percent: "0.0%",
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: EXCEL_COLORS.border } },
  left: { style: "thin", color: { argb: EXCEL_COLORS.border } },
  bottom: { style: "thin", color: { argb: EXCEL_COLORS.border } },
  right: { style: "thin", color: { argb: EXCEL_COLORS.border } },
};

/** 1 → A, 27 → AA. */
export function columnLetter(index1: number): string {
  let n = Math.max(1, Math.floor(index1));
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Excel: имя листа ≤ 31 символа, без []:*?/\ и без дублей. */
export function safeSheetName(name: string, used: Set<string>): string {
  const cleaned =
    (name || "Лист")
      .replace(/[[\]:*?/\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 31) || "Лист";
  let candidate = cleaned;
  let i = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${i++})`;
    candidate = `${cleaned.slice(0, 31 - suffix.length)}${suffix}`;
  }
  return candidate;
}

function parseDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function toCellValue(value: ExcelCellValue, type: ExcelCellType): ExcelJS.CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && !(value instanceof Date)) {
    return { formula: value.formula };
  }
  if (value instanceof Date) return value;
  if (type === "date" && typeof value === "string") {
    return parseDate(value) ?? value;
  }
  if ((type === "number" || type === "money" || type === "percent") && typeof value === "string") {
    const n = Number(value.replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(n) ? n : value;
  }
  return value;
}

function isNumericType(type: ExcelCellType): boolean {
  return type === "number" || type === "money" || type === "percent";
}

function columnWidth(col: ExcelColumn, rows: Array<Record<string, ExcelCellValue>>): number {
  if (col.width) return Math.min(Math.max(col.width, 8), 60);
  let max = col.header.length;
  for (const row of rows.slice(0, 300)) {
    const v = row[col.key];
    if (typeof v === "string" || typeof v === "number") {
      max = Math.max(max, String(v).length);
    }
  }
  return Math.min(Math.max(max + 4, 10), 42);
}

function applyTitle(ws: ExcelJS.Worksheet, spec: ExcelSheetSpec, lastCol: number): void {
  const titleRow = ws.getRow(1);
  titleRow.height = 28;
  const titleCell = titleRow.getCell(1);
  titleCell.value = spec.title ?? spec.name;
  titleCell.font = { bold: true, size: 14, color: { argb: EXCEL_COLORS.white } };
  titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: EXCEL_COLORS.accent } };
  titleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.mergeCells(1, 1, 1, lastCol);

  const subtitleRow = ws.getRow(2);
  subtitleRow.height = 20;
  const subtitleCell = subtitleRow.getCell(1);
  subtitleCell.value = spec.subtitle ?? "";
  subtitleCell.font = { italic: true, size: 10, color: { argb: EXCEL_COLORS.dark } };
  subtitleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: EXCEL_COLORS.headBg } };
  subtitleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.mergeCells(2, 1, 2, lastCol);
}

function applyHeader(ws: ExcelJS.Worksheet, columns: ExcelColumn[]): void {
  const row = ws.getRow(HEADER_ROW);
  row.height = 24;
  columns.forEach((col, i) => {
    const cell = row.getCell(i + 1);
    cell.value = col.header;
    cell.font = { bold: true, size: 11, color: { argb: EXCEL_COLORS.white } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: EXCEL_COLORS.accent } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = THIN_BORDER;
  });
}

function applyDataRow(
  ws: ExcelJS.Worksheet,
  rowIndex: number,
  rowData: Record<string, ExcelCellValue>,
  columns: ExcelColumn[],
  zebra: boolean,
  fill?: string,
): void {
  const row = ws.getRow(rowIndex);
  columns.forEach((col, i) => {
    const type = col.type ?? "text";
    const cell = row.getCell(i + 1);
    cell.value = toCellValue(rowData[col.key], type);
    cell.numFmt = NUM_FORMATS[type];
    cell.border = THIN_BORDER;
    cell.alignment = {
      vertical: "middle",
      horizontal: isNumericType(type) || type === "date" ? "right" : "left",
      wrapText: type === "text",
    };
    if (fill) {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
    } else if (zebra) {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: EXCEL_COLORS.stripe } };
    }
  });
}

function applyTotals(
  ws: ExcelJS.Worksheet,
  rowIndex: number,
  columns: ExcelColumn[],
  dataFirstRow: number,
  dataLastRow: number,
): void {
  const row = ws.getRow(rowIndex);
  row.height = 22;
  columns.forEach((col, i) => {
    const type = col.type ?? "text";
    const cell = row.getCell(i + 1);
    if (i === 0) {
      cell.value = "ИТОГО";
    } else if (isNumericType(type)) {
      const letter = columnLetter(i + 1);
      cell.value = { formula: `SUM(${letter}${dataFirstRow}:${letter}${dataLastRow})` };
      cell.numFmt = NUM_FORMATS[type];
    }
    cell.font = { bold: true, color: { argb: EXCEL_COLORS.dark } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: EXCEL_COLORS.totalBg } };
    cell.border = {
      ...THIN_BORDER,
      top: { style: "medium", color: { argb: EXCEL_COLORS.accent } },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: i === 0 ? "left" : isNumericType(type) ? "right" : "left",
    };
  });
}

function addSheet(wb: ExcelJS.Workbook, spec: ExcelSheetSpec, used: Set<string>): void {
  if (!spec.columns.length) {
    throw new Error(`Excel: лист «${spec.name}» без колонок.`);
  }
  const name = safeSheetName(spec.name, used);
  used.add(name.toLowerCase());

  const ws = wb.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: HEADER_ROW }],
    pageSetup: {
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
    },
    headerFooter: { oddFooter: "&L GRIHA AI&R Стр. &[Page] из &[Pages]" },
    properties: { defaultRowHeight: 18 },
  });

  const lastCol = spec.columns.length;
  spec.columns.forEach((col, i) => {
    ws.getColumn(i + 1).width = columnWidth(col, spec.rows);
  });

  applyTitle(ws, spec, lastCol);
  applyHeader(ws, spec.columns);

  spec.rows.forEach((rowData, index) => {
    const rowIndex = DATA_FIRST_ROW + index;
    const fill = spec.rowFill?.(rowData, index);
    applyDataRow(ws, rowIndex, rowData, spec.columns, index % 2 === 1, fill);
  });

  const dataLastRow = DATA_FIRST_ROW + spec.rows.length - 1;
  if (spec.totals && spec.rows.length > 0) {
    applyTotals(ws, dataLastRow + 1, spec.columns, DATA_FIRST_ROW, dataLastRow);
  }
  if (spec.autoFilter !== false && spec.rows.length > 0) {
    ws.autoFilter = {
      from: { row: HEADER_ROW, column: 1 },
      to: { row: HEADER_ROW + spec.rows.length, column: lastCol },
    };
  }
}

export async function buildExcelBuffer(spec: ExcelWorkbookSpec): Promise<Buffer> {
  if (!spec.sheets.length) throw new Error("Excel: нет листов для выгрузки.");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Griha AI";
  wb.lastModifiedBy = "Griha AI";
  wb.created = new Date();
  wb.modified = new Date();
  // Формулы должны пересчитаться при открытии (кэша значений в файле нет).
  wb.calcProperties.fullCalcOnLoad = true;

  const used = new Set<string>();
  for (const sheet of spec.sheets) addSheet(wb, sheet, used);

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

function sanitizeFileName(name: string): string {
  const base = (name || "report")
    .replace(/\.xlsx$/i, "")
    .replace(/[^\p{L}\p{N}_ .-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${base.slice(0, 80) || "report"}.xlsx`;
}

export interface WrittenExcel {
  filePath: string;
  sheetCount: number;
  rowCount: number;
}

export async function writeExcelFile(
  spec: ExcelWorkbookSpec,
  dir: string = EXPORTS_DIR,
): Promise<WrittenExcel> {
  const buffer = await buildExcelBuffer(spec);
  await fs.mkdir(dir, { recursive: true });
  const fileName = `${randomUUID().slice(0, 8)}-${sanitizeFileName(spec.fileName ?? spec.title)}`;
  const filePath = path.join(dir, fileName);
  await fs.writeFile(filePath, buffer);
  return {
    filePath,
    sheetCount: spec.sheets.length,
    rowCount: spec.sheets.reduce((sum, s) => sum + s.rows.length, 0),
  };
}
