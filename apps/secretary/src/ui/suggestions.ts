/** Q1: блок «Что предлагаю сделать сегодня» — нумерованные подсказки-действия. */
import { esc } from "../lib/html.js";

export interface SuggestionsPayload {
  type: "suggestions";
  title: string;
  items: Array<{ label: string; prompt: string }>;
}

export function sanitizeSuggestions(raw: unknown): SuggestionsPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  if (data.type !== "suggestions") return null;
  const title = typeof data.title === "string" && data.title.trim() ? data.title.trim().slice(0, 120) : "Что предлагаю сделать сегодня";
  const items = (Array.isArray(data.items) ? data.items : [])
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const it = item as Record<string, unknown>;
      const label = typeof it.label === "string" ? it.label.trim().slice(0, 160) : "";
      const prompt = typeof it.prompt === "string" ? it.prompt.trim().slice(0, 400) : "";
      return label && prompt ? { label, prompt } : null;
    })
    .filter((item): item is { label: string; prompt: string } => item !== null)
    .slice(0, 6);
  if (items.length === 0) return null;
  return { type: "suggestions", title, items };
}

export function suggestionsMessageHtml(raw: unknown): string {
  const payload = sanitizeSuggestions(raw);
  if (!payload) return "";
  const items = payload.items
    .map((item, idx) => `<li><button type="button" class="sugg-item" data-action="composer-set" data-text="${esc(item.prompt)}"><span class="sugg-num">${idx + 1}</span><span>${esc(item.label)}</span></button></li>`)
    .join("");
  return `<div class="suggestions suggest" role="group" aria-label="${esc(payload.title)}"><div class="sugg-title">${esc(payload.title)}</div><ol>${items}</ol></div>`;
}
