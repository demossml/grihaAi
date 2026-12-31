import { test } from "node:test";
import assert from "node:assert/strict";
import { chatRowsHtml, chatsColumnHtml, filterChatEntries } from "./chats-column.js";
import type { ChatListEntry } from "./calendar-view.js";

const entries: ChatListEntry[] = [
  { id: "grisha", kind: "grisha", title: "Гриша", preview: "Сводка за вчера готова", time: "09:12", unread: 0 },
  { id: "r1", kind: "room", title: "Атлас · запуск", preview: "Анна: бюджет согласовали", time: "09:10", unread: 2 },
  { id: "r2", kind: "room", title: "Ёлка", preview: "Праздник", time: "вчера", unread: 0 },
];

test("filterChatEntries: пустой запрос возвращает всё, поиск по названию/превью без учёта регистра и ё", () => {
  assert.equal(filterChatEntries(entries, "").length, 3);
  assert.equal(filterChatEntries(entries, "  ").length, 3);
  assert.deepEqual(filterChatEntries(entries, "бюджет").map((e) => e.id), ["r1"]);
  assert.deepEqual(filterChatEntries(entries, "елка").map((e) => e.id), ["r2"]);
  assert.deepEqual(filterChatEntries(entries, "СВОДКА").map((e) => e.id), ["grisha"]);
  assert.equal(filterChatEntries(entries, "нет такого").length, 0);
});

test("chatRowsHtml: пустой результат даёт «Ничего не найдено»", () => {
  assert.match(chatRowsHtml(entries, undefined, "zzz"), /Ничего не найдено/);
  assert.match(chatRowsHtml(entries, "r1", ""), /data-chat-id="r1" data-action="chat-open"/);
  assert.match(chatRowsHtml(entries, "r1", ""), /chat-item on/);
});

test("chatsColumnHtml: поиск, подвал и экранирование запроса", () => {
  const html = chatsColumnHtml(entries, { query: '"><script>' });
  assert.match(html, /class="chats-search"[^>]*data-input="chat-query"/);
  assert.match(html, /placeholder="Поиск по чатам"/);
  assert.match(html, /data-action="open-create-room"/);
  assert.match(html, /id="chats-list-2027"/);
  assert.doesNotMatch(html, /<script>/);
  const rooms = chatsColumnHtml(entries, { variant: "full" });
  assert.match(rooms, /placeholder="Поиск по комнатам"/);
  assert.doesNotMatch(rooms, /chats-foot/);
});
