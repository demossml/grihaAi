/**
 * Platform 2027, волна 1: реестр активных шагов turn для мгновенной отмены.
 * Воркер регистрирует AbortController текущего шага; cancel-роут зовёт cancel()
 * и будит контроллер немедленно (раньше — опрос store раз в 200 мс).
 */

export type CancelSource = "user" | "timeout" | "shutdown" | "budget";

export type CancelStage = "queued" | "provider_stream" | "tool" | "between_steps" | "unknown";

export interface CancelRequest {
  readonly turnId: string;
  readonly source: CancelSource;
  readonly requestedAt: number;
}

export interface CancelOutcome {
  readonly turnId: string;
  readonly propagated: boolean;
  readonly latencyMs: number;
  readonly stage: CancelStage;
}

interface ActiveStep {
  controller: AbortController;
  stage: CancelStage;
  startedAt: number;
}

export class CancelRegistry {
  private readonly active = new Map<string, ActiveStep>();
  private lateCancels = 0;
  private totalCancels = 0;
  private lastLatencyMs = 0;

  register(turnId: string, controller: AbortController, stage: CancelStage = "queued"): void {
    this.active.set(turnId, { controller, stage, startedAt: Date.now() });
  }

  setStage(turnId: string, stage: CancelStage): void {
    const entry = this.active.get(turnId);
    if (entry) entry.stage = stage;
  }

  unregister(turnId: string): void {
    this.active.delete(turnId);
  }

  has(turnId: string): boolean {
    return this.active.has(turnId);
  }

  /** Отменяет активный шаг. null — шаг уже не активен (поздняя отмена). */
  cancel(turnId: string, source: CancelSource = "user"): CancelOutcome | null {
    const requestedAt = Date.now();
    this.totalCancels += 1;
    const entry = this.active.get(turnId);
    if (!entry) {
      this.lateCancels += 1;
      return null;
    }
    if (!entry.controller.signal.aborted) {
      try {
        entry.controller.abort(new Error(`cancelled:${source}`));
      } catch {
        /* abort не должен ронять вызывающего */
      }
    }
    const latencyMs = Math.max(0, Date.now() - requestedAt);
    this.lastLatencyMs = latencyMs;
    return { turnId, propagated: entry.controller.signal.aborted, latencyMs, stage: entry.stage };
  }

  stats(): { active: number; totalCancels: number; lateCancels: number; lastLatencyMs: number } {
    return { active: this.active.size, totalCancels: this.totalCancels, lateCancels: this.lateCancels, lastLatencyMs: this.lastLatencyMs };
  }
}

/** Процессный реестр (один на воркер-процесс). */
export const cancelRegistry = new CancelRegistry();
