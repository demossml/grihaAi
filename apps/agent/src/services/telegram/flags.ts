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
