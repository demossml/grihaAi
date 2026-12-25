import { SeqCursorBuffer, type SessionEventEnvelope } from "@griha/protocol";
import { isNewerCursor, type ClientCacheStore } from "./cache.js";
import type {
  ChatMessage,
  ConversationSnapshot,
  JoinEvent,
  PendingMutation,
  StreamCursor,
  SyncTransport,
} from "./types.js";

export interface GrihaSyncClientOptions {
  environmentId: string;
  transport: SyncTransport;
  cache: ClientCacheStore;
  schemaVersion?: number;
  now?: () => string;
  onMessages?: (messages: ChatMessage[], activeTurn?: ConversationSnapshot["activeTurn"]) => void;
}

/**
 * Client-side owner for conversation snapshots, event replay, and idempotent mutations.
 * The UI never talks to the transport directly; it reads snapshots and calls sendMessage.
 */
export class GrihaSyncClient {
  private readonly environmentId: string;
  private readonly transport: SyncTransport;
  private readonly cache: ClientCacheStore;
  private readonly schemaVersion: number;
  private readonly now: () => string;
  private readonly onMessages?: GrihaSyncClientOptions["onMessages"];
  private readonly pending = new Map<string, PendingMutation>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly cursors = new Map<string, StreamCursor>();
  private readonly buffers = new Map<string, SeqCursorBuffer>();
  private readonly resyncing = new Set<string>();

  constructor(options: GrihaSyncClientOptions) {
    this.environmentId = options.environmentId;
    this.transport = options.transport;
    this.cache = options.cache;
    this.schemaVersion = options.schemaVersion ?? 1;
    this.now = options.now ?? (() => new Date().toISOString());
    if (options.onMessages) this.onMessages = options.onMessages;
  }

  private cacheKey(conversationId: string): string {
    return `conversation:${conversationId}`;
  }

  getCachedSnapshot(conversationId: string): ConversationSnapshot | undefined {
    return this.cache.get<ConversationSnapshot>(this.environmentId, this.cacheKey(conversationId), this.schemaVersion)?.value;
  }

  async openConversation(conversationId: string): Promise<ConversationSnapshot> {
    const cached = this.getCachedSnapshot(conversationId);
    if (cached) {
      this.cursors.set(conversationId, cached.cursor);
      this.onMessages?.(cached.messages, cached.activeTurn);
    }
    const snapshot = await this.transport.snapshot(conversationId);
    const previous = cached?.cursor;
    const cursor = isNewerCursor(snapshot.cursor, previous) ? snapshot.cursor : previous ?? snapshot.cursor;
    const next: ConversationSnapshot = { ...snapshot, cursor };
    this.cursors.set(conversationId, cursor);
    this.buffers.set(conversationId, new SeqCursorBuffer(conversationId, cursor.seq));
    this.saveSnapshot(conversationId, next);
    this.onMessages?.(next.messages, next.activeTurn);
    return next;
  }

  subscribe(conversationId: string): void {
    this.unsubscribe(conversationId);
    const controller = new AbortController();
    this.controllers.set(conversationId, controller);
    const cursor = this.cursors.get(conversationId) ?? this.getCachedSnapshot(conversationId)?.cursor;
    void this.transport
      .stream(
        conversationId,
        cursor,
        (event) => this.applyEvent(conversationId, event),
        controller.signal,
      )
      .catch(() => {
        // The supervisor/reconnect layer owns retries; a stream close must not throw into UI.
      });
  }

  unsubscribe(conversationId: string): void {
    const controller = this.controllers.get(conversationId);
    if (controller) {
      controller.abort();
      this.controllers.delete(conversationId);
    }
  }

  dispose(): void {
    for (const id of [...this.controllers.keys()]) this.unsubscribe(id);
  }

  applyEvent(conversationId: string, event: JoinEvent): void {
    if (event.seq < 0) return;
    const current = this.cursors.get(conversationId) ?? this.getCachedSnapshot(conversationId)?.cursor;
    let buffer = this.buffers.get(conversationId);
    if (!buffer) {
      buffer = new SeqCursorBuffer(event.eventLogId, current?.seq ?? 0);
      this.buffers.set(conversationId, buffer);
    }
    if (event.seq > 0 && event.durable === false) {
      const snapshot = this.getCachedSnapshot(conversationId);
      if (!snapshot) return;
      const updated = { ...snapshot, messages: applyConversationEvent(snapshot.messages, event) };
      this.saveSnapshot(conversationId, updated);
      this.onMessages?.(updated.messages, updated.activeTurn);
      return;
    }
    if (event.seq <= 0) return;
    const envelope: SessionEventEnvelope = {
      conversationId,
      seq: event.seq,
      type: event.type,
      payload: event.payload,
      createdAt: event.createdAt,
      eventLogId: event.eventLogId,
      durable: event.durable !== false,
    };
    const result = buffer.push(envelope);
    for (const applied of result.applied) this.applyEnvelope(conversationId, applied);
    if (result.gap) {
      if (this.transport.replay) void this.replayFrom(conversationId, buffer.cursor.seq);
      else void this.openConversation(conversationId).catch(() => undefined);
    }
  }

  private applyEnvelope(conversationId: string, event: SessionEventEnvelope): void {
    const snapshot = this.getCachedSnapshot(conversationId);
    const nextCursor: StreamCursor = event.durable ? { seq: event.seq, eventLogId: event.eventLogId } : snapshot?.cursor ?? { seq: 0, eventLogId: event.eventLogId };
    if (event.durable) this.cursors.set(conversationId, nextCursor);
    if (!snapshot) return;
    const updated: ConversationSnapshot = {
      ...snapshot,
      cursor: nextCursor,
      messages: applyConversationEvent(snapshot.messages, event),
    };
    this.saveSnapshot(conversationId, updated);
    this.onMessages?.(updated.messages, updated.activeTurn);
  }

  private async replayFrom(conversationId: string, afterSeq: number): Promise<void> {
    if (this.resyncing.has(conversationId) || !this.transport.replay) return;
    this.resyncing.add(conversationId);
    try {
      const events = await this.transport.replay(conversationId, afterSeq, 200);
      for (const event of events) this.applyEvent(conversationId, event);
      const buffer = this.buffers.get(conversationId);
      if (buffer && buffer.pendingCount > 0) {
        const snapshot = await this.transport.snapshot(conversationId);
        const cursor = isNewerCursor(snapshot.cursor, buffer.cursor) ? snapshot.cursor : buffer.cursor;
        this.cursors.set(conversationId, cursor);
        this.buffers.set(conversationId, new SeqCursorBuffer(conversationId, cursor.seq));
        const next = { ...snapshot, cursor };
        this.saveSnapshot(conversationId, next);
        this.onMessages?.(next.messages, next.activeTurn);
      }
    } catch {
      // Keep buffered events; next reconnect/snapshot attempt will retry.
    } finally {
      this.resyncing.delete(conversationId);
    }
  }

  async sendMessage(input: { conversationId: string; text: string; idempotencyKey?: string }): Promise<PendingMutation> {
    const idempotencyKey = input.idempotencyKey ?? `msg:${input.conversationId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const existing = this.pending.get(idempotencyKey);
    if (existing) return existing;
    const mutation: PendingMutation = {
      id: `mut_${idempotencyKey}`,
      idempotencyKey,
      kind: "send_message",
      conversationId: input.conversationId,
      payload: { text: input.text },
      state: "queued",
      createdAt: this.now(),
    };
    this.pending.set(idempotencyKey, mutation);
    try {
      await this.transport.sendMessage({
        conversationId: input.conversationId,
        text: input.text,
        idempotencyKey,
        clientMessageId: idempotencyKey,
      });
      mutation.state = "acked";
    } catch (error) {
      mutation.state = "failed";
      mutation.error = error instanceof Error ? error.message : String(error);
    }
    return mutation;
  }

  async cancelTurn(turnId: string): Promise<void> {
    await this.transport.cancelTurn(turnId);
  }

  private saveSnapshot(conversationId: string, snapshot: ConversationSnapshot): void {
    this.cache.set({
      environmentId: this.environmentId,
      key: this.cacheKey(conversationId),
      schemaVersion: this.schemaVersion,
      cursor: snapshot.cursor,
      value: snapshot,
      savedAt: this.now(),
    });
  }
}

export function applyConversationEvent(messages: ChatMessage[], event: JoinEvent): ChatMessage[] {
  const payload = event.payload;
  if (event.type === "message.created") {
    const nested = payload.message as ChatMessage | undefined;
    const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
    const content = typeof payload.content === "string" ? payload.content : undefined;
    const flat: ChatMessage | undefined =
      messageId && content !== undefined
        ? {
            id: messageId,
            role: typeof payload.role === "string" ? payload.role : "assistant",
            content,
            createdAt: typeof payload.createdAt === "string" ? payload.createdAt : event.createdAt,
            ...(typeof payload.kind === "string" ? { kind: payload.kind } : {}),
            ...(typeof payload.authorId === "string" ? { authorId: payload.authorId } : {}),
            ...(payload.ui !== undefined ? { ui: payload.ui } : {}),
          }
        : undefined;
    const message = nested ?? flat;
    if (!message || messages.some((item) => item.id === message.id)) return messages;
    return [...messages, message].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  if (event.type === "message.delta" || event.type === "message.completed") {
    const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
    const content = typeof payload.content === "string" ? payload.content : typeof payload.text === "string" ? payload.text : undefined;
    if (!messageId || content === undefined) return messages;
    const index = messages.findIndex((item) => item.id === messageId);
    if (index < 0) return messages;
    return messages.map((item, i) => (i === index ? { ...item, content } : item));
  }
  return messages;
}
