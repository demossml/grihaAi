/**
 * Telegram V2 rollout flags. Default OFF: legacy behavior stays unchanged
 * until the server explicitly opts in.
 */
export function isTelegramV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_V2 === "1";
}

export function isGroupSharedSessionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_GROUP_SHARED === "1";
}

/** Native Telegram UX (drafts/rich/ephemeral); default OFF. */
export function isTelegramNativeUxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_NATIVE_UX === "1";
}

/** Group memory/decision ledger (Stage 4); default OFF. */
export function isGroupMemoryV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_GROUP_MEMORY_V2 === "1";
}

/** Moderation review queue (Stage 7); default OFF (dry-run previews only). */
export function isTelegramModerationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_MODERATION === "1";
}

/** Group insights/analytics tools (Stage 7); default OFF. */
export function isTelegramInsightsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_INSIGHTS === "1";
}

/** Handoff/escalation queue (Stage 7); default OFF. */
export function isTelegramHandoffEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_HANDOFF === "1";
}

/** Telegram Business Mode updates (Stage 8); default OFF. */
export function isTelegramBusinessModeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_BUSINESS_MODE === "1";
}

/** Telegram Guest Mode replies (Stage 8); default OFF. */
export function isTelegramGuestModeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_GUEST_MODE === "1";
}

/** Telegram Communities events (Stage 8); default OFF. */
export function isTelegramCommunitiesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_COMMUNITIES === "1";
}

/** Managed/white-label bots (Stage 8); default OFF. */
export function isTelegramManagedBotsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TELEGRAM_MANAGED_BOTS === "1";
}
