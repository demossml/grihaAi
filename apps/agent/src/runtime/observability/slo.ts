/**
 * Lightweight SLO evaluator for operational rollouts.
 * Pure function over observed turn/effect metrics; no I/O.
 */
export interface SloObservation {
  turnLatencyMs: number[];
  failures: number;
  totalTurns: number;
  queueLagMs: number[];
  effectRetries: number;
  deadLetters: number;
  wsReconnects: number;
}

export interface SloTargets {
  maxP95TurnMs: number;
  maxFailureRate: number;
  maxQueueLagMs: number;
  maxDeadLetters: number;
}

export interface SloSummary {
  ok: boolean;
  metrics: {
    p95TurnMs: number;
    failureRate: number;
    p95QueueLagMs: number;
    effectRetries: number;
    deadLetters: number;
    wsReconnects: number;
  };
  violations: string[];
}

export const DEFAULT_SLO_TARGETS: SloTargets = {
  maxP95TurnMs: 15_000,
  maxFailureRate: 0.05,
  maxQueueLagMs: 5_000,
  maxDeadLetters: 0,
};

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function evaluateSlo(
  observation: SloObservation,
  targets: SloTargets = DEFAULT_SLO_TARGETS,
): SloSummary {
  const p95TurnMs = percentile(observation.turnLatencyMs, 95);
  const p95QueueLagMs = percentile(observation.queueLagMs, 95);
  const failureRate =
    observation.totalTurns > 0 ? observation.failures / observation.totalTurns : 0;
  const violations: string[] = [];
  if (p95TurnMs > targets.maxP95TurnMs) {
    violations.push(`p95 turn latency ${p95TurnMs}ms > ${targets.maxP95TurnMs}ms`);
  }
  if (failureRate > targets.maxFailureRate) {
    violations.push(`failure rate ${failureRate.toFixed(3)} > ${targets.maxFailureRate}`);
  }
  if (p95QueueLagMs > targets.maxQueueLagMs) {
    violations.push(`p95 queue lag ${p95QueueLagMs}ms > ${targets.maxQueueLagMs}ms`);
  }
  if (observation.deadLetters > targets.maxDeadLetters) {
    violations.push(`dead letters ${observation.deadLetters} > ${targets.maxDeadLetters}`);
  }
  return {
    ok: violations.length === 0,
    metrics: {
      p95TurnMs,
      failureRate,
      p95QueueLagMs,
      effectRetries: observation.effectRetries,
      deadLetters: observation.deadLetters,
      wsReconnects: observation.wsReconnects,
    },
    violations,
  };
}
