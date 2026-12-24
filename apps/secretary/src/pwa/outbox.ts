/** Persisted text-only outbox for messages composed while offline. */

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
}

export const OUTBOX_KEY = "griha_secretary_outbox_v1";

function isOutboxItem(value: unknown): value is OutboxItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.text === "string" &&
    (record.conversationId === null || typeof record.conversationId === "string") &&
    (record.activeRoomId === null || typeof record.activeRoomId === "string") &&
    typeof record.createdAt === "string"
  );
}

export function readOutbox(storage: Pick<OutboxStorage, "getItem"> = localStorage): OutboxItem[] {
  try {
    const raw = storage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isOutboxItem) : [];
  } catch {
    return [];
  }
}

export function writeOutbox(items: readonly OutboxItem[], storage: Pick<OutboxStorage, "setItem"> = localStorage): void {
  try {
    if (items.length === 0) storage.setItem(OUTBOX_KEY, "[]");
    else storage.setItem(OUTBOX_KEY, JSON.stringify(items));
  } catch {
    /* storage full or unavailable */
  }
}
