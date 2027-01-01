/**
 * Q1: markdown-lite для текста сообщений — жирный, списки, таблицы.
 * Всё экранируется; наружу уходят только наши теги.
 */
import { esc } from "../lib/html.js";

const BOLD_RE = /\*\*([^*]+)\*\*/g;

function inline(text: string): string {
  return esc(text).replace(BOLD_RE, "<strong>$1</strong>");
}

function isTableRow(line: string): boolean {
  return line.trim().startsWith("|") && line.trim().endsWith("|");
}

function isSeparator(line: string): boolean {
  return /^\|[\s:|-]+\|$/.test(line.trim()) && line.includes("-");
}

function splitRow(line: string): string[] {
  return line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
}

export function markdownLiteHtml(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  let listType: "ul" | "ol" | null = null;
  const closeList = (): void => {
    if (listType) {
      out.push(listType === "ul" ? "</ul>" : "</ol>");
      listType = null;
    }
  };
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    // Таблица: заголовок + разделитель + строки
    if (isTableRow(line) && i + 1 < lines.length && isSeparator(lines[i + 1] ?? "")) {
      closeList();
      const head = splitRow(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && isTableRow(lines[j] ?? "")) {
        rows.push(splitRow(lines[j] ?? ""));
        j += 1;
      }
      const thead = `<thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows.map((row) => `<tr>${head.map((_, c) => `<td>${inline(row[c] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>`;
      out.push(`<table class="md-table">${thead}${tbody}</table>`);
      i = j;
      continue;
    }
    const ul = /^[-•]\s+(.*)$/.exec(trimmed);
    const ol = /^(\d+)[.)]\s+(.*)$/.exec(trimmed);
    if (ul) {
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push(`<li>${inline(ul[1] ?? "")}</li>`);
      i += 1;
      continue;
    }
    if (ol) {
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push(`<li>${inline(ol[2] ?? "")}</li>`);
      i += 1;
      continue;
    }
    closeList();
    if (!trimmed) {
      i += 1;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = (heading[1] ?? "###").length;
      out.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
    } else if (trimmed.startsWith("> ")) {
      out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
    } else {
      out.push(`<p>${inline(line)}</p>`);
    }
    i += 1;
  }
  closeList();
  return out.join("");
}
