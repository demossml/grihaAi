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

/** HTML widgets (Bot API 10.4); default OFF. */
export function isTelegramWidgetsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_WIDGETS === "1";
}

/** Rich messages v2 (rich HTML/blocks/buttons); default OFF. */
export function isTelegramRichV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_RICH_V2 === "1";
}

/** Native draft stop generation; default OFF. */
export function isTelegramStreamStopEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_STREAM_STOP === "1";
}

/** Ephemeral 10.3+ parameters/callback replies; default OFF. */
export function isTelegramEphemeralV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_EPHEMERAL_V2 === "1";
}

/** Owner-only setMySettings / topics / invite commands; default OFF. */
export function isTelegramSettingsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_SETTINGS === "1";
}

/** Polls 2.0; default OFF. */
export function isTelegramPollsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_POLLS === "1";
}

/** Live Business Mode replies; default OFF. */
export function isTelegramBusinessLiveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_BUSINESS_LIVE === "1";
}

/** Live Guest Mode agent replies; default OFF. */
export function isTelegramGuestLiveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_GUEST_LIVE === "1";
}

/** Community-scoped memory/digest; default OFF. */
export function isTelegramCommunitiesLiveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_COMMUNITIES_LIVE === "1";
}

/** Managed bot runtime pool; default OFF. */
export function isTelegramManagedLiveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_MANAGED_LIVE === "1";
}

/** Native extras (reactions cleanup, live photo); default OFF. */
export function isTelegramExtraNativeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GRIHA_TG_EXTRA_NATIVE === "1";
}
