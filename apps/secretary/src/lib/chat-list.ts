/**
 * W9.2: модель колонки «Чаты» для оболочки 2027.
 * Чистая функция: комнаты + личный чат → отсортированный список для chatListHtml.
 */
import type { ChatListEntry } from "../ui/calendar-view.js";

export interface ChatListSourceRoom {
  id: string;
  title?: string;
  unreadCount?: number;
  lastMessage?: { preview?: string; createdAt?: string } | null;
  updatedAt?: string;
  pinned?: boolean;
}

export interface ChatListSource {
  personal?: { id: string; title?: string; unread?: number; updatedAt?: string; preview?: string; pinned?: boolean } | null;
  rooms: ChatListSourceRoom[];
  activeId?: string;
}

const COLORS: Array<ChatListEntry["color"]> = ["v", "a", "b", "t", "o"];

/** Стабильный цвет комнаты по id (djb2). */
export function roomColor(id: string): ChatListEntry["color"] {
  let hash = 5381;
  for (let i = 0; i < id.length; i += 1) hash = ((hash << 5) + hash + id.charCodeAt(i)) >>> 0;
  return COLORS[hash % COLORS.length];
}

/** Обрезка по графемам (фолбэк — по кодовым точкам). */
export function truncateGraphemes(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, opts?: { granularity: "grapheme" }) => { segment(input: string): Iterable<{ segment: string }> } }).Segmenter;
  if (Segmenter) {
    let out = "";
    let count = 0;
    for (const part of new Segmenter("ru", { granularity: "grapheme" }).segment(clean)) {
      if (count >= limit - 1) break;
      out += part.segment;
      count += 1;
    }
    return out.trimEnd() + "…";
  }
  return Array.from(clean).slice(0, limit - 1).join("").trimEnd() + "…";
}

/** Время для строки списка: HH:MM сегодня, «вчера», иначе ДД.ММ. */
export function chatTimeLabel(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  if (sameDay) return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate()) return "вчера";
  return `${String(date.getDate()).padStart(2, "0")}.${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function formatUnreadBadge(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

/** W9.2: сборка списка чатов. */
export function buildChatListEntries(source: ChatListSource, now: Date = new Date()): ChatListEntry[] {
  const entries: Array<{ entry: ChatListEntry; pinned: boolean; ts: number }> = [];
  const personal = source.personal;
  if (personal) {
    entries.push({
      pinned: Boolean(personal.pinned),
      ts: Date.parse(personal.updatedAt ?? "") || 0,
      entry: {
        id: "grisha",
        kind: "grisha",
        title: personal.title ?? "Гриша",
        preview: truncateGraphemes(personal.preview ?? "Личный чат с Гришей", 80),
        time: chatTimeLabel(personal.updatedAt, now),
        unread: 0,
      },
    });
  }
  for (const room of source.rooms) {
    const unread = Math.max(0, room.unreadCount ?? 0);
    const previewSource = room.lastMessage?.preview ?? room.lastMessage?.createdAt ?? "Нет сообщений";
    const ts = Date.parse(room.lastMessage?.createdAt ?? room.updatedAt ?? "") || 0;
    entries.push({
      pinned: Boolean(room.pinned),
      ts,
      entry: {
        id: room.id,
        kind: "room",
        title: room.title ?? "Комната",
        preview: truncateGraphemes(previewSource, 80),
        time: chatTimeLabel(room.lastMessage?.createdAt ?? room.updatedAt, now),
        unread,
        color: roomColor(room.id),
      },
    });
  }
  entries.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const unreadA = a.entry.unread > 0 ? a.entry.unread : 0;
    const unreadB = b.entry.unread > 0 ? b.entry.unread : 0;
    if ((unreadA > 0) !== (unreadB > 0)) return unreadA > 0 ? -1 : 1;
    if (unreadA !== unreadB) return unreadB - unreadA;
    return b.ts - a.ts;
  });
  return entries.slice(0, 200).map((item) => item.entry);
}
