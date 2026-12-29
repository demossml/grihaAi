/** Persisted text/attachment outbox for messages composed while offline. */

export interface OutboxReplyTo {
  id: string;
  preview: string;
}

export interface OutboxAttachment {
  id: string;
  name: string;
}

export interface OutboxItem {
  id: string;
  text: string;
  conversationId: string | null;
  activeRoomId: string | null;
  createdAt: string;
  replyTo?: OutboxReplyTo | null;
  attachments?: OutboxAttachment[];
}

export interface OutboxStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const OUTBOX_KEY = "griha_secretary_outbox_v1";
let storageUser = "";

/** FU-A-06: привязка outbox к текущему пользователю. */
export function setOutboxUser(userId: string | null | undefined): void {
  storageUser = String(userId ?? "").trim();
}

function outboxStorageKey(): string {
  return `${OUTBOX_KEY}:${storageUser || "anon"}`;
}
const MAX_TEXT = 20_000;
const MAX_ATTACHMENTS = 5;

function normalizeReplyTo(value: unknown): OutboxReplyTo | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.preview !== "string") return null;
  if (!record.id) return null;
  return { id: record.id.slice(0, 200), preview: record.preview.slice(0, 200) };
}

function normalizeAttachments(value: unknown): OutboxAttachment[] {
  if (!Array.isArray(value)) return [];
  const out: OutboxAttachment[] = [];
  for (const item of value) {
    if (out.length >= MAX_ATTACHMENTS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id) continue;
    if (typeof record.name !== "string") continue;
    out.push({ id: record.id.slice(0, 200), name: record.name.slice(0, 200) });
  }
  return out;
}

function normalizeOutboxItem(value: unknown): OutboxItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id) return null;
  if (typeof record.text !== "string") return null;
  if (!(record.conversationId === null || typeof record.conversationId === "string")) return null;
  if (!(record.activeRoomId === null || typeof record.activeRoomId === "string")) return null;
  if (typeof record.createdAt !== "string") return null;
  const replyTo = normalizeReplyTo(record.replyTo);
  const attachments = normalizeAttachments(record.attachments);
  return {
    id: record.id.slice(0, 200),
    text: record.text.slice(0, MAX_TEXT),
    conversationId: record.conversationId,
    activeRoomId: record.activeRoomId,
    createdAt: record.createdAt,
    ...(replyTo ? { replyTo } : {}),
    attachments,
  };
}

function migrateLegacyOutbox(storage: Pick<OutboxStorage, "getItem"> & Partial<Pick<OutboxStorage, "setItem" | "removeItem">>): void {
  try {
    if (typeof storage.setItem !== "function") return;
    if (!storageUser) return;
    const legacy = storage.getItem(OUTBOX_KEY);
    if (!legacy) return;
    const targetKey = outboxStorageKey();
    if (!storage.getItem(targetKey)) storage.setItem(targetKey, legacy);
    if (typeof storage.removeItem === "function") storage.removeItem(OUTBOX_KEY);
    else storage.setItem(OUTBOX_KEY, "");
  } catch {
    /* migration must not break storage access */
  }
}

export function readOutbox(storage: Pick<OutboxStorage, "getItem"> = localStorage): OutboxItem[] {
  try {
    migrateLegacyOutbox(storage);
    const raw = storage.getItem(outboxStorageKey());
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const items: OutboxItem[] = [];
    for (const entry of parsed) {
      const item = normalizeOutboxItem(entry);
      if (item) items.push(item);
    }
    return items;
  } catch {
    return [];
  }
}

export function writeOutbox(items: readonly OutboxItem[], storage: Pick<OutboxStorage, "getItem" | "setItem"> = localStorage): void {
  try {
    migrateLegacyOutbox(storage);
    if (items.length === 0) storage.setItem(outboxStorageKey(), "[]");
    else storage.setItem(outboxStorageKey(), JSON.stringify(items));
  } catch {
    /* storage full or unavailable */
  }
}
