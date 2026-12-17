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
