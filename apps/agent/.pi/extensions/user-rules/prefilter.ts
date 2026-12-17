import type { UserRule } from "@griha/shared-types";
import type { TelegramVisibilityMode } from "@griha/shared-types";
import { evaluateRulesForTurn } from "../../../src/services/policy/ChatPolicyEngine.js";

export {
  detectKind,
  isOnlyOwnerRule,
  startsWithMentionOfOtherUser,
} from "../../../src/services/policy/rule-utils.js";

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
  /** R1: false в группе → SILENT (онбординг не завершён). private — undefined. */
  groupConfigured?: boolean;
  /** S4: принудительный listen_only (belt) — scenario "secretary". */
  listenOnly?: boolean;
  /** V2: эффективный режим видимости чата. */
  visibility?: TelegramVisibilityMode;
  /** V2: фактические права бота (для visibility=shared_group). */
  botCanReadAll?: boolean;
  botIsAdmin?: boolean;
}

/** Полная форма решения Layer-1 (для TelegramBridge). */
export interface PreFilterOutcome {
  /** Пропустить сообщение к обработке (агент/архив). */
  process: boolean;
  /** Подавить текстовый ответ в чат (архивариус без @mention). */
  suppressReply: boolean;
  /** Архивный режим (listen_only): сохранять текст/медиа в chat_archive. */
  archive: boolean;
  /** Точная причина блокировки (observability). */
  reason?: string;
}

/**
 * Layer 1: decide whether a message should reach the agent at all.
 * Thin adapter over the single ChatPolicyEngine.
 */
export function shouldProcessMessage(
  hardRules: UserRule[],
  input: RulePreFilterInput,
): boolean {
  return evaluatePreFilter(hardRules, input).process;
}

export function evaluatePreFilter(
  hardRules: UserRule[],
  input: RulePreFilterInput,
): PreFilterOutcome {
  return evaluateRulesForTurn(hardRules, input, {
    visibility: input.visibility,
    listenOnly: input.listenOnly,
  });
}
