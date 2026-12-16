/**
 * Orchestration service facade used by the Telegram pool and tests.
 */
import { randomUUID } from "node:crypto";
import { EventSink } from "./event-sink.js";
import { EffectWorker, type EffectHandler, type EffectSettlement } from "./effect-worker.js";
import { TurnOrchestrator } from "./orchestrator.js";
import { OrchestrationStore } from "./store.js";
import type {
  CommitResult,
  EnqueueTurnPayload,
  OrchestrationCommand,
  OutboxEffect,
  TurnRecord,
  TurnReply,
} from "./types.js";

export interface OrchestrationServiceOptions {
  store?: OrchestrationStore;
  orchestrator?: TurnOrchestrator;
  idFactory?: () => string;
  now?: () => string;
  /** Poll interval for the internal effect worker (tests use a small value). */
  workerPollMs?: number;
}

export class OrchestrationService {
  readonly store: OrchestrationStore;
  readonly sink: EventSink;
  readonly orchestrator: TurnOrchestrator;
  private readonly idFactory: () => string;
  private readonly workerPollMs: number;
  private readonly effectHandlers = new Map<string, EffectHandler>();
  private readonly effectWaiters = new Map<
    string,
    { resolve: (result: Record<string, unknown> | undefined) => void; reject: (err: Error) => void }
  >();
  private internalWorker: EffectWorker | null = null;

  constructor(options: OrchestrationServiceOptions = {}) {
    this.store = options.store ?? new OrchestrationStore();
    this.idFactory = options.idFactory ?? (() => randomUUID());
    this.workerPollMs = options.workerPollMs ?? 1000;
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

  /** Register a durable effect handler used by the service worker. */
  registerEffectHandler(kind: string, handler: EffectHandler): void {
    this.effectHandlers.set(kind, handler);
    if (this.internalWorker) {
      this.internalWorker.register(kind, handler);
    }
  }

  private ensureInternalWorker(): void {
    if (this.internalWorker) return;
    this.internalWorker = new EffectWorker(this.store, {
      workerId: `service-${process.pid}`,
      onlyRegisteredKinds: true,
      pollMs: this.workerPollMs,
      onEffectSettled: (effect, settlement) => this.settleEffectWaiter(effect.id, settlement),
    });
    for (const [kind, handler] of this.effectHandlers) {
      this.internalWorker.register(kind, handler);
    }
    this.internalWorker.start();
  }

  private settleEffectWaiter(effectId: string, settlement: EffectSettlement): void {
    const waiter = this.effectWaiters.get(effectId);
    if (!waiter) return;
    this.effectWaiters.delete(effectId);
    if (settlement.status === "done") {
      waiter.resolve(settlement.result);
    } else {
      waiter.reject(new Error(settlement.error ?? `effect ${settlement.status}`));
    }
  }

  /**
   * Enqueue an effect and await its result from the durable worker. The
   * handler is registered process-wide so a restarted worker can still run a
   * pending effect of the same kind. Idempotent when `idempotencyKey` is set.
   */
  runEffect(
    kind: string,
    aggregateId: string,
    payload: Record<string, unknown>,
    handler?: EffectHandler,
    idempotencyKey?: string,
  ): Promise<Record<string, unknown> | undefined> {
    if (handler) this.registerEffectHandler(kind, handler);
    if (!this.effectHandlers.has(kind)) {
      return Promise.reject(new Error(`no handler for effect kind "${kind}"`));
    }
    const queued = this.enqueueEffect(kind, aggregateId, payload, idempotencyKey);
    const current = this.store.getEffect(queued.id) ?? queued;
    if (current.status === "done") return Promise.resolve(current.result);
    if (current.status === "failed" || current.status === "retired") {
      return Promise.reject(new Error(current.lastError ?? `effect ${current.status}`));
    }
    const promise = new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
      this.effectWaiters.set(queued.id, { resolve, reject });
    });
    const afterRegister = this.store.getEffect(queued.id);
    if (afterRegister?.status === "done") {
      this.effectWaiters.delete(queued.id);
      return Promise.resolve(afterRegister.result);
    }
    if (afterRegister?.status === "failed" || afterRegister?.status === "retired") {
      this.effectWaiters.delete(queued.id);
      return Promise.reject(new Error(afterRegister.lastError ?? `effect ${afterRegister.status}`));
    }
    this.ensureInternalWorker();
    return promise;
  }

  createEffectWorker(options: {
    workerId?: string;
    maxAttempts?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    leaseMs?: number;
    heartbeatMs?: number;
    pollMs?: number;
    onlyRegisteredKinds?: boolean;
    onEffectSettled?: (effect: OutboxEffect, settlement: EffectSettlement) => void;
    now?: () => Date;
  } = {}): EffectWorker {
    return new EffectWorker(this.store, options);
  }

  close(): void {
    if (this.internalWorker) {
      void this.internalWorker.stop().catch(() => {});
      this.internalWorker = null;
    }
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
