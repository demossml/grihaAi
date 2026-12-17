/**
 * Single deterministic policy engine for Telegram groups/channels.
 *
 * `rulesToEffectivePolicy` converts SQLite rules (preset keys + legacy
 * heuristics) into a typed policy. `evaluatePolicy` is the only evaluator used
 * by both the legacy prefilter adapter and ChatPolicyStore callers.
 */
import type {
  TelegramPolicyDecision,
  TelegramPolicyInput,
  TelegramPolicySnapshot,
  TelegramResponseMode,
  TelegramVisibilityMode,
  UserRule,
} from "@griha/shared-types";
import {
  isOnlyOwnerRule,
  lastRuleValue,
  toPositiveNumber,
  truthy,
} from "./rule-utils.js";

export interface PolicyOverrides {
  visibility?: TelegramVisibilityMode;
  /** `secretary` scenario belt: listen-only even without explicit rule. */
  listenOnly?: boolean;
  /** Explicit ChatPolicy from chat_policy.sqlite. */
  explicit?: TelegramPolicySnapshot;
  autoReplyAllowed?: boolean;
}

export interface RulesPreFilterOutcome {
  process: boolean;
  suppressReply: boolean;
  archive: boolean;
  reason?: string;
}

function inlineBotPolicy(
  rules: UserRule[],
): Omit<TelegramPolicySnapshot, "visibility"> {
  const listenOnly = truthy(lastRuleValue(rules, "listen_only"));
  const requireMention = truthy(lastRuleValue(rules, "require_mention"));
  const replyToBot = lastRuleValue(rules, "reply_to_bot") !== false;
  const archiveMedia = truthy(lastRuleValue(rules, "archive_media"));
  const ocrIngest = truthy(lastRuleValue(rules, "archive_ocr_ingest"));
  const ignoreBots = lastRuleValue(rules, "ignore_bots") !== false;
  const ignoreService = lastRuleValue(rules, "ignore_service") !== false;
  const ignoreIfOtherMention = truthy(lastRuleValue(rules, "ignore_if_other_mention"));
  const onlyMy = truthy(lastRuleValue(rules, "only_my_messages"));
  const onlyMyUserId = String(lastRuleValue(rules, "only_my_messages_user_id") ?? "");

  const mode: TelegramResponseMode = listenOnly
    ? "mention_or_reply"
    : requireMention
      ? replyToBot
        ? "mention_or_reply"
        : "mention"
      : "always";

  const legacyOwner = [...rules].reverse().find((r) => isOnlyOwnerRule(r) && r.ownerUserId);

  return {
    response: {
      mode,
      allowedUserIds: onlyMy && onlyMyUserId ? [onlyMyUserId] : undefined,
    },
    archive: {
      text: listenOnly,
      photo: listenOnly || archiveMedia,
      document: listenOnly || archiveMedia,
      voice: listenOnly || archiveMedia,
    },
    processing: {
      photoOcr: listenOnly || ocrIngest,
      documentOcr: listenOnly || ocrIngest,
      voiceStt: listenOnly || archiveMedia,
      maxOcrPerHour: toPositiveNumber(lastRuleValue(rules, "ocr_max_per_hour")),
      minFileSizeBytes: toPositiveNumber(lastRuleValue(rules, "ocr_min_bytes")),
      maxFileSizeBytes: toPositiveNumber(lastRuleValue(rules, "ocr_max_bytes")),
      skipIfNoDocumentHint: truthy(lastRuleValue(rules, "ocr_skip_no_hint")),
    },
    agent: { enabled: true },
    inbound: {
      ignoreBots,
      ignoreService,
      ignoreIfOtherMention,
      onlyFromUserIds:
        onlyMy && onlyMyUserId
          ? [onlyMyUserId]
          : legacyOwner?.ownerUserId
            ? [legacyOwner.ownerUserId]
            : undefined,
    },
  };
}

/** Convert rules to a typed effective policy. */
export function rulesToEffectivePolicy(
  rules: UserRule[] = [],
  overrides: PolicyOverrides = {},
): TelegramPolicySnapshot {
  if (overrides.explicit) {
    return {
      ...overrides.explicit,
      visibility: overrides.visibility ?? overrides.explicit.visibility ?? "mentions_only",
    };
  }
  const base = inlineBotPolicy(rules);
  if (overrides.listenOnly) {
    return {
      ...base,
      response: { ...base.response, mode: "mention_or_reply" },
      archive: { text: true, photo: true, document: true, voice: true },
      processing: { ...base.processing, photoOcr: true, documentOcr: true, voiceStt: true },
      visibility: overrides.visibility ?? "mentions_only",
    };
  }
  return {
    ...base,
    visibility: overrides.visibility ?? "mentions_only",
  };
}

/** True when photo in cleaning thread overrides require_mention. */
export function isAutoReplyPhotoAllowed(rules: UserRule[], input: TelegramPolicyInput): boolean {
  if (!input.isGroup || input.isPhoto !== true) return false;
  if (!truthy(lastRuleValue(rules, "auto_reply_photos"))) return false;
  const raw = lastRuleValue(rules, "cleaning_threads");
  const text = typeof raw === "string" ? raw : typeof raw === "number" ? String(raw) : "";
  const threads = text.split(",").map((s) => s.trim()).filter(Boolean);
  const thread = input.threadId !== undefined ? String(input.threadId) : "";
  return Boolean(thread && threads.includes(thread));
}

function blockedDecision(
  visibility: TelegramVisibilityMode,
  reason: string,
  blockReason = reason,
): TelegramPolicyDecision {
  return {
    process: false,
    suppressReply: false,
    archive: false,
    processMedia: false,
    invokeAgent: false,
    reply: false,
    reason,
    blockReason,
    visibility,
  };
}

/**
 * Evaluate an effective policy. This is the single source of truth for
 * archive/media/agent/reply decisions.
 */
export function evaluatePolicy(
  policy: TelegramPolicySnapshot,
  input: TelegramPolicyInput,
  opts: { autoReplyAllowed?: boolean } = {},
): TelegramPolicyDecision {
  const visibility = policy.visibility ?? "mentions_only";
  const isManaged = input.isGroup === true || input.isChannel === true;

  if (isManaged && input.groupConfigured === false) {
    return blockedDecision(visibility, "chat-not-configured", "group-not-configured");
  }

  if (visibility === "shared_group" && isManaged) {
    const canRead = input.botCanReadAll === true || input.botIsAdmin === true;
    // When capability flags are unknown (undefined) preserve legacy behavior.
    const known = input.botCanReadAll !== undefined || input.botIsAdmin !== undefined;
    if (known && !canRead) {
      return blockedDecision(visibility, "visibility-needs-admin");
    }
  }

  const inbound = policy.inbound ?? {};
  if (inbound.ignoreBots && input.fromIsBot) {
    return blockedDecision(visibility, "bot-ignored");
  }
  if (inbound.ignoreService && input.isService) {
    return blockedDecision(visibility, "service-ignored");
  }
  if (inbound.ignoreIfOtherMention && isManaged && input.startsWithOtherMention) {
    return blockedDecision(visibility, "other-mention");
  }
  if (inbound.onlyFromUserIds?.length && !inbound.onlyFromUserIds.includes(input.fromUserId)) {
    return blockedDecision(visibility, "only-from");
  }

  const kind = input.contentKind ?? "text";
  const archiveKind =
    kind === "photo"
      ? policy.archive.photo
      : kind === "document"
        ? policy.archive.document
        : kind === "voice"
          ? policy.archive.voice
          : policy.archive.text;
  const processKind =
    kind === "photo"
      ? policy.processing.photoOcr
      : kind === "document"
        ? policy.processing.documentOcr
        : kind === "voice"
          ? policy.processing.voiceStt
          : false;

  const mode = policy.response.mode;
  const modeOk =
    mode === "always" ||
    (mode === "mention" && (input.botMentioned === true || opts.autoReplyAllowed === true)) ||
    (mode === "reply" && input.repliedToBot === true) ||
    (mode === "mention_or_reply" &&
      (input.botMentioned === true ||
        input.repliedToBot === true ||
        opts.autoReplyAllowed === true));

  const hasUser = input.fromUserId !== "" && input.fromUserId !== undefined;
  const archiveOnly = visibility === "archive_only" && isManaged;
  const invokeAgent =
    policy.agent.enabled === true && !archiveOnly && modeOk && hasUser;
  const archive = archiveOnly || archiveKind === true;
  const processMedia = archive || processKind === true || invokeAgent;

  let blockReason: string | undefined;
  if (!invokeAgent) {
    if (modeOk && policy.agent.enabled === false) blockReason = "agent-disabled";
    else if (!hasUser) blockReason = "channel-no-user";
    else if (mode === "mention" || mode === "mention_or_reply") {
      blockReason = opts.autoReplyAllowed === true ? "policy-blocked" : "require_mention";
    } else blockReason = "policy-blocked";
  }

  return {
    process: invokeAgent,
    suppressReply: archive && !invokeAgent,
    archive,
    processMedia,
    invokeAgent,
    reply: invokeAgent,
    reason: invokeAgent
      ? "agent"
      : archive
        ? "archived-silent"
        : "policy-blocked",
    blockReason,
    visibility,
  };
}

/**
 * Rules-based turn gate (legacy prefilter semantics, same evaluator).
 * Preserves existing blockReason strings used by observability/tests.
 */
export function evaluateRulesForTurn(
  rules: UserRule[],
  input: TelegramPolicyInput,
  overrides: PolicyOverrides = {},
): RulesPreFilterOutcome {
  const isManaged = input.isGroup === true || input.isChannel === true;
  if (isManaged && input.groupConfigured === false) {
    return { process: false, suppressReply: false, archive: false, reason: "group-not-configured" };
  }
  const listenOnly = overrides.listenOnly === true ||
    truthy(lastRuleValue(rules, "listen_only"));
  // Legacy prefilter: only_my_messages without a user id blocks everyone.
  if (
    truthy(lastRuleValue(rules, "only_my_messages")) &&
    !String(lastRuleValue(rules, "only_my_messages_user_id") ?? "").trim()
  ) {
    return { process: false, suppressReply: false, archive: false, reason: "only-from" };
  }
  const rawPolicy = rulesToEffectivePolicy(rules, overrides);
  let hasIgnoreBots = false;
  let hasIgnoreService = false;
  let hasIgnoreOtherMention = false;
  for (const rule of rules) {
    if (rule.key === "ignore_bots") hasIgnoreBots = true;
    else if (rule.key === "ignore_service") hasIgnoreService = true;
    else if (rule.key === "ignore_if_other_mention") hasIgnoreOtherMention = true;
  }
  const policy: TelegramPolicySnapshot = {
    ...rawPolicy,
    inbound: {
      ...rawPolicy.inbound,
      // Legacy prefilter applies these flags only when the key is present.
      ignoreBots: hasIgnoreBots ? rawPolicy.inbound?.ignoreBots : false,
      ignoreService: hasIgnoreService ? rawPolicy.inbound?.ignoreService : false,
      ignoreIfOtherMention: hasIgnoreOtherMention
        ? rawPolicy.inbound?.ignoreIfOtherMention
        : false,
    },
  };
  // Legacy prefilter applies mention gates only to groups/channels. Keep
  // private-chat behavior unchanged unless listen_only was explicitly forced.
  const policyForEval =
    !isManaged &&
    !listenOnly &&
    (policy.response.mode === "mention" || policy.response.mode === "mention_or_reply")
      ? { ...policy, response: { ...policy.response, mode: "always" as const } }
      : policy;
  const autoReplyAllowed = listenOnly
    ? false
    : (overrides.autoReplyAllowed ?? isAutoReplyPhotoAllowed(rules, input));
  const decision = evaluatePolicy(policyForEval, input, {
    autoReplyAllowed,
  });

  const archive = isManaged && (decision.archive || listenOnly || policy.visibility === "archive_only");
  const suppressReply = archive && !decision.invokeAgent;

  if (decision.invokeAgent) {
    return { process: true, suppressReply: false, archive };
  }

  let reason = decision.blockReason ?? "policy-blocked";
  if (listenOnly && !decision.blockReason) reason = "listen_only";
  if (decision.blockReason === "require_mention") {
    reason = listenOnly ? "listen_only" : "require_mention";
  }
  if (decision.blockReason === "group-not-configured") reason = "group-not-configured";

  return { process: false, suppressReply, archive, reason };
}

export function rulesToChatPolicySnapshot(
  rules: UserRule[],
): Omit<TelegramPolicySnapshot, "visibility"> {
  return inlineBotPolicy(rules);
}
