/**
 * Stage 3 rich message renderer. Structured payloads are sent via the native
 * rich API when available; the same payload always renders to Telegram HTML
 * so old clients and failed native calls keep working.
 */
import type { TelegramMemoryItem } from "@griha/shared-types";

export type TelegramRichBlock =
  | { type: "text"; text: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "checklist"; items: Array<{ text: string; done?: boolean }> }
  | { type: "card"; title: string; fields: Array<{ label: string; value: string }> };

export interface TelegramRichMessage {
  title?: string;
  blocks: TelegramRichBlock[];
}

export function escapeRichHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Plain/HTML fallback used by legacy clients and as sendRichMessage fallback. */
export function renderRichToText(rich: TelegramRichMessage): string {
  const lines: string[] = [];
  if (rich.title) lines.push(`<b>${escapeRichHtml(rich.title)}</b>`);
  for (const block of rich.blocks) {
    if (block.type === "text") {
      lines.push(escapeRichHtml(block.text));
    } else if (block.type === "table") {
      const header = block.headers.map(escapeRichHtml);
      if (header.length > 0) lines.push(header.join(" | "));
      for (const row of block.rows) {
        lines.push(row.map(escapeRichHtml).join(" | "));
      }
    } else if (block.type === "checklist") {
      for (const item of block.items) {
        lines.push(`${item.done ? "✅" : "⬜"} ${escapeRichHtml(item.text)}`);
      }
    } else if (block.type === "card") {
      lines.push(`<b>${escapeRichHtml(block.title)}</b>`);
      for (const field of block.fields) {
        lines.push(`${escapeRichHtml(field.label)}: ${escapeRichHtml(field.value)}`);
      }
    }
    if (lines.length > 0) lines.push("");
  }
  return lines.join("\n").trim();
}

/** Wire payload for Bot API 10.x rich messages; keeps the same block model. */
export function toRichPayload(rich: TelegramRichMessage): Record<string, unknown> {
  return {
    version: 1,
    ...(rich.title ? { title: rich.title } : {}),
    blocks: rich.blocks,
  };
}

export function buildExpenseTable(
  title: string,
  rows: Array<{ merchant: string; amount: number; currency?: string; date?: string }>,
): TelegramRichMessage {
  return {
    title,
    blocks: [
      {
        type: "table",
        headers: ["Поставщик", "Сумма", "Дата"],
        rows: rows.map((row) => [
          row.merchant,
          `${row.amount.toFixed(2)} ${row.currency ?? "₽"}`,
          row.date ?? "",
        ]),
      },
    ],
  };
}

export function buildCleaningChecklist(
  title: string,
  items: Array<{ text: string; done?: boolean }>,
): TelegramRichMessage {
  return { title, blocks: [{ type: "checklist", items }] };
}

export function buildDecisionCard(item: TelegramMemoryItem): TelegramRichMessage {
  const fields: Array<{ label: string; value: string }> = [
    { label: "Решение", value: item.text },
  ];
  if (item.owner) fields.push({ label: "Владелец", value: item.owner });
  if (item.dueAt) fields.push({ label: "Срок", value: item.dueAt });
  if (item.sourceMessageIds.length > 0) {
    fields.push({ label: "Источник", value: item.sourceMessageIds.join(", ") });
  }
  return { title: "Решение группы", blocks: [{ type: "card", title: item.kind, fields }] };
}
