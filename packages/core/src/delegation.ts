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

export interface SubagentLimits {
  /** Maximum provider iterations for one subagent. */
  maxIterations: number;
  /** Maximum tool calls across all iterations. */
  maxToolCalls: number;
  /** Maximum input + output tokens charged to this subagent. */
  maxTokens: number;
  /** Maximum output tokens requested from the provider per iteration. */
  maxOutputTokens: number;
  /** Wall-clock timeout for this subagent. */
  timeoutMs: number;
}

export const DEFAULT_SUBAGENT_LIMITS: SubagentLimits = {
  maxIterations: 3,
  maxToolCalls: 6,
  maxTokens: 12_000,
  maxOutputTokens: 800,
  timeoutMs: 60_000,
};

export interface SubagentUsage {
  iterations: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  elapsedMs: number;
}

export interface SubagentLimitDecision {
  allowed: boolean;
  reason?: string;
}

/**
 * Per-subagent limit manager. One instance belongs to exactly one subagent run
 * and enforces its iteration, tool-call, token and time budgets independently
 * of the parent turn and of sibling subagents.
 */
export class SubagentLimitManager {
  private readonly limits: SubagentLimits;
  private readonly startedAt: number;
  private iterations = 0;
  private toolCalls = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private costUsd = 0;

  constructor(
    limits: Partial<SubagentLimits> = {},
    private readonly now: () => number = () => Date.now(),
  ) {
    this.limits = {
      maxIterations: Math.max(1, Math.floor(limits.maxIterations ?? DEFAULT_SUBAGENT_LIMITS.maxIterations)),
      maxToolCalls: Math.max(0, Math.floor(limits.maxToolCalls ?? DEFAULT_SUBAGENT_LIMITS.maxToolCalls)),
      maxTokens: Math.max(100, Math.floor(limits.maxTokens ?? DEFAULT_SUBAGENT_LIMITS.maxTokens)),
      maxOutputTokens: Math.max(1, Math.floor(limits.maxOutputTokens ?? DEFAULT_SUBAGENT_LIMITS.maxOutputTokens)),
      timeoutMs: Math.max(1000, Math.floor(limits.timeoutMs ?? DEFAULT_SUBAGENT_LIMITS.timeoutMs)),
    };
    this.startedAt = this.now();
  }

  get config(): Readonly<SubagentLimits> {
    return this.limits;
  }

  snapshot(): { limits: SubagentLimits; usage: SubagentUsage; remaining: { iterations: number; toolCalls: number; tokens: number; timeoutMs: number }; stopReason: string | null } {
    const usage = this.usage();
    const stopReason = this.exhaustedReason(usage);
    return {
      limits: { ...this.limits },
      usage,
      remaining: {
        iterations: Math.max(0, this.limits.maxIterations - usage.iterations),
        toolCalls: Math.max(0, this.limits.maxToolCalls - usage.toolCalls),
        tokens: Math.max(0, this.limits.maxTokens - usage.inputTokens - usage.outputTokens),
        timeoutMs: Math.max(0, this.limits.timeoutMs - usage.elapsedMs),
      },
      stopReason,
    };
  }

  beginIteration(): SubagentLimitDecision {
    const reason = this.exhaustedReason(this.usage());
    if (reason) return { allowed: false, reason };
    this.iterations += 1;
    return { allowed: true };
  }

  beginToolCall(toolName: string): SubagentLimitDecision {
    const reason = this.exhaustedReason(this.usage());
    if (reason) return { allowed: false, reason };
    if (this.toolCalls >= this.limits.maxToolCalls) {
      return { allowed: false, reason: "subagent_tool_limit_exceeded" };
    }
    this.toolCalls += 1;
    return { allowed: true };
  }

  recordProviderUsage(usage: { inputTokens?: number; outputTokens?: number; costUsd?: number }): SubagentLimitDecision {
    this.inputTokens += Math.max(0, Math.floor(usage.inputTokens ?? 0));
    this.outputTokens += Math.max(0, Math.floor(usage.outputTokens ?? 0));
    this.costUsd += Math.max(0, Number(usage.costUsd ?? 0));
    const reason = this.exhaustedReason(this.usage());
    return reason ? { allowed: false, reason } : { allowed: true };
  }

  remainingTimeoutMs(): number {
    return Math.max(0, this.limits.timeoutMs - this.usage().elapsedMs);
  }

  usage(): SubagentUsage {
    return {
      iterations: this.iterations,
      toolCalls: this.toolCalls,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      costUsd: this.costUsd,
      elapsedMs: Math.max(0, this.now() - this.startedAt),
    };
  }

  private exhaustedReason(usage: SubagentUsage): string | null {
    if (usage.elapsedMs >= this.limits.timeoutMs) return "subagent_timeout";
    if (usage.inputTokens + usage.outputTokens >= this.limits.maxTokens) return "subagent_token_budget_exceeded";
    if (usage.iterations >= this.limits.maxIterations) return "subagent_iteration_limit_exceeded";
    return null;
  }
}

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
