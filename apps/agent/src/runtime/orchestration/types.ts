/**
 * Durable orchestration contracts (Griha 3.0).
 *
 * A command is a request to change domain state. Commands are decided
 * deterministically without I/O; EventSink commits events, the projection,
 * the command receipt and outbox effects in one SQLite transaction. Side
 * effects run after commit in EffectWorker and feed results back as commands.
 */

export type TurnStatus =
  | "queued"
  | "running"
  | "provider_done"
  | "finalizing"
  | "completed"
  | "failed"
  | "timeout"
  | "cancelled";

export interface TurnRecord {
  id: string;
  sessionKey: string;
  chatId?: string;
  userId?: string;
  threadId?: string;
  updateId?: number;
  status: TurnStatus;
  message: string;
  reply?: TurnReply;
  errorCode?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TurnReply {
  text: string;
  filePath?: string;
  documentCaption?: string;
  inlineButtons?: unknown[];
}

export type TurnCommandType =
  | "enqueue_turn"
  | "start_turn"
  | "provider_done"
  | "finalize_turn"
  | "timeout_turn"
  | "cancel_turn"
  | "steer_turn"
  | "fail_turn";

export interface OrchestrationCommand {
  /** Idempotency key: the same command id never applies twice. */
  id: string;
  type: TurnCommandType;
  aggregateId: string;
  payload?: Record<string, unknown>;
  /** Injectable clock for deterministic tests. */
  at?: string;
}

export interface DomainEvent {
  id: string;
  seq?: number;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export type OutboxStatus = "pending" | "running" | "done" | "failed" | "retired";

export interface OutboxEffect {
  id: string;
  kind: string;
  aggregateId: string;
  status: OutboxStatus;
  attempts: number;
  availableAt: string;
  /** Absolute lease deadline while status=running. */
  leaseUntil?: string;
  lockedBy?: string;
  payload: Record<string, unknown>;
  /** Result returned by the effect handler (stored on completion). */
  result?: Record<string, unknown>;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueTurnPayload {
  sessionKey: string;
  chatId?: string;
  userId?: string;
  threadId?: string;
  updateId?: number;
  message: string;
}

export interface TurnDecision {
  events: DomainEvent[];
  /** Next projection state; undefined means the projection is unchanged. */
  turn?: TurnRecord;
  /** Outbox effects to insert in the same transaction. */
  effects?: OutboxEffect[];
  /** Result stored in the command receipt. */
  receipt: Record<string, unknown>;
  /** Set when a command is invalid for the current state (no events/effects). */
  error?: string;
}

export interface CommitResult {
  duplicate: boolean;
  events: DomainEvent[];
  effects: OutboxEffect[];
  receipt: Record<string, unknown>;
  error?: string;
}

export interface StoredEvent {
  seq: number;
  id: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
