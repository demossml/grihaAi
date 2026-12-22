/**
 * Shared delegation contract for both runtime adapters (PWA TurnWorker and
 * Telegram pi multi-agent). One definition of limits/guard prevents the two
 * channels from diverging on depth, timeout, token budget or worker count.
 */
export interface DelegationLimits {
  /** Maximum recursion depth (subagent -> subagent). */
  maxDepth: number;
  /** Timeout for one worker, ms. */
  timeoutMs: number;
  /** Token budget for a delegation. */
  budgetTokens: number;
  /** Maximum parallel workers. */
  maxWorkers: number;
}

export const DEFAULT_DELEGATION_LIMITS: DelegationLimits = {
  maxDepth: 3,
  timeoutMs: 120_000,
  budgetTokens: 32_000,
  maxWorkers: 4,
};

/** Hard cap for a single subagent prompt accepted by the shared queue. */
export const MAX_DELEGATION_PROMPT_CHARS = 4000;

export interface GuardState {
  currentDepth: number;
  elapsedMs: number;
  usedTokens: number;
  workerCount: number;
}

export interface GuardDecision {
  allowed: boolean;
  reason: string;
}

export class DelegationGuard {
  constructor(private readonly limits: DelegationLimits = DEFAULT_DELEGATION_LIMITS) {}

  canDelegate(state: GuardState): GuardDecision {
    if (state.currentDepth >= this.limits.maxDepth) {
      return { allowed: false, reason: `depth ${state.currentDepth} >= maxDepth ${this.limits.maxDepth} — recursion protection` };
    }
    if (state.elapsedMs >= this.limits.timeoutMs) {
      return { allowed: false, reason: `timeout exceeded: ${state.elapsedMs}ms` };
    }
    if (state.usedTokens >= this.limits.budgetTokens) {
      return { allowed: false, reason: `budget exceeded: ${state.usedTokens} tokens` };
    }
    if (state.workerCount >= this.limits.maxWorkers) {
      return { allowed: false, reason: `maxWorkers ${this.limits.maxWorkers} reached` };
    }
    return { allowed: true, reason: "ok" };
  }

  remainingTimeout(state: GuardState): number {
    return Math.max(0, this.limits.timeoutMs - state.elapsedMs);
  }

  remainingBudget(state: GuardState): number {
    return Math.max(0, this.limits.budgetTokens - state.usedTokens);
  }
}
