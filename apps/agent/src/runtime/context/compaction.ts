/**
 * Phase 3 — compaction decision.
 * Uses the shared policy from @griha/secretary-core so PWA and Telegram
 * apply the same 50%/85% thresholds and cooldown semantics.
 */
import {
  DEFAULT_COMPACTION_POLICY,
  shouldCompactContext,
  type CompactionDecision,
  type CompactionLevel,
  type CompactionPolicy,
} from "@griha/secretary-core";

export type { CompactionDecision, CompactionLevel, CompactionPolicy };
export { DEFAULT_COMPACTION_POLICY };

export interface UsageState {
  usedTokens: number;
  budgetTokens: number;
  turnCount: number;
}

export function shouldCompress(
  state: UsageState,
  nowMs: number,
  lastCompactionAtMs: number | undefined,
  policy: CompactionPolicy = DEFAULT_COMPACTION_POLICY,
): CompactionDecision {
  return shouldCompactContext(state, nowMs, lastCompactionAtMs, policy);
}
