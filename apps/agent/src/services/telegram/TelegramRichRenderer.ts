/**
 * Rich message renderer (Bot API 10.x). Produces both a valid
 * InputRichMessage payload (`html`, never the old `{version, blocks}` shape)
 * and a plain/HTML fallback for legacy clients or failed native calls.
 */
import type { TelegramMemoryItem } from "@griha/shared-types";

export type TelegramRichButtonStyle = "primary" | "success" | "danger" | "link";

export type TelegramRichButton =
  | { type: "url"; text: string; url: string; style?: TelegramRichButtonStyle }
  | { type: "callback_data"; text: string; data: string; style?: TelegramRichButtonStyle }
  | { type: "web_app"; text: string; url: string; style?: TelegramRichButtonStyle }
  | { type: "copy_text"; text: string; copyText: string; style?: TelegramRichButtonStyle }
  | { type: "switch_inline_query"; text: string; query?: string; style?: TelegramRichButtonStyle }
  | { type: "switch_inline_query_current_chat"; text: string; query?: string; style?: TelegramRichButtonStyle }
  | { type: "disabled"; text: string; style?: TelegramRichButtonStyle };

export type TelegramRichBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; headers?: string[]; rows: string[][]; compact?: boolean }
  | { type: "checklist"; items: Array<{ text: string; done?: boolean }> }
  | { type: "list"; ordered?: boolean; items: string[] }
  | { type: "details"; summary: string; blocks: TelegramRichBlock[]; open?: boolean }
  | { type: "quote"; text: string; cite?: string; expandable?: boolean }
  | { type: "divider" }
  | { type: "buttons"; rows: TelegramRichButton[][] }
  | { type: "media"; kind: "photo" | "video" | "audio" | "document"; url: string; caption?: string }
  | { type: "footer"; text: string }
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

function renderButton(button: TelegramRichButton): string {
  const attrs: string[] = [];
  const style = button.style ? ` style="${button.style}"` : "";
  if (button.type === "url") {
    attrs.push(`type="url" url="${escapeRichHtml(button.url)}"`);
  } else if (button.type === "callback_data") {
    attrs.push(`type="callback_data" data="${escapeRichHtml(button.data)}"`);
  } else if (button.type === "web_app") {
    attrs.push(`type="web_app" url="${escapeRichHtml(button.url)}"`);
  } else if (button.type === "copy_text") {
    attrs.push(`type="copy_text" text="${escapeRichHtml(button.copyText)}"`);
  } else if (button.type === "switch_inline_query") {
    attrs.push(`type="switch_inline_query"${button.query ? ` query="${escapeRichHtml(button.query)}"` : ""}`);
  } else if (button.type === "switch_inline_query_current_chat") {
    attrs.push(
      `type="switch_inline_query_current_chat"${button.query ? ` query="${escapeRichHtml(button.query)}"` : ""}`,
    );
  } else {
    attrs.push('type="disabled"');
  }
  return `<tg-button ${attrs.join(" ")}${style}>${escapeRichHtml(button.text)}</tg-button>`;
}

function renderBlocks(blocks: TelegramRichBlock[], depth = 0): string {
  const out: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        out.push(`<h${block.level}>${escapeRichHtml(block.text)}</h${block.level}>`);
        break;
      case "paragraph":
        out.push(`<p>${escapeRichHtml(block.text)}</p>`);
        break;
      case "table": {
        const rows: string[] = [];
        if (block.headers && block.headers.length > 0) {
          rows.push(`<tr>${block.headers.map((h) => `<th>${escapeRichHtml(h)}</th>`).join("")}</tr>`);
        }
        for (const row of block.rows) {
          rows.push(`<tr>${row.map((cell) => `<td>${escapeRichHtml(cell)}</td>`).join("")}</tr>`);
        }
        out.push(`<table>${rows.join("")}</table>`);
        break;
      }
      case "checklist":
        out.push(
          `<ul>${block.items
            .map(
              (item) =>
                `<li><input type="checkbox"${item.done ? " checked" : ""}>${escapeRichHtml(item.text)}</li>`,
            )
            .join("")}</ul>`,
        );
        break;
      case "list": {
        const tag = block.ordered ? "ol" : "ul";
        out.push(`<${tag}>${block.items.map((item) => `<li>${escapeRichHtml(item)}</li>`).join("")}</${tag}>`);
        break;
      }
      case "details":
        if (depth < 16) {
          out.push(
            `<details${block.open ? " open" : ""}><summary>${escapeRichHtml(block.summary)}</summary>${renderBlocks(block.blocks, depth + 1)}</details>`,
          );
        }
        break;
      case "quote":
        out.push(
          `<blockquote${block.expandable ? " expandable" : ""}>${escapeRichHtml(block.text)}${
            block.cite ? `<cite>${escapeRichHtml(block.cite)}</cite>` : ""
          }</blockquote>`,
        );
        break;
      case "divider":
        out.push("<hr/>");
        break;
      case "buttons":
        for (const row of block.rows) {
          out.push(`<tg-button-row>${row.map(renderButton).join("")}</tg-button-row>`);
        }
        break;
      case "media": {
        const src = escapeRichHtml(block.url);
        const caption = block.caption ? `<figcaption>${escapeRichHtml(block.caption)}</figcaption>` : "";
        const tag = block.kind === "photo" ? "img" : block.kind === "document" ? "tg-document" : block.kind;
        const element =
          block.kind === "photo"
            ? `<img src="${src}"/>`
            : `<${tag} src="${src}"></${tag}>`;
        out.push(`<figure>${element}${caption}</figure>`);
        break;
      }
      case "footer":
        out.push(`<footer>${escapeRichHtml(block.text)}</footer>`);
        break;
      case "card": {
        const fields = block.fields
          .map((f) => `<p><b>${escapeRichHtml(f.label)}:</b> ${escapeRichHtml(f.value)}</p>`)
          .join("");
        out.push(`<h3>${escapeRichHtml(block.title)}</h3>${fields}`);
        break;
      }
    }
  }
  return out.join("");
}

export function renderRichHtml(rich: TelegramRichMessage): string {
  const title = rich.title ? `<h2>${escapeRichHtml(rich.title)}</h2>` : "";
  const html = `${title}${renderBlocks(rich.blocks)}`;
  return html.length > 0 ? html : "<p></p>";
}

/** Plain/HTML fallback used by legacy clients and as sendRichMessage fallback. */
export function renderRichToText(rich: TelegramRichMessage): string {
  const lines: string[] = [];
  if (rich.title) lines.push(`<b>${escapeRichHtml(rich.title)}</b>`);
  for (const block of rich.blocks) {
    if (block.type === "heading") {
      lines.push(`<b>${escapeRichHtml(block.text)}</b>`);
    } else if (block.type === "paragraph" || block.type === "footer") {
      lines.push(escapeRichHtml(block.text));
    } else if (block.type === "table") {
      const header = (block.headers ?? []).map(escapeRichHtml);
      if (header.length > 0) lines.push(header.join(" | "));
      for (const row of block.rows) {
        lines.push(row.map(escapeRichHtml).join(" | "));
      }
    } else if (block.type === "checklist") {
      for (const item of block.items) {
        lines.push(`${item.done ? "✅" : "⬜"} ${escapeRichHtml(item.text)}`);
      }
    } else if (block.type === "list") {
      block.items.forEach((item, i) => {
        lines.push(`${block.ordered ? `${i + 1}.` : "•"} ${escapeRichHtml(item)}`);
      });
    } else if (block.type === "details") {
      lines.push(`<b>${escapeRichHtml(block.summary)}</b>`);
      lines.push(renderRichToText({ blocks: block.blocks }));
    } else if (block.type === "quote") {
      lines.push(`<blockquote>${escapeRichHtml(block.text)}</blockquote>`);
    } else if (block.type === "divider") {
      lines.push("───");
    } else if (block.type === "buttons") {
      for (const row of block.rows) {
        lines.push(row.map((b) => `[${escapeRichHtml(b.text)}]`).join(" "));
      }
    } else if (block.type === "media") {
      lines.push(`[${block.kind}] ${escapeRichHtml(block.caption ?? block.url)}`);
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

/**
 * Wire payload for Bot API 10.x rich messages (InputRichMessage).
 * Exactly one of html/markdown/blocks is allowed; we always emit html.
 */
export function toRichPayload(rich: TelegramRichMessage): Record<string, unknown> {
  return { html: renderRichHtml(rich) };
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

export function buildButtonsRow(
  rows: TelegramRichButton[][],
  text?: string,
): TelegramRichMessage {
  return {
    ...(text ? { title: text } : {}),
    blocks: [{ type: "buttons", rows }],
  };
}
