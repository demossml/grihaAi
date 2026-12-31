/**
 * Лёгкая подсветка кода (план Platform 2027, волна 2).
 * Осознанно без shiki: модульный ESM-пайплайн без бандлера не тянет bare-импорты,
 * поэтому это компактный токенизатор; shiki — кандидат на отдельный lazy-чанк (Hold до сборки).
 * Источник данных экранируется: наружу уходят только span'ы с нашими классами.
 */
import { esc } from "../lib/html.js";
import { isFlagEnabled } from "../lib/flags.js";
import { markdownLiteHtml } from "./markdown-lite.js";

export type HighlightLang = "ts" | "js" | "json" | "bash" | "python" | "sql" | "html" | "css" | "text";

export interface CodeHighlightResult {
  readonly html: string;
  readonly lang: HighlightLang;
}

const KEYWORDS: Record<"ts" | "python" | "bash" | "sql", readonly string[]> = {
  ts: ["const", "let", "var", "function", "return", "if", "else", "for", "while", "await", "async", "import", "from", "export", "class", "new", "try", "catch", "type", "interface", "extends", "throw", "null", "undefined", "true", "false"],
  python: ["def", "return", "if", "elif", "else", "for", "while", "import", "from", "class", "try", "except", "with", "as", "None", "True", "False", "await", "async", "yield", "raise", "pass", "lambda"],
  bash: ["if", "then", "else", "fi", "for", "do", "done", "while", "function", "echo", "export", "cd", "npm", "git"],
  sql: ["SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "ON", "ORDER", "BY", "GROUP", "LIMIT", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "AND", "OR", "AS"],
};

function normalizeLang(lang: string): HighlightLang {
  const value = lang.trim().toLowerCase();
  if (value === "typescript" || value === "tsx") return "ts";
  if (value === "javascript" || value === "jsx" || value === "mjs") return "js";
  if (value === "shell" || value === "sh" || value === "zsh") return "bash";
  if (value === "py") return "python";
  if (value === "html" || value === "xml") return "html";
  if (value === "css") return "css";
  if (value === "sql") return "sql";
  if (value === "json") return "json";
  return (value in KEYWORDS ? value : "text") as HighlightLang;
}

/** Подсвечивает код регулярными правилами. Регистронезависимо только для sql. */
export function highlightCode(code: string, lang: string): CodeHighlightResult {
  const normalized = normalizeLang(lang);
  if (normalized === "text" || normalized === "json" || normalized === "html" || normalized === "css") {
    return { html: esc(code), lang: normalized };
  }
  const words = normalized === "sql" ? KEYWORDS.sql : normalized === "js" ? KEYWORDS.ts : KEYWORDS[normalized];
  const keywordSet = new Set(normalized === "sql" ? words.map((word) => word.toLowerCase()) : words);
  const source = code;
  // Разбиваем на токены: строки, комментарии, числа, идентификаторы, всё остальное.
  const tokenRe = /(\/\/[^\n]*|#[^\n]*|--[^\n]*|"[^"\n]*"|'[^'\n]*'|`[^`]*`|\b\d+(?:\.\d+)?\b|[A-Za-z_$][\w$]*|\s+|.)/g;
  let html = "";
  for (const token of source.match(tokenRe) ?? []) {
    if (/^(\/\/|#|--)/.test(token)) html += `<span class="hl-comment">${esc(token)}</span>`;
    else if (/^["'`]/.test(token)) html += `<span class="hl-string">${esc(token)}</span>`;
    else if (/^\d/.test(token)) html += `<span class="hl-number">${esc(token)}</span>`;
    else if (/^[A-Za-z_$]/.test(token) && keywordSet.has(normalized === "sql" ? token.toLowerCase() : token)) {
      html += `<span class="hl-keyword">${esc(token)}</span>`;
    } else html += esc(token);
  }
  return { html, lang: normalized };
}

/** W-P3: оборачивает результат в `<pre><code>` с классом языка и кнопкой «Копировать». */
export function highlightedCodeBlock(code: string, lang: string): string {
  const result = highlightCode(code, lang);
  const langChip = isFlagEnabled("design2027") ? `<span class="lang-chip lang">${esc(result.lang)}</span>` : "";
  return `<div class="code-wrap code"><div class="code-head chead">${langChip}<button class="code-copy copy" type="button" data-action="code-copy" aria-label="Копировать код">Копировать</button></div><pre class="code-block"><code class="lang-${result.lang}">${result.html}</code></pre></div>`;
}

/**
 * Рендер текста сообщения с поддержкой ```-блоков кода.
 * При выключенном флаге shikiCode (по умолчанию) возвращает обычный экранированный текст.
 */
export function messageTextHtml(text: string): string {
  const designed = isFlagEnabled("design2027");
  const fences = isFlagEnabled("shikiCode") || designed;
  if (!fences) return esc(text);
  const prose = (chunk: string): string => (designed ? markdownLiteHtml(chunk) : esc(chunk));
  if (!text.includes("```")) return prose(text);
  const parts: string[] = [];
  const fence = /```([\w+-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  for (const match of text.matchAll(fence)) {
    const index = match.index ?? 0;
    if (index > lastIndex) parts.push(prose(text.slice(lastIndex, index)));
    const lang = match[1] ?? "";
    const code = (match[2] ?? "").replace(/\n$/, "");
    parts.push(highlightedCodeBlock(code, lang));
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) parts.push(prose(text.slice(lastIndex)));
  return parts.length > 0 ? parts.join("") : prose(text);
}
