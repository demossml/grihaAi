/**
 * W-P1: колонка «Чаты» 1-к-1 с концептом v9: поиск, список, подвал «Новая комната».
 * Чистые функции — проверяются unit-тестами.
 */
import { esc } from "../lib/html.js";
import { chatItemHtml, type ChatListEntry } from "./calendar-view.js";

/** Регистронезависимый фильтр по названию и превью (ё = е). */
export function filterChatEntries(entries: readonly ChatListEntry[], query: string): ChatListEntry[] {
  const q = query.trim().toLowerCase().replace(/ё/g, "е");
  if (!q) return [...entries];
  return entries.filter((entry) => `${entry.title} ${entry.preview}`.toLowerCase().replace(/ё/g, "е").includes(q));
}

export function chatRowsHtml(entries: readonly ChatListEntry[], activeId: string | undefined, query: string): string {
  const filtered = filterChatEntries(entries, query);
  if (filtered.length === 0) return `<div class="chats-empty">Ничего не найдено</div>`;
  return filtered.map((entry) => chatItemHtml(entry, activeId)).join("");
}

export interface ChatsColumnOptions {
  activeId?: string;
  query?: string;
  variant?: "compact" | "full";
}

/** Колонка целиком: заголовок + поиск, список (с id для перерисовки), подвал. */
export function chatsColumnHtml(entries: readonly ChatListEntry[], options: ChatsColumnOptions = {}): string {
  const variant = options.variant ?? "compact";
  const title = variant === "full" ? "Комнаты" : "Чаты";
  const query = options.query ?? "";
  const placeholder = variant === "full" ? "Поиск по комнатам" : "Поиск по чатам";
  const foot = variant === "full"
    ? ""
    : `<div class="chats-foot"><button class="btn sec chats-new" type="button" data-action="open-create-room">+ Новая комната</button></div>`;
  return `<aside class="ph-chats" aria-label="${title}"><div class="chats" data-variant="${variant}">
    <div class="chats-head"><b>${title}</b></div>
    <div class="chats-search-wrap"><input class="chats-search" type="search" data-input="chat-query" value="${esc(query)}" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off"></div>
    <div class="chats-list" id="chats-list-2027">${chatRowsHtml(entries, options.activeId, query)}</div>
    ${foot}
  </div></aside>`;
}
