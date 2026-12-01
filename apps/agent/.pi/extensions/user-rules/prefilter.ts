import type { RuleKind, UserRule } from "@griha/shared-types";

/** Input for the Layer-1 pre-filter (no LLM involved). */
export interface RulePreFilterInput {
  chatId: string;
  fromUserId: string;
  text: string;
  /** Группа/супергруппа (require_mention и т.п. применяются только в группах). */
  isGroup?: boolean;
  /** Канал (channel_post): mention невозможен, archive — по policy. */
  isChannel?: boolean;
  /** Сообщение от бота (grammy from.is_bot). */
  fromIsBot?: boolean;
  /** Служебное сообщение (new_chat_members и т.п.). */
  isService?: boolean;
  /** Бот упомянут (mention/text_mention сам на себя). */
  botMentioned?: boolean;
  /** Сообщение — reply на сообщение бота. */
  repliedToBot?: boolean;
  /** Текст начинается с упоминания ДРУГОГО пользователя. */
  startsWithOtherMention?: boolean;
  /** P04: thread id текущей темы (для cleaning_threads). */
  threadId?: string;
  /** P04: сообщение — фото или image-document. */
  isPhoto?: boolean;
  /**
   * R1: false в группе → SILENT (онбординг не завершён). Для private
   * игнорируется (R6). Bridge обязан передавать boolean для group/supergroup.
   */
  groupConfigured?: boolean;
  /**
   * S4: принудительный listen_only (belt) — scenario "secretary" без явного
   * правила listen_only. Ведёт себя как listen_only=true (тихий архив, ответ
   * только на @mention/reply).
   */
  listenOnly?: boolean;
}

/**
 * Heuristic kind detection for new rules (client may override via the tool).
 * Hard rules can be checked without an LLM; soft rules are style/tone only.
 */
export function detectKind(text: string): RuleKind {
  const lower = text.toLowerCase();
  const hardSignals = [
    "только на мои",
    "только мне",
    "только мои сообщения",
    "игнорируй",
    "не отвечай",
    "молч",
    "только от",
    "only my",
    "only me",
    "ignore others",
    "don't reply",
  ];
  if (hardSignals.some((s) => lower.includes(s))) return "hard";
  return "soft";
}

/** True when the rule is an "answer only to me / owner" restriction. */
export function isOnlyOwnerRule(rule: UserRule): boolean {
  const lower = rule.text.toLowerCase();
  return /(только (на )?мои|только мне|только от меня|отвечай только|only my|only me|only reply to me|ignore others|игнорируй других)/i.test(
    lower,
  );
}

/** Текст начинается с @username (не самого бота) — для ignore_if_other_mention. */
export function startsWithMentionOfOtherUser(text: string, botUsername?: string): boolean {
  const match = /^\s*@([A-Za-z0-9_]+)/.exec(text);
  if (!match) return false;
  if (botUsername && match[1].toLowerCase() === botUsername.toLowerCase()) return false;
  return true;
}

/** Последнее (по порядку) значение structured-ключа среди hard rules. */
function hardValue(
  rules: UserRule[],
  key: string,
): string | boolean | number | undefined {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (r.key === key && r.value !== null && r.value !== undefined) return r.value;
  }
  return undefined;
}

function truthy(v: unknown): boolean {
  return v === true || v === "true" || v === 1;
}

/**
 * Structured keys §9 (chat onboarding). Порядок важен; применяется только
 * при наличии structured-правил. Далее — legacy-эвристики по text.
 */
/**
 * Structured keys §9 (chat onboarding). Порядок важен; применяется только
 * при наличии structured-правил. Далее — legacy-эвристики по text.
 * PROMPT 7: вместе с решением возвращается точная причина блокировки.
 */
function evaluateStructuredRules(
  rules: UserRule[],
  input: RulePreFilterInput,
  autoReplyAllowed = false,
): { pass: true } | { pass: false; reason: string } | null {
  const keys = new Set(rules.map((r) => r.key));
  if (keys.size === 0) return null; // structured-правил нет

  const has = (key: string) => keys.has(key);

  if (has("listen_only") && truthy(hardValue(rules, "listen_only"))) {
    return { pass: false, reason: "listen_only" };
  }

  if (has("ignore_bots") && hardValue(rules, "ignore_bots") !== false && input.fromIsBot) {
    return { pass: false, reason: "bot-ignored" };
  }
  if (has("ignore_service") && hardValue(rules, "ignore_service") !== false && input.isService) {
    return { pass: false, reason: "service-ignored" };
  }

  if (has("only_my_messages") && truthy(hardValue(rules, "only_my_messages"))) {
    const onlyId = String(hardValue(rules, "only_my_messages_user_id") ?? "");
    if (!onlyId || String(input.fromUserId) !== onlyId) {
      return { pass: false, reason: "only-from" };
    }
  }

  const requireMention = has("require_mention") && truthy(hardValue(rules, "require_mention"));
  const replyToBot = !has("reply_to_bot") || hardValue(rules, "reply_to_bot") !== false;
  if (input.isGroup && requireMention && !autoReplyAllowed) {
    const mentioned = input.botMentioned === true;
    const isReply = replyToBot && input.repliedToBot === true;
    if (!mentioned && !isReply) return { pass: false, reason: "require_mention" };
  }

  if (input.isGroup && has("ignore_if_other_mention") && truthy(hardValue(rules, "ignore_if_other_mention"))) {
    if (input.startsWithOtherMention === true) {
      return { pass: false, reason: "other-mention" };
    }
  }

  return { pass: true };
}

/**
 * Layer 1: decide whether a message should reach the agent at all.
 * Returns false → stay silent (0 tokens). Pure JS, no LLM.
 *
 * Архивариус (listen_only=true): сообщение ОБРАБАТЫВАЕТСЯ (доходит до агента и
 * архива), но текстовый ответ подавляется без явного @mention — см.
 * `evaluatePreFilter` (полная форма решения «обрабатывать, но не отвечать»).
 */
export function shouldProcessMessage(
  hardRules: UserRule[],
  input: RulePreFilterInput,
): boolean {
  return evaluatePreFilter(hardRules, input).process;
}


/**
 * P04: фото в разрешённой cleaning-теме считается обращённым к боту.
 * Снимает ТОЛЬКО require_mention; listen_only/pending/ACL не обходятся
 * (listen_only обрабатывается раньше и сюда не доходит).
 */
function autoReplyPhotoThread(rules: UserRule[], input: RulePreFilterInput): boolean {
  if (!input.isGroup || input.isPhoto !== true) return false;
  if (!truthy(hardValue(rules, "auto_reply_photos"))) return false;
  const raw = hardValue(rules, "cleaning_threads");
  const text = typeof raw === "string" ? raw : typeof raw === "number" ? String(raw) : "";
  const threads = text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const thread = input.threadId !== undefined ? String(input.threadId) : "";
  return Boolean(thread && threads.includes(thread));
}

/** Полная форма решения Layer-1 (для TelegramBridge). */
export interface PreFilterOutcome {
  /** Пропустить сообщение к обработке (агент/архив). */
  process: boolean;
  /** Подавить текстовый ответ в чат (архивариус без @mention). */
  suppressReply: boolean;
  /** Архивный режим (listen_only): сохранять текст/медиа в chat_archive. */
  archive: boolean;
  /**
   * PROMPT 7: точная причина блокировки (observability) — НЕ влияет на
   * решение: listen_only / require_mention / group-not-configured /
   * bot-ignored / service-ignored / only-from / other-mention.
   */
  reason?: string;
}

function blockedWithReason(reason: string): PreFilterOutcome {
  return { process: false, suppressReply: false, archive: false, reason };
}

export function evaluatePreFilter(
  hardRules: UserRule[],
  input: RulePreFilterInput,
): PreFilterOutcome {
  // R1 / R6: pending (group/supergroup/channel) молчит (0 токенов LLM), даже на @mention.
  if ((input.isGroup || input.isChannel) && input.groupConfigured === false) {
    return blockedWithReason("group-not-configured");
  }
  const isArchiveScope = input.isGroup === true || input.isChannel === true;

  // Structured keys (пресеты) — в первую очередь.
  const keys = new Set(hardRules.map((r) => r.key));
  const has = (key: string) => keys.has(key);

  // ── Архивариус (listen_only): агент НЕ вызывается для ordinary messages (L1); ──
  // фоновая архивация/OCR идёт отдельно (не здесь). Ответ разрешён ТОЛЬКО на
  // @mention или reply боту (спека listen-only OCR).
  const listenOnly =
    input.listenOnly === true || (has("listen_only") && truthy(hardValue(hardRules, "listen_only")));
  if (listenOnly) {
    // Прочие фильтры сохраняются: игнор ботов и сервисных сообщений.
    if (has("ignore_bots") && hardValue(hardRules, "ignore_bots") !== false && input.fromIsBot) {
      return blockedWithReason("bot-ignored");
    }
    if (has("ignore_service") && hardValue(hardRules, "ignore_service") !== false && input.isService) {
      return blockedWithReason("service-ignored");
    }
    if (has("only_my_messages") && truthy(hardValue(hardRules, "only_my_messages"))) {
      const onlyId = String(hardValue(hardRules, "only_my_messages_user_id") ?? "");
      if (!onlyId || String(input.fromUserId) !== onlyId) return blockedWithReason("only-from");
    }
    const mentioned = input.botMentioned === true || input.repliedToBot === true;
    if (!mentioned) {
      // Без обращения: агент заблокирован, фоновая архивация разрешена (archive=true).
      return {
        process: false,
        suppressReply: true,
        archive: isArchiveScope,
        reason: "listen_only",
      };
    }
    return {
      process: true,
      suppressReply: false,
      archive: isArchiveScope,
    };
  }

  const structured = evaluateStructuredRules(
    hardRules,
    input,
    autoReplyPhotoThread(hardRules, input),
  );
  if (structured?.pass === false) return blockedWithReason(structured.reason);

  for (const rule of hardRules) {
    if (isOnlyOwnerRule(rule) && rule.ownerUserId) {
      if (input.fromUserId !== rule.ownerUserId) return blockedWithReason("only-from");
    }
  }
  return { process: true, suppressReply: false, archive: false };
}
