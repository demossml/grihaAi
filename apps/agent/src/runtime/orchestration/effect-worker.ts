/**
 * Outbox EffectWorker.
 *
 * Effects run after the committing transaction. Failures are retried with
 * bounded exponential backoff; an aggregate's effects run in order and never
 * concurrently. Effects left `running` by a lost process are retired on
 * recovery rather than blindly replayed.
 */
import { emit } from "@griha/observability";
import type { OrchestrationStore } from "./store.js";
import type { OutboxEffect } from "./types.js";

export type EffectHandler = (effect: OutboxEffect) => Promise<Record<string, unknown> | void>;

export interface EffectSettlement {
  status: "done" | "failed" | "retired";
  result?: Record<string, unknown>;
  error?: string;
}

export interface EffectWorkerOptions {
  workerId?: string;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  leaseMs?: number;
  heartbeatMs?: number;
  pollMs?: number;
  /** When true, only claim kinds with a registered handler (no "no handler" failures). */
  onlyRegisteredKinds?: boolean;
  onEffectSettled?: (effect: OutboxEffect, settlement: EffectSettlement) => void;
  now?: () => Date;
}

export class EffectWorker {
  private readonly handlers = new Map<string, EffectHandler>();
  private readonly workerId: string;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly leaseMs: number;
  private readonly heartbeatMs: number;
  private readonly pollMs: number;
  private readonly onlyRegisteredKinds: boolean;
  private readonly onEffectSettled?: (effect: OutboxEffect, settlement: EffectSettlement) => void;
  private readonly now: () => Date;
  private running = false;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly store: OrchestrationStore,
    options: EffectWorkerOptions = {},
  ) {
    this.workerId = options.workerId ?? `worker-${process.pid}`;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 5000;
    this.maxBackoffMs = options.maxBackoffMs ?? 5 * 60_000;
    this.leaseMs = options.leaseMs ?? 60_000;
    this.heartbeatMs = options.heartbeatMs ?? Math.max(1000, Math.floor(this.leaseMs / 3));
    this.pollMs = options.pollMs ?? 1000;
    this.onlyRegisteredKinds = options.onlyRegisteredKinds ?? false;
    this.onEffectSettled = options.onEffectSettled;
    this.now = options.now ?? (() => new Date());
  }

  /** Start the background drain loop (idempotent). */
  start(): void {
    if (this.running) return;
    this.running = true;
    const sleep = (ms: number): Promise<void> =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      });
    this.loopPromise = (async () => {
      while (this.running) {
        try {
          const result = await this.runOnce();
          if (result.processed === 0 && result.failed === 0) {
            await sleep(this.pollMs);
          }
        } catch (err) {
          emit({
            component: "orchestration",
            event: "worker.loop_error",
            ok: false,
            code: "worker_loop",
            data: { error: err instanceof Error ? err.message.slice(0, 300) : String(err) },
          });
          await sleep(this.pollMs);
        }
      }
    })();
  }

  /** Stop accepting new batches and wait for the current one. */
  async stop(): Promise<void> {
    this.running = false;
    await this.loopPromise;
    this.loopPromise = null;
  }

  isStarted(): boolean {
    return this.running;
  }

  register(kind: string, handler: EffectHandler): void {
    this.handlers.set(kind, handler);
  }

  /** Retire effects from a previous process and fail their unfinished turns. */
  recover(): OutboxEffect[] {
    const now = this.now();
    const retired = this.store.retireInterruptedEffects(now.toISOString());
    for (const effect of retired) {
      this.onEffectSettled?.(effect, { status: "retired", error: "interrupted" });
      const turn = this.store.getTurn(effect.aggregateId);
      if (
        turn &&
        (turn.status === "running" || turn.status === "provider_done" || turn.status === "finalizing")
      ) {
        this.store.saveTurn({
          ...turn,
          status: "failed",
          errorCode: "interrupted",
          updatedAt: now.toISOString(),
        });
        this.store.appendEvent({
          id: `recover-${effect.id}`,
          type: "turn.recovered_failed",
          aggregateType: "turn",
          aggregateId: effect.aggregateId,
          payload: { effectId: effect.id, reason: "interrupted" },
          createdAt: now.toISOString(),
        });
      }
      emit({
        component: "orchestration",
        event: "effect.retired",
        ok: false,
        code: "interrupted",
        data: { effectId: effect.id, kind: effect.kind },
      });
    }
    return retired;
  }

  async runOnce(limit = 16): Promise<{ processed: number; failed: number }> {
    const now = this.now();
    const kinds = this.onlyRegisteredKinds ? [...this.handlers.keys()] : undefined;
    if (this.onlyRegisteredKinds && (!kinds || kinds.length === 0)) {
      return { processed: 0, failed: 0 };
    }
    const claimed = this.store.claimDueEffects(
      this.workerId,
      now.toISOString(),
      limit,
      this.leaseMs,
      kinds,
    );
    let processed = 0;
    let failed = 0;
    for (const effect of claimed) {
      const handler = this.handlers.get(effect.kind);
      if (!handler) {
        this.fail(effect, `no handler for effect kind "${effect.kind}"`);
        failed++;
        continue;
      }
      const heartbeat = setInterval(() => {
        try {
          this.store.renewEffectLease(
            effect.id,
            this.workerId,
            new Date(this.now().getTime() + this.leaseMs).toISOString(),
          );
        } catch {
          // lease renewal is best-effort; the claim will be reclaimed on expiry
        }
      }, this.heartbeatMs);
      try {
        const result = await handler(effect);
        clearInterval(heartbeat);
        const settledResult = result ?? undefined;
        this.store.completeEffect(effect.id, this.now().toISOString(), settledResult);
        this.onEffectSettled?.(effect, { status: "done", result: settledResult });
        this.store.appendEvent({
          id: `effect-${effect.id}-done`,
          type: "effect.completed",
          aggregateType: "turn",
          aggregateId: effect.aggregateId,
          payload: { effectId: effect.id, kind: effect.kind },
          createdAt: this.now().toISOString(),
        });
        emit({
          component: "orchestration",
          event: "effect.completed",
          ok: true,
          durationMs: this.now().getTime() - new Date(effect.createdAt).getTime(),
          data: { effectId: effect.id, kind: effect.kind },
        });
        processed++;
      } catch (err) {
        clearInterval(heartbeat);
        const message = err instanceof Error ? err.message : String(err);
        const status = this.fail(effect, message);
        if (status === "failed") {
          this.onEffectSettled?.(effect, { status: "failed", error: message });
        }
        failed++;
      }
    }
    return { processed, failed };
  }

  private fail(effect: OutboxEffect, message: string): OutboxEffect["status"] {
    const now = this.now();
    const attempts = effect.attempts + 1;
    const backoff = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * Math.pow(2, Math.max(0, attempts - 1)),
    );
    const nextAvailable = new Date(now.getTime() + backoff).toISOString();
    const status = this.store.failEffect(
      effect.id,
      now.toISOString(),
      message,
      nextAvailable,
      this.maxAttempts,
    );
    this.store.appendEvent({
      id: `effect-${effect.id}-failed-${attempts}`,
      type: "effect.failed",
      aggregateType: "turn",
      aggregateId: effect.aggregateId,
      payload: { effectId: effect.id, kind: effect.kind, error: message.slice(0, 500), status },
      createdAt: now.toISOString(),
    });
    emit({
      component: "orchestration",
      event: "effect.failed",
      ok: false,
      code: status,
      data: { effectId: effect.id, kind: effect.kind, attempts },
    });
    return status;
  }
}
