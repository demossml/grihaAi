/**
 * Delegation limits are owned by @griha/secretary-core so the PWA worker and
 * Telegram multi-agent runtime share one contract.
 */
export {
  DEFAULT_DELEGATION_LIMITS,
  DelegationGuard,
  MAX_DELEGATION_PROMPT_CHARS,
  type DelegationLimits,
  type GuardDecision,
  type GuardState,
} from "@griha/secretary-core";
