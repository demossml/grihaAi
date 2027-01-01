import type { Screen } from "../types.js";
import { SCREEN_NAMES } from "./router.js";

/** W9.7: разбор deep-links приложения (`/calendar?d=`, `/task/:id`, `/chat/:id`, `/rooms/:id`), а также `/app/<screen>`. */
export type AppLinkScreen = Screen;

export interface AppLink {
  screen: AppLinkScreen;
  conversationId?: string;
  roomId?: string;
  date?: string;
  taskId?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[\w:-]{1,80}$/;

export function isValidDate(value: string | null | undefined): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return false;
  return new Date(parsed).toISOString().slice(0, 10) === value;
}

/** Диапазон вокруг выбранного дня (по 3 дня). */
export function calendarRangeFor(date: string): { from: string; to: string } {
  const base = Date.parse(`${date}T00:00:00Z`);
  const iso = (ts: number): string => new Date(ts).toISOString().slice(0, 10);
  return { from: iso(base - 3 * 86_400_000), to: iso(base + 3 * 86_400_000) };
}

export function parseAppLink(pathname: string, search: string, hash: string): AppLink | null {
  // history-routing: экран может прийти в hash (`#/calendar?d=…`) или в pathname.
  const hashPath = hash.startsWith("#/") ? hash.slice(1) : "";
  const source = hashPath || pathname || "";
  const [pathPart, queryPart = ""] = source.split("?");
  const query = new URLSearchParams(queryPart || (search.startsWith("?") ? search.slice(1) : search));
  const allSegments = pathPart.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return "";
    }
  });
  // AUD-02: приложение смонтировано под `/app/`, поэтому `/app/tasks` → `tasks`.
  const segments = allSegments[0] === "app" ? allSegments.slice(1) : allSegments;
  if (segments[0] === "calendar") {
    const d = query.get("d");
    return { screen: "calendar", ...(isValidDate(d) ? { date: d } : {}) };
  }
  if (segments[0] === "task" && segments[1] && ID_RE.test(segments[1])) return { screen: "tasks", taskId: segments[1] };
  if (segments[0] === "chat") return { screen: "chat", ...(segments[1] && ID_RE.test(segments[1]) ? { conversationId: segments[1] } : {}) };
  if (segments[0] === "rooms") return { screen: "rooms", ...(segments[1] && ID_RE.test(segments[1]) ? { roomId: segments[1] } : {}) };
  // AUD-02: `/app/<screen>` (и `/<screen>`) для любого известного экрана приложения.
  if (segments.length === 1 && SCREEN_NAMES.includes(segments[0])) return { screen: segments[0] as Screen };
  return null;
}

/** W9.3: что делать при клике по чату в колонке «Чаты». */
export interface ChatOpenTarget {
  screen: "chat";
  conversationId: string | null;
  activeRoomId: string | null;
  openRoomId?: string;
}

export function resolveChatOpen(kind: "grisha" | "room", id: string): ChatOpenTarget {
  if (kind === "grisha") return { screen: "chat", conversationId: null, activeRoomId: null };
  return { screen: "chat", conversationId: null, activeRoomId: id, openRoomId: id };
}
