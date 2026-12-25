export interface StreamCursor {
  seq: number;
  eventLogId: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mime?: string;
  kind?: string;
  sizeBytes?: number;
  url?: string;
}

export interface ChatMessage {
  id: string;
  role: string;
  kind?: string;
  content: string;
  createdAt: string;
  turnId?: string;
  authorId?: string;
  authorName?: string;
  attachments?: ChatAttachment[];
  ui?: unknown;
}

export interface TurnSummary {
  id: string;
  status: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface ConversationSnapshot {
  conversation: {
    id: string;
    title?: string;
    channel: string;
    kind?: string;
    createdAt: string;
    updatedAt: string;
  };
  messages: ChatMessage[];
  activeTurn?: TurnSummary;
  cursor: StreamCursor;
  serverTime: string;
}

export interface JoinEvent {
  conversationId: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
  eventLogId: string;
  durable?: boolean;
}

export interface SyncEvent {
  type: "snapshot" | "event";
  eventLogId: string;
  seq: number;
  data: unknown;
}

export interface PendingMutation {
  id: string;
  idempotencyKey: string;
  kind: "send_message" | "approve" | "cancel_turn";
  conversationId?: string;
  payload: unknown;
  state: "queued" | "sent" | "acked" | "failed";
  createdAt: string;
  error?: string;
}

export interface CacheRecord<T = unknown> {
  environmentId: string;
  key: string;
  schemaVersion: number;
  cursor?: StreamCursor;
  value: T;
  savedAt: string;
}

export interface SyncTransport {
  snapshot(conversationId: string): Promise<ConversationSnapshot>;
  replay?(conversationId: string, afterSeq: number, limit?: number): Promise<JoinEvent[]>;
  stream(
    conversationId: string,
    cursor: StreamCursor | undefined,
    onEvent: (event: JoinEvent) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  sendMessage(input: {
    conversationId: string;
    text: string;
    idempotencyKey: string;
    clientMessageId?: string;
  }): Promise<{ turnId?: string; idempotent?: boolean }>;
  cancelTurn(turnId: string): Promise<void>;
}

export interface SyncClock {
  now(): number;
}
