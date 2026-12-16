/**
 * Orchestration service facade used by the Telegram pool and tests.
 */
import { randomUUID } from "node:crypto";
import { EventSink } from "./event-sink.js";
import { EffectWorker } from "./effect-worker.js";
import { TurnOrchestrator } from "./orchestrator.js";
import { OrchestrationStore } from "./store.js";
import type {
  CommitResult,
  EnqueueTurnPayload,
  OrchestrationCommand,
  TurnRecord,
  TurnReply,
} from "./types.js";

export interface OrchestrationServiceOptions {
  store?: OrchestrationStore;
  orchestrator?: TurnOrchestrator;
  idFactory?: () => string;
  now?: () => string;
}

export class OrchestrationService {
  readonly store: OrchestrationStore;
  readonly sink: EventSink;
  readonly orchestrator: TurnOrchestrator;
  private readonly idFactory: () => string;

  constructor(options: OrchestrationServiceOptions = {}) {
    this.store = options.store ?? new OrchestrationStore();
    this.idFactory = options.idFactory ?? (() => randomUUID());
    this.orchestrator =
      options.orchestrator ??
      new TurnOrchestrator({ idFactory: this.idFactory, now: options.now });
    this.sink = new EventSink(this.store, this.orchestrator);
  }

  private apply(
    type: OrchestrationCommand["type"],
    turnId: string,
    payload: Record<string, unknown>,
    commandId?: string,
  ): CommitResult {
    return this.sink.apply({
      id: commandId ?? `${type}:${turnId}:${this.idFactory()}`,
      type,
      aggregateId: turnId,
      payload,
    });
  }

  enqueueTurn(turnId: string, payload: EnqueueTurnPayload, commandId?: string): CommitResult {
    return this.apply("enqueue_turn", turnId, payload as unknown as Record<string, unknown>, commandId);
  }

  startTurn(turnId: string, commandId?: string): CommitResult {
    return this.apply("start_turn", turnId, {}, commandId);
  }

  providerDone(turnId: string, reply: TurnReply, commandId?: string): CommitResult {
    return this.apply("provider_done", turnId, { reply }, commandId);
  }

  finalizeTurn(
    turnId: string,
    input: { ok: boolean; reply?: TurnReply; errorCode?: string },
    commandId?: string,
  ): CommitResult {
    return this.apply("finalize_turn", turnId, input, commandId);
  }

  timeoutTurn(turnId: string, commandId?: string): CommitResult {
    return this.apply("timeout_turn", turnId, {}, commandId);
  }

  cancelTurn(turnId: string, commandId?: string): CommitResult {
    return this.apply("cancel_turn", turnId, {}, commandId);
  }

  /** Append a mid-turn user clarification to an active turn (durable event). */
  steerTurn(turnId: string, message: string, commandId?: string): CommitResult {
    return this.apply("steer_turn", turnId, { message }, commandId);
  }

  /** Events after a cursor for reconnect/resync/SSE consumers. */
  listEventsSince(sinceSeq: number, limit = 500) {
    return this.store.listEventsSince(sinceSeq, limit);
  }

  /**
   * Enqueue a standalone durable effect (cron tick, media, report, …).
   * Idempotent when `idempotencyKey` is supplied: an existing effect is returned.
   */
  enqueueEffect(
    kind: string,
    aggregateId: string,
    payload: Record<string, unknown> = {},
    idempotencyKey?: string,
  ) {
    const id = idempotencyKey ?? `${kind}:${aggregateId}:${this.idFactory()}`;
    return this.store.transaction(() => {
      const existing = this.store.getEffect(id);
      if (existing) return existing;
      const now = new Date().toISOString();
      const effect = {
        id,
        kind,
        aggregateId,
        status: "pending" as const,
        attempts: 0,
        availableAt: now,
        payload,
        createdAt: now,
        updatedAt: now,
      };
      this.store.insertEffect(effect);
      this.store.appendEvent({
        id: `effect-enqueued:${id}`,
        type: "effect.enqueued",
        aggregateType: "effect",
        aggregateId,
        payload: { effectId: id, kind },
        createdAt: now,
      });
      return this.store.getEffect(id) ?? effect;
    });
  }

  failTurn(turnId: string, errorCode: string, commandId?: string): CommitResult {
    return this.apply("fail_turn", turnId, { errorCode }, commandId);
  }

  /** Convenience for the Telegram pool: provider_done + finalize in one call. */
  completeTurn(
    turnId: string,
    input: { ok: boolean; reply?: TurnReply; errorCode?: string },
  ): TurnRecord | null {
    const turn = this.store.getTurn(turnId);
    if (!turn) return null;
    if (turn.status === "running") {
      this.providerDone(turnId, input.reply ?? { text: "" }, `provider_done:${turnId}`);
    }
    const latest = this.store.getTurn(turnId);
    if (!latest || latest.status !== "provider_done") return latest;
    this.finalizeTurn(turnId, input, `finalize:${turnId}`);
    return this.store.getTurn(turnId);
  }

  /**
   * Mark already-executed inline effects (e.g. provider.prompt run directly by
   * the pool) as done so a worker never processes them a second time.
   */
  completeInlineEffects(turnId: string, kind: string): number {
    let completed = 0;
    const now = new Date().toISOString();
    for (const effect of this.store.listEffects({ aggregateId: turnId })) {
      if (effect.kind !== kind) continue;
      if (effect.status === "pending" || effect.status === "running") {
        this.store.completeEffect(effect.id, now);
        completed++;
      }
    }
    return completed;
  }

  createEffectWorker(options: {
    workerId?: string;
    maxAttempts?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    leaseMs?: number;
    heartbeatMs?: number;
    pollMs?: number;
    now?: () => Date;
  } = {}): EffectWorker {
    return new EffectWorker(this.store, options);
  }

  close(): void {
    this.store.close();
  }
}

let singleton: OrchestrationService | null = null;

export function getOrchestrationService(): OrchestrationService {
  if (!singleton) singleton = new OrchestrationService();
  return singleton;
}

/** Drop the process-wide service (tests, after changing GRISH_AI_HOME). */
export function resetOrchestrationServiceForTests(): void {
  if (singleton) {
    try {
      singleton.close();
    } catch {
      // already closed
    }
  }
  singleton = null;
}
