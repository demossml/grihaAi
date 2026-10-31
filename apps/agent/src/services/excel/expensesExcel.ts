/**
 * Выгрузка расходов из БД в XLSX: детерминированные данные + реальные формулы
 * Excel (SUM/COUNTIF/SUMIF), чтобы итоги пересчитывались при открытии.
 */
import type { DocumentsRepository } from "../documents/DocumentsRepository.js";
import {
  EXCEL_COLORS,
  columnLetter,
  type ExcelCellValue,
  type ExcelColumn,
  type ExcelSheetSpec,
  type ExcelWorkbookSpec,
} from "./excelWorkbook.js";

export const PAYMENT_PURPOSE_LABELS: Record<string, string> = {
  materials: "Материалы",
  equipment: "Оборудование",
  services: "Услуги",
  rent: "Аренда",
  utilities: "Коммунальные",
  taxes: "Налоги",
  collection: "Инкассация",
  salary: "Зарплата",
  household: "Хозяйственные",
  transport: "Транспорт",
  repair: "Ремонт",
  advertising: "Реклама",
  refund: "Возврат",
  accountable: "Подотчёт",
  other: "Прочее",
};

export function purposeLabel(value: string | undefined): string {
  if (!value) return PAYMENT_PURPOSE_LABELS.other;
  return PAYMENT_PURPOSE_LABELS[value] ?? value;
}

export interface ExpensesExcelArgs {
  chatId: string;
  threadId?: string;
  fromDate?: string;
  toDate?: string;
}

export type ExpensesExcelResult =
  | { ok: true; spec: ExcelWorkbookSpec; rowCount: number }
  | { ok: false; message: string };

const DETAIL_SHEET = "Расходы";

const DETAIL_COLUMNS: ExcelColumn[] = [
  { key: "date", header: "Дата", type: "date", width: 12 },
  { key: "supplier", header: "Поставщик", type: "text", width: 30 },
  { key: "purpose", header: "Назначение", type: "text", width: 22 },
  { key: "amount", header: "Сумма", type: "money", width: 14 },
  { key: "currency", header: "Валюта", type: "text", width: 9 },
  { key: "review", header: "Проверка", type: "text", width: 14 },
  { key: "source", header: "Источник", type: "text", width: 12 },
];

const DATA_FIRST_ROW = 4;
const MAX_ROWS = 5000;

function letterOf(key: string): string {
  const index = DETAIL_COLUMNS.findIndex((c) => c.key === key);
  if (index < 0) throw new Error(`Excel: неизвестная колонка ${key}`);
  return columnLetter(index + 1);
}

function range(key: string, lastRow: number): string {
  const letter = letterOf(key);
  return `'${DETAIL_SHEET}'!$${letter}$${DATA_FIRST_ROW}:$${letter}$${lastRow}`;
}

function summarySheet(
  name: string,
  criterionHeader: string,
  values: string[],
  lastDetailRow: number,
  criterionKey: "purpose" | "supplier",
): ExcelSheetSpec {
  const columns: ExcelColumn[] = [
    { key: "label", header: criterionHeader, type: "text", width: 30 },
    { key: "count", header: "Чеков", type: "number", width: 10 },
    { key: "amount", header: "Сумма", type: "money", width: 14 },
  ];
  const criterionRange = range(criterionKey, lastDetailRow);
  const amountRange = range("amount", lastDetailRow);
  const rows: Array<Record<string, ExcelCellValue>> = values.map((value, i) => ({
    label: value,
    count: { formula: `COUNTIF(${criterionRange},A${DATA_FIRST_ROW + i})` },
    amount: { formula: `SUMIF(${criterionRange},A${DATA_FIRST_ROW + i},${amountRange})` },
  }));
  return {
    name,
    title: name,
    subtitle: "Формулы пересчитываются из листа «Расходы»",
    columns,
    rows,
    totals: true,
  };
}

function periodLabel(fromDate?: string, toDate?: string): string {
  if (!fromDate && !toDate) return "весь период";
  return `${fromDate ?? "начало"} — ${toDate ?? "сегодня"}`;
}

export function buildExpensesExcelSpec(
  repo: DocumentsRepository,
  args: ExpensesExcelArgs,
  opts?: { chatTitle?: string },
): ExpensesExcelResult {
  const docs = repo.listExpenseRowsForReport({
    chatId: args.chatId,
    threadId: args.threadId,
    fromDate: args.fromDate,
    toDate: args.toDate,
    limit: MAX_ROWS,
  });

  if (docs.length === 0) {
    return { ok: false, message: "Нет записей о расходах за выбранный период." };
  }

  const sorted = [...docs].sort((a, b) => {
    const byDate = a.docDate.localeCompare(b.docDate);
    return byDate !== 0 ? byDate : a.createdAt.localeCompare(b.createdAt);
  });

  const rows = sorted.map((d) => ({
    date: d.docDate,
    supplier: d.supplier?.trim() || "—",
    purpose: purposeLabel(d.paymentPurpose),
    amount: typeof d.total === "number" ? d.total : null,
    currency: d.currency,
    review: d.needsReview ? "нужна" : "",
    source: d.source === "secretary" ? "вручную" : "чек",
  }));

  const currencies = [...new Set(sorted.map((d) => d.currency).filter(Boolean))];
  const period = periodLabel(args.fromDate, args.toDate);
  const parts = [`Период: ${period}`, `Записей: ${sorted.length}`];
  if (opts?.chatTitle) parts.push(opts.chatTitle);
  if (currencies.length > 1) parts.push(`валюты: ${currencies.join(", ")}`);
  if (docs.length === MAX_ROWS) parts.push(`показаны первые ${MAX_ROWS}`);

  const detailSheet: ExcelSheetSpec = {
    name: DETAIL_SHEET,
    title: "Расходы",
    subtitle: parts.join(" · "),
    columns: DETAIL_COLUMNS,
    rows,
    totals: true,
    rowFill: (row) => (row.review === "нужна" ? EXCEL_COLORS.warning : undefined),
  };

  const lastDetailRow = DATA_FIRST_ROW + rows.length - 1;
  const byPurpose = [...new Set(rows.map((r) => r.purpose))].sort((a, b) => a.localeCompare(b, "ru"));
  const bySupplier = [...new Set(rows.map((r) => r.supplier))].sort((a, b) => a.localeCompare(b, "ru"));

  return {
    ok: true,
    rowCount: rows.length,
    spec: {
      title: "Расходы",
      fileName: "Расходы.xlsx",
      sheets: [
        detailSheet,
        summarySheet("По назначению", "Назначение", byPurpose, lastDetailRow, "purpose"),
        summarySheet("По поставщикам", "Поставщик", bySupplier, lastDetailRow, "supplier"),
      ],
    },
  };
}
