import { test } from "node:test";
import assert from "node:assert/strict";
import { buildChatListEntries, chatTimeLabel, formatUnreadBadge, roomColor, truncateGraphemes } from "./chat-list.js";

const now = new Date("2026-12-31T12:00:00.000Z");

test("chat-list: пустой источник → пусто", () => {
  assert.deepEqual(buildChatListEntries({ rooms: [] }, now), []);
});

test("chat-list: сортировка закреплённые → непрочитанные → по времени", () => {
  const entries = buildChatListEntries({
    personal: { id: "p1", title: "Гриша", updatedAt: "2026-12-31T11:00:00.000Z" },
    rooms: [
      { id: "old", title: "Старая", lastMessage: { preview: "a", createdAt: "2026-12-20T10:00:00.000Z" } },
      { id: "new", title: "Новая", lastMessage: { preview: "b", createdAt: "2026-12-31T10:00:00.000Z" } },
      { id: "unread", title: "Непрочитанная", unreadCount: 2, lastMessage: { preview: "c", createdAt: "2026-12-01T10:00:00.000Z" } },
      { id: "pinned", title: "Закреп", pinned: true, lastMessage: { preview: "d", createdAt: "2026-11-01T10:00:00.000Z" } },
    ],
  }, now);
  assert.deepEqual(entries.map((e) => e.id), ["pinned", "unread", "grisha", "new", "old"]);
});

test("chat-list: личный чат идёт первым без непрочитанных по времени", () => {
  const entries = buildChatListEntries({ personal: { id: "x", updatedAt: "2026-12-31T11:30:00.000Z" }, rooms: [] }, now);
  assert.equal(entries[0]?.kind, "grisha");
});

test("chat-list: 99+ и пустой бейдж", () => {
  assert.equal(formatUnreadBadge(150), "99+");
  assert.equal(formatUnreadBadge(0), "");
  assert.equal(formatUnreadBadge(7), "7");
});

test("chat-list: обрезка по графемам не рвёт эмодзи", () => {
  const text = "👨‍👩‍👧‍👦".repeat(10);
  const cut = truncateGraphemes(text, 5);
  assert.ok(cut.endsWith("…"));
  assert.equal(Array.from(cut.slice(0, -1)).length > 0, true);
  assert.equal(cut.includes("\uFFFD"), false);
});

test("chat-list: время и цвет комнаты", () => {
  assert.equal(chatTimeLabel(undefined, now), "");
  assert.equal(chatTimeLabel("not-a-date", now), "");
  assert.equal(chatTimeLabel("2026-12-30T10:00:00.000Z", now), "вчера");
  assert.equal(chatTimeLabel("2026-12-01T10:00:00.000Z", now), "01.12");
  assert.equal(chatTimeLabel("2026-12-31T10:15:00.000Z", now).length, 5);
  assert.equal(roomColor("room-1"), roomColor("room-1"));
  assert.ok(["v", "a", "b", "t", "o"].includes(roomColor("abc") ?? ""));
});
