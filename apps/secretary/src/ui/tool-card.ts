/**
 * Q1: карточка инструмента/таблицы «Задачи · за вчера» (`.tool` в концепте).
 * Строгий whitelist; значения ячеек только экранированный текст + пилюли.
 */
import { esc } from "../lib/html.js";

export const TOOL_PILLS = ["ok", "warn", "err", "acc", "neu"] as const;
export type ToolPill = (typeof TOOL_PILLS)[number];

export interface ToolTableCell {
  text: string;
  pill?: ToolPill;
}

export interface ToolTablePayload {
  type: "tool_table";
  title: string;
  columns: Array<{ key: string; label: string }>;
  rows: ToolTableCell[][];
}

const KEY_RE = /^[a-z][a-z0-9_]{0,30}$/;
const MAX_COLS = 6;
const MAX_ROWS = 50;

function asString(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

export function sanitizeToolTable(raw: unknown): ToolTablePayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  if (data.type !== "tool_table") return null;
  const title = asString(data.title, 120);
  if (!title) return null;
  const rawColumns = Array.isArray(data.columns) ? data.columns : [];
  const columns: ToolTablePayload["columns"] = [];
  for (const item of rawColumns.slice(0, MAX_COLS)) {
    if (!item || typeof item !== "object") continue;
    const col = item as Record<string, unknown>;
    const key = asString(col.key, 31);
    const label = asString(col.label, 60);
    if (!key || !KEY_RE.test(key) || !label) continue;
    columns.push({ key, label });
  }
  if (columns.length === 0) return null;
  const rawRows = Array.isArray(data.rows) ? data.rows : [];
  const rows: ToolTableCell[][] = [];
  for (const rawRow of rawRows.slice(0, MAX_ROWS)) {
    const cellsRaw = Array.isArray(rawRow) ? rawRow : [];
    const row: ToolTableCell[] = [];
    for (let c = 0; c < columns.length; c += 1) {
      const cellRaw = cellsRaw[c];
      if (cellRaw && typeof cellRaw === "object" && !Array.isArray(cellRaw)) {
        const cell = cellRaw as Record<string, unknown>;
        const text = asString(cell.text, 200) ?? "—";
        const pill = typeof cell.pill === "string" && (TOOL_PILLS as readonly string[]).includes(cell.pill) ? (cell.pill as ToolPill) : undefined;
        row.push(pill ? { text, pill } : { text });
      } else {
        row.push({ text: asString(cellRaw, 200) ?? "—" });
      }
    }
    rows.push(row);
  }
  return { type: "tool_table", title, columns, rows };
}

export function toolCardMessageHtml(raw: unknown): string {
  const payload = sanitizeToolTable(raw);
  if (!payload) return "";
  const head = `<div class="thead"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>${esc(payload.title)}</div>`;
  const thead = `<thead><tr>${payload.columns.map((col) => `<th scope="col">${esc(col.label)}</th>`).join("")}</tr></thead>`;
  const tbody = `<tbody>${payload.rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell.pill ? `<span class="pill ${cell.pill}">${esc(cell.text)}</span>` : esc(cell.text)}</td>`).join("")}</tr>`)
    .join("")}</tbody>`;
  return `<div class="tool" role="group" aria-label="${esc(payload.title)}">${head}<div class="tool-table-wrap"><table>${thead}${tbody}</table></div></div>`;
}
