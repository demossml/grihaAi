import { hasCapability, type AttachmentRecord, type Message, type Room, type User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { sanitizeForAgent } from "../security/prompt-guard.js";

export type SecretaryRoomAccessError = "capability_denied" | "cross_room_access_disabled";

export function secretaryRoomAccessError(store: SecretaryStore, user: Pick<User, "id" | "role">): SecretaryRoomAccessError | null {
  if (user.role !== "owner" || !hasCapability(user.role, "secretary.cross_room_access")) return "capability_denied";
  if (!store.getSecretaryCrossRoomAccess(user.id)) return "cross_room_access_disabled";
  return null;
}

export interface SecretaryRoomView {
  id: string;
  title: string;
  type: Room["type"];
  icon?: string;
  spaceId: string;
  spaceName?: string;
  visibility: Room["visibility"];
  archived: boolean;
  updatedAt: string;
  messageCount: number;
}

function maybeSanitize(value: string, sanitize: boolean): string {
  return sanitize ? sanitizeForAgent(value, "group-history").text : value;
}

function toRoomView(entry: { room: Room; spaceName?: string; archived: boolean; messageCount: number }, sanitize = false): SecretaryRoomView {
  return {
    id: entry.room.id,
    title: maybeSanitize(entry.room.title, sanitize),
    type: entry.room.type,
    ...(entry.room.icon ? { icon: maybeSanitize(entry.room.icon, sanitize) } : {}),
    spaceId: entry.room.spaceId,
    ...(entry.spaceName ? { spaceName: maybeSanitize(entry.spaceName, sanitize) } : {}),
    visibility: entry.room.visibility,
    archived: entry.archived,
    updatedAt: entry.room.updatedAt,
    messageCount: entry.messageCount,
  };
}

function clampText(value: string, maxChars: number): string {
  const trimmed = value ?? "";
  return trimmed.length > maxChars ? `${trimmed.slice(0, Math.max(0, maxChars - 1))}…` : trimmed;
}

function parseTime(value: unknown): { ok: true; value?: string } | { ok: false } {
  if (value === undefined || value === null || value === "") return { ok: true };
  if (typeof value !== "string") return { ok: false };
  const raw = value.trim();
  if (!raw) return { ok: true };
  const time = Date.parse(raw);
  if (!Number.isFinite(time)) return { ok: false };
  return { ok: true, value: new Date(time).toISOString() };
}

function parseLimit(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined || value === null || value === "") return fallback;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  const floored = Math.floor(numeric);
  if (floored < 1) return null;
  return Math.min(floored, max);
}

function parseBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value === "1" || value.toLowerCase() === "true";
  return fallback;
}

function messageView(
  store: SecretaryStore,
  user: User,
  message: Message,
  input: { sanitize: boolean; maxContentChars: number; maxAttachmentChars: number; includeAttachmentText: boolean },
): Record<string, unknown> {
  const authorRecord = message.authorId ? store.getUser(message.authorId) : undefined;
  const author = authorRecord && authorRecord.tenantId === user.tenantId ? authorRecord : undefined;
  const rawAuthorName = message.authorName?.trim() || author?.displayName;
  const authorName = rawAuthorName
    ? maybeSanitize(rawAuthorName, input.sanitize)
    : (message.authorType === "assistant" ? "Гриша" : message.authorType === "system" ? "Система" : undefined);
  const content = input.sanitize
    ? sanitizeForAgent(clampText(message.content, input.maxContentChars), "group-history").text
    : clampText(message.content, input.maxContentChars);
  const attachments = store.listMessageAttachments(message.id, user.tenantId).slice(0, 8).map((record) => attachmentView(record, input));
  return {
    id: message.id,
    role: message.role,
    authorId: message.authorId,
    ...(authorName ? { authorName } : {}),
    authorType: message.authorType ?? (message.role === "assistant" ? "assistant" : "user"),
    createdAt: message.createdAt,
    content,
    ...(message.threadRootId ? { threadRootId: message.threadRootId } : {}),
    ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
    ...(attachments.length ? { attachments } : {}),
  };
}

function attachmentView(
  record: AttachmentRecord,
  input: { sanitize: boolean; maxAttachmentChars: number; includeAttachmentText: boolean },
): Record<string, unknown> {
  const rawText = record.textContent ?? record.transcript ?? "";
  const text = input.includeAttachmentText && rawText
    ? input.sanitize
      ? sanitizeForAgent(clampText(rawText, input.maxAttachmentChars), "group-history").text
      : clampText(rawText, input.maxAttachmentChars)
    : undefined;
  return {
    id: record.id,
    name: maybeSanitize(record.name, input.sanitize),
    mime: maybeSanitize(record.mime, input.sanitize),
    kind: record.kind,
    sizeBytes: record.sizeBytes,
    hasText: Boolean(rawText),
    ...(record.noteType ? { noteType: record.noteType } : {}),
    ...(record.textContent ? { hasOcrText: true } : {}),
    ...(text ? { text } : {}),
    ...(record.transcript ? { hasTranscript: true } : {}),
    url: `/api/app/attachments/${record.id}`,
  };
}

export function listSecretaryRoomsPayload(
  store: SecretaryStore,
  user: User,
  input: { limit?: unknown; includeArchived?: unknown } = {},
  options: { audit?: boolean; sanitize?: boolean } = {},
): Record<string, unknown> {
  const denied = secretaryRoomAccessError(store, user);
  if (denied) return { ok: false, error: denied };
  const limit = parseLimit(input.limit, 100, 200);
  if (limit === null) return { ok: false, error: "validation_error" };
  const includeArchived = parseBool(input.includeArchived, true);
  const sanitize = options.sanitize === true;
  const entries = store.listSecretaryRooms({ tenantId: user.tenantId, limit, includeArchived });
  if (options.audit !== false) {
    store.appendAudit({
      tenantId: user.tenantId,
      userId: user.id,
      action: "secretary.room_context.list",
      targetType: "room",
      targetId: "all",
      meta: { limit, includeArchived, count: entries.length },
    });
  }
  return { ok: true, rooms: entries.map((entry) => toRoomView(entry, sanitize)), count: entries.length };
}

export function getSecretaryRoomContextPayload(
  store: SecretaryStore,
  user: User,
  input: { roomId?: unknown; from?: unknown; to?: unknown; before?: unknown; beforeId?: unknown; limit?: unknown },
  options: { sanitize?: boolean; defaultLimit?: number; maxLimit?: number; audit?: boolean } = {},
): Record<string, unknown> {
  const denied = secretaryRoomAccessError(store, user);
  if (denied) return { ok: false, error: denied };
  const roomId = typeof input.roomId === "string" ? input.roomId.trim() : "";
  if (!roomId) return { ok: false, error: "validation_error" };
  const room = store.getSecretaryRoom(roomId, user.tenantId);
  if (!room) return { ok: false, error: "room_not_found" };
  const from = parseTime(input.from);
  const to = parseTime(input.to);
  const before = parseTime(input.before);
  if (!from.ok || !to.ok || !before.ok) return { ok: false, error: "validation_error" };
  if (input.beforeId !== undefined && input.beforeId !== null && typeof input.beforeId !== "string") {
    return { ok: false, error: "validation_error" };
  }
  const beforeId = typeof input.beforeId === "string" ? input.beforeId.trim() : "";
  if (beforeId && !before.value) return { ok: false, error: "validation_error" };
  const limit = parseLimit(input.limit, options.defaultLimit ?? 50, options.maxLimit ?? 200);
  if (limit === null) return { ok: false, error: "validation_error" };
  if (from.value && to.value && from.value > to.value) return { ok: false, error: "validation_error" };
  const { messages, hasMore } = store.listSecretaryRoomMessages({
    roomId: room.room.id,
    tenantId: user.tenantId,
    ...(from.value ? { from: from.value } : {}),
    ...(to.value ? { to: to.value } : {}),
    ...(before.value ? { before: before.value } : {}),
    ...(beforeId ? { beforeId } : {}),
    limit,
  });
  const sanitize = options.sanitize === true;
  const views = messages.map((message) =>
    messageView(store, user, message, {
      sanitize,
      maxContentChars: sanitize ? 2000 : 4000,
      maxAttachmentChars: sanitize ? 1200 : 8000,
      includeAttachmentText: true,
    }),
  );
  if (options.audit !== false) {
    store.appendAudit({
      tenantId: user.tenantId,
      userId: user.id,
      action: "secretary.room_context.read",
      targetType: "room",
      targetId: room.room.id,
      meta: { limit, ...(from.value ? { from: from.value } : {}), ...(to.value ? { to: to.value } : {}), returned: views.length, hasMore },
    });
  }
  return {
    ok: true,
    room: toRoomView(room, sanitize),
    ...(from.value ? { from: from.value } : {}),
    ...(to.value ? { to: to.value } : {}),
    messages: views,
    hasMore,
    ...(hasMore && messages[0] ? { nextBefore: messages[0].createdAt, nextBeforeId: messages[0].id } : {}),
  };
}

export function searchSecretaryRoomsPayload(
  store: SecretaryStore,
  user: User,
  input: { query?: unknown; roomId?: unknown; from?: unknown; to?: unknown; limit?: unknown },
  options: { sanitize?: boolean; defaultLimit?: number; maxLimit?: number; audit?: boolean } = {},
): Record<string, unknown> {
  const denied = secretaryRoomAccessError(store, user);
  if (denied) return { ok: false, error: denied };
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (query.length < 1 || query.length > 500) return { ok: false, error: "validation_error" };
  if (input.roomId !== undefined && input.roomId !== null && input.roomId !== "" && typeof input.roomId !== "string") {
    return { ok: false, error: "validation_error" };
  }
  const roomId = typeof input.roomId === "string" && input.roomId.trim() ? input.roomId.trim() : undefined;
  if (roomId && !store.getSecretaryRoom(roomId, user.tenantId)) return { ok: false, error: "room_not_found" };
  const from = parseTime(input.from);
  const to = parseTime(input.to);
  if (!from.ok || !to.ok) return { ok: false, error: "validation_error" };
  if (from.value && to.value && from.value > to.value) return { ok: false, error: "validation_error" };
  const limit = parseLimit(input.limit, options.defaultLimit ?? 20, options.maxLimit ?? 50);
  if (limit === null) return { ok: false, error: "validation_error" };
  const sanitize = options.sanitize === true;
  const roomCache = new Map<string, SecretaryRoomView | null>();
  const roomView = (id: string): SecretaryRoomView | null => {
    if (!roomCache.has(id)) {
      const entry = store.getSecretaryRoom(id, user.tenantId);
      roomCache.set(id, entry ? toRoomView(entry, sanitize) : null);
    }
    return roomCache.get(id) ?? null;
  };
  const lower = query.toLowerCase();
  const results = store.searchSecretaryRoomMessages({
    tenantId: user.tenantId,
    query,
    ...(roomId ? { roomId } : {}),
    ...(from.value ? { from: from.value } : {}),
    ...(to.value ? { to: to.value } : {}),
    limit,
  }).flatMap((hit) => {
    const room = roomView(hit.message.conversationId);
    if (!room) return [];
    const contentText = hit.message.content;
    const attachmentText = hit.attachments.map((record) => record.textContent ?? record.transcript ?? "").join("\n");
    const source = contentText.toLowerCase().includes(lower) ? contentText : attachmentText;
    const index = source.toLowerCase().indexOf(lower);
    const snippetRaw = index >= 0
      ? `${index > 60 ? "…" : ""}${source.slice(Math.max(0, index - 60), index + lower.length + 100).trim()}${source.length > index + lower.length + 100 ? "…" : ""}`
      : source.slice(0, 160);
    const snippet = sanitize ? sanitizeForAgent(snippetRaw, "group-history").text : snippetRaw;
    return [{
      room,
      message: messageView(store, user, hit.message, {
        sanitize,
        maxContentChars: sanitize ? 1200 : 3000,
        maxAttachmentChars: sanitize ? 1000 : 4000,
        includeAttachmentText: true,
      }),
      snippet,
      matchedIn: hit.matchedIn,
    }];
  });
  if (options.audit !== false) {
    store.appendAudit({
      tenantId: user.tenantId,
      userId: user.id,
      action: "secretary.room_context.search",
      targetType: "room",
      targetId: roomId ?? "all",
      meta: { queryLength: query.length, limit, results: results.length, ...(roomId ? { roomId } : {}) },
    });
  }
  return { ok: true, query, ...(roomId ? { roomId } : {}), results, count: results.length };
}

export function getSecretaryRoomMediaPayload(
  store: SecretaryStore,
  user: User,
  input: { roomId: string; messageId: string },
  options: { audit?: boolean } = {},
): Record<string, unknown> {
  const denied = secretaryRoomAccessError(store, user);
  if (denied) return { ok: false, error: denied };
  const room = store.getSecretaryRoom(input.roomId, user.tenantId);
  if (!room) return { ok: false, error: "room_not_found" };
  const message = store.getMessage(input.messageId);
  if (!message || message.conversationId !== room.room.id || message.deletedAt) return { ok: false, error: "message_not_found" };
  const attachments = store.listMessageAttachments(message.id, user.tenantId).map((record) => {
    const text = record.textContent ?? record.transcript ?? "";
    return {
      id: record.id,
      name: record.name,
      mime: record.mime,
      kind: record.kind,
      sizeBytes: record.sizeBytes,
      url: `/api/app/attachments/${record.id}`,
      hasText: Boolean(text),
      ocrText: record.textContent ?? null,
      transcript: record.transcript ?? null,
      text: text || null,
      textSource: record.textContent ? "extracted_text" : record.transcript ? "transcript" : null,
      ...(record.noteType ? { noteType: record.noteType } : {}),
      ...(record.width ? { width: record.width } : {}),
      ...(record.height ? { height: record.height } : {}),
    };
  });
  if (options.audit !== false) {
    store.appendAudit({
      tenantId: user.tenantId,
      userId: user.id,
      action: "secretary.room_context.media",
      targetType: "room_message",
      targetId: message.id,
      meta: { roomId: room.room.id, attachments: attachments.length },
    });
  }
  return {
    ok: true,
    room: toRoomView(room),
    messageId: message.id,
    createdAt: message.createdAt,
    attachments,
  };
}
