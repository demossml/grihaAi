/**
 * Group Runtime Contract — единый конвейер входящего сообщения (R-GR-1…R-GR-6).
 *
 * prepareGroupTurn — синхронные шаги 2–4 (configured → правила → prefilter),
 * вызывается из каждого branch TelegramBridge перед агентом.
 * processInboundMessage — полная async-версия (ACL → подготовка → STT → агент
 * → ответ) для приватных/групповых путей; юнит-тестируется напрямую.
 *
 * Hard rules enforced in code (prefilter), не через LLM (R-GR-4).
 */
import type { TelegramVisibilityMode, UserRule } from "@griha/shared-types";
import { buildTelegramSessionKey } from "./session-key.js";
import { logTelegramError } from "./telegram-diagnostics.js";
import { formatRulesContext } from "../user-rules/format-rules-context.js";
import type { evaluatePreFilter, RulePreFilterInput } from "../user-rules/prefilter.js";
import { emit } from "@griha/observability";

export interface PrepareTurnInput {
  chatId: string;
  userId: string;
  threadId?: string;
  chatType: string; // private | group | supergroup | channel
  isGroup: boolean;
  isChannel?: boolean;
  text: string;
  botMentioned?: boolean;
  repliedToBot?: boolean;
  startsWithOtherMention?: boolean;
  /** P04: сообщение — фото/image-document (для auto_reply_photos). */
  isPhoto?: boolean;
  /** Диагностика mentions (для gate.allow/block observability). */
  entityMention?: boolean;
  textualMention?: boolean;
  botUsername?: string;
  entityCount?: number;
  fromIsBot?: boolean;
  isService?: boolean;
  groupConfigured?: boolean;
  caption?: string;
  messageId?: number;
  /** V2: visibility mode чата. */
  visibility?: TelegramVisibilityMode;
  /** V2: фактические права бота (из ChatRegistry capabilities). */
  botCanReadAll?: boolean;
  botIsAdmin?: boolean;
}

export interface PrepareTurnResult {
  process: boolean;
  reason?: string;
  /**
   * PROMPT 7: точная причина блокировки для observability (listen_only /
   * require_mention / group-not-configured / bot-ignored / service-ignored /
   * only-from / other-mention / prefilter). Не меняет `reason` (совместимость).
   */
  blockReason?: string;
  /** Архивариус (listen_only): обработать, но не отвечать без @mention. */
  suppressReply: boolean;
  /** Архивариус: сохранить сообщение/медиа в chat_archive. */
  archive: boolean;
  /** Контекст правил чата для агента (R-GR-3) — передаётся каждый ход. */
  rulesContext: string;
}

export interface PrepareTurnDeps {
  isGroupConfigured: (chatId: string) => boolean;
  getHardRules: (chatId: string, threadId?: string) => UserRule[];
  getSoftRules: (chatId: string, threadId?: string) => UserRule[];
  /** Полная форма prefilter (process + suppressReply + archive). */
  evaluate: typeof evaluatePreFilter;
  formatRules: (hard: UserRule[], soft: UserRule[]) => string;
  /**
   * O1: групповой profile-override (§29) — секция профиля чата для
   * rulesContext. Не задана → без секции (1:1).
   */
  profileSection?: (hard: UserRule[], soft: UserRule[]) => string;
  /** S4: сценарий чата (namespace scenarios) для belt listen_only. */
  getScenario?: (chatId: string) => string | undefined;
  /** V2: visibility mode чата (default mentions_only). */
  getVisibility?: (chatId: string) => TelegramVisibilityMode | undefined;
  /** V2: capabilities бота для visibility=shared_group. */
  getBotAccess?: (chatId: string) => { botCanReadAll?: boolean; botIsAdmin?: boolean } | undefined;
}

export interface LastGroupGate {
  at: string;
  process: boolean;
  reason?: string;
  blockReason?: string;
  botMentioned: boolean;
  repliedToBot: boolean;
  visibility?: string;
}

const lastGateByChat = new Map<string, LastGroupGate>();

/** Последний результат prepareGroupTurn для чата — для /diagnose. */
export function getLastGroupGate(chatId: string): LastGroupGate | undefined {
  return lastGateByChat.get(chatId);
}

function recordGroupGate(
  input: PrepareTurnInput,
  result: { process: boolean; reason?: string; blockReason?: string },
  visibility?: string,
): void {
  if (lastGateByChat.size >= 500 && !lastGateByChat.has(input.chatId)) {
    const oldest = lastGateByChat.keys().next().value;
    if (oldest !== undefined) lastGateByChat.delete(oldest);
  }
  lastGateByChat.set(input.chatId, {
    at: new Date().toISOString(),
    process: result.process,
    ...(result.reason !== undefined ? { reason: result.reason } : {}),
    ...(result.blockReason !== undefined ? { blockReason: result.blockReason } : {}),
    botMentioned: input.botMentioned === true,
    repliedToBot: input.repliedToBot === true,
    ...(visibility !== undefined ? { visibility } : {}),
  });
}

function blocked(
  reason: string,
  extra?: { archive?: boolean; suppressReply?: boolean; blockReason?: string },
): PrepareTurnResult {
  return {
    process: false,
    reason,
    blockReason: extra?.blockReason ?? reason,
    suppressReply: extra?.suppressReply ?? false,
    archive: extra?.archive ?? false,
    rulesContext: "",
  };
}

/** Диагностика mentions для gate.allow/block data (без текста пользователя). */
function mentionDiagnostics(input: PrepareTurnInput): Record<string, unknown> {
  return {
    botMentioned: input.botMentioned === true,
    repliedToBot: input.repliedToBot === true,
    entityMention: input.entityMention === true,
    textualMention: input.textualMention === true,
    ...(input.botUsername !== undefined ? { botUsername: input.botUsername } : {}),
    entityCount: input.entityCount ?? 0,
  };
}

export function prepareGroupTurn(input: PrepareTurnInput, deps: PrepareTurnDeps): PrepareTurnResult {
  // 2) R-GR-1: pending (group/supergroup/channel) — нулевой ответ (даже на @mention).
  if ((input.isGroup || input.isChannel === true) && !deps.isGroupConfigured(input.chatId)) {
    emit({
      component: "telegram.gate",
      event: "gate.block",
      chatId: input.chatId,
      userId: input.userId,
      data: { reason: "group-not-configured", ...mentionDiagnostics(input) },
    });
    const notConfigured = blocked("group-not-configured");
    recordGroupGate(input, notConfigured, deps.getVisibility?.(input.chatId));
    return notConfigured;
  }

  // 3) R-GR-3: правила чата загружаются ДО вызова агента.
  const hard = deps.getHardRules(input.chatId, input.threadId);
  const soft = deps.getSoftRules(input.chatId, input.threadId);
  const baseContext = deps.formatRules(hard, soft);
  // O1: групповой profile-override — persona-секция профиля чата (за флагом).
  const profileSection = deps.profileSection ? deps.profileSection(hard, soft) : "";
  const rulesContext =
    profileSection.length > 0 ? `${baseContext}\n${profileSection}` : baseContext;

  // 4) R-GR-4: hard-правила — в коде (prefilter), не через LLM.
  // S4: scenario "secretary" → belt listen_only (даже если правила пустые).
  const scenario = deps.getScenario?.(input.chatId);
  const visibility = input.visibility ?? deps.getVisibility?.(input.chatId);
  const botAccess = deps.getBotAccess?.(input.chatId);
  const prefilterInput: RulePreFilterInput = {
    chatId: input.chatId,
    fromUserId: input.userId,
    text: input.text,
    isGroup: input.isGroup,
    isChannel: input.isChannel,
    groupConfigured: input.isGroup || input.isChannel === true ? true : undefined,
    botMentioned: input.botMentioned,
    repliedToBot: input.repliedToBot,
    startsWithOtherMention: input.startsWithOtherMention,
    threadId: input.threadId,
    isPhoto: input.isPhoto,
    fromIsBot: input.fromIsBot,
    isService: input.isService,
    listenOnly: scenario === "secretary",
    ...(visibility ? { visibility } : {}),
    ...(input.botCanReadAll !== undefined
      ? { botCanReadAll: input.botCanReadAll }
      : botAccess?.botCanReadAll !== undefined
        ? { botCanReadAll: botAccess.botCanReadAll }
        : {}),
    ...(input.botIsAdmin !== undefined
      ? { botIsAdmin: input.botIsAdmin }
      : botAccess?.botIsAdmin !== undefined
        ? { botIsAdmin: botAccess.botIsAdmin }
        : {}),
  };
  const gate = deps.evaluate(hard, prefilterInput);
  if (!gate.process) {
    // A1/L-A3: prefilter запретил агента, но archive/suppressReply НЕ теряются —
    // listener без mention должен тихо архивировать (process:false, archive:true).
    if (scenario === "secretary") {
      // S4 observability: сценарий + операция, без текста пользователя.
      console.log(
        `[group-runtime] scenario=secretary chatId=${input.chatId} ` +
          `process=${gate.process} archive=${gate.archive} suppress=${gate.suppressReply}`,
      );
    }
    emit({
      component: "telegram.gate",
      event: "gate.block",
      chatId: input.chatId,
      userId: input.userId,
      data: {
        reason: gate.reason ?? "prefilter",
        scenario,
        archive: gate.archive === true,
        suppressReply: gate.suppressReply === true,
        ...mentionDiagnostics(input),
      },
    });
    const rejected = blocked("prefilter", {
      archive: gate.archive === true,
      suppressReply: gate.suppressReply === true,
      // PROMPT 7: точная причина из prefilter (для outcome-трассы).
      blockReason: gate.reason ?? "prefilter",
    });
    recordGroupGate(input, rejected, visibility);
    return rejected;
  }

  emit({
    component: "telegram.gate",
    event: "gate.allow",
    chatId: input.chatId,
    userId: input.userId,
    data: {
      scenario: scenario,
      archive: gate.archive === true,
      suppressReply: gate.suppressReply === true,
      ...mentionDiagnostics(input),
    },
  });

  const allowed = {
    process: true,
    suppressReply: gate.suppressReply,
    archive: gate.archive,
    rulesContext,
  };
  recordGroupGate(input, allowed, visibility);
  return allowed;
}

// ── Полный async-конвейер (unit-тестируемая версия спецификации §2) ───────────

export interface PipelineContext extends PrepareTurnInput {
  voiceFileId?: string;
}

export type PipelineResult =
  | { action: "silent"; reason: string }
  | { action: "replied"; reason: string }
  | { action: "handled"; reason: string };

export interface PipelineDeps extends PrepareTurnDeps {
  isAllowed: (userId: string, chatId: string) => Promise<boolean>;
  transcribeVoice?: (fileId: string, meta: { chatId: string; userId: string }) => Promise<string>;
  runAgent: (input: {
    message: string;
    userId: number;
    chatId: string;
    threadId?: string;
    sessionKey: string;
    rulesContext: string;
  }) => Promise<{ text: string }>;
  send: (chatId: number, text: string, extra?: { threadId?: string }) => Promise<void>;
}

export async function processInboundMessage(
  ctx: PipelineContext,
  deps: PipelineDeps,
): Promise<PipelineResult> {
  // 1) ACL.
  if (!(await deps.isAllowed(ctx.userId, ctx.chatId))) {
    return { action: "silent", reason: "acl-denied" };
  }

  const gate = prepareGroupTurn(ctx, deps);
  if (!gate.process) return { action: "silent", reason: gate.reason ?? "prefilter" };

  // 5) Голос → STT → текст (повторный prefilter по распознанному тексту).
  let messageText = ctx.text;
  if (ctx.voiceFileId && deps.transcribeVoice) {
    try {
      messageText = await deps.transcribeVoice(ctx.voiceFileId, {
        chatId: ctx.chatId,
        userId: ctx.userId,
      });
      if (!messageText.trim()) {
        await deps.send(Number(ctx.chatId), "Не удалось распознать голос.", {
          threadId: ctx.threadId,
        });
        return { action: "handled", reason: "stt-empty" };
      }
      const gate2 = prepareGroupTurn({ ...ctx, text: messageText }, deps);
      if (!gate2.process) return { action: "silent", reason: "prefilter-after-stt" };
    } catch (err: unknown) {
      // PROMPT 4: сбой STT — диагностика; ответ пользователю прежний.
      logTelegramError({
        operation: "group_voice_transcribe",
        chatId: ctx.chatId,
        userId: ctx.userId,
        threadId: ctx.threadId,
        error: err,
      });
      await deps.send(Number(ctx.chatId), "Не удалось распознать голос.", {
        threadId: ctx.threadId,
      });
      return { action: "handled", reason: "stt-failed" };
    }
  }

  // 6) Агент с rulesContext на КАЖДЫЙ ход + изолированный sessionKey (R-GR-5/6).
  const sessionKey = buildTelegramSessionKey({
    userId: ctx.userId,
    chatId: ctx.chatId,
    threadId: ctx.threadId,
  });
  const reply = await deps.runAgent({
    message: messageText,
    userId: Number(ctx.userId),
    chatId: ctx.chatId,
    threadId: ctx.threadId,
    sessionKey,
    rulesContext: gate.rulesContext,
  });

  if (gate.suppressReply) return { action: "handled", reason: "archived-silent" };
  await deps.send(Number(ctx.chatId), reply.text, { threadId: ctx.threadId });
  return { action: "replied", reason: "ok" };
}

/** R-GR-8: уведомлять о плохом OCR только при явном policy-флаге чата. */
export function shouldNotifyPoorOcr(
  rules: UserRule[],
  result: { needsReview?: boolean; confidence?: number },
  opts?: { defaultThreshold?: number },
): boolean {
  const threshold = opts?.defaultThreshold ?? 0.4;
  const flag = [...rules].reverse().find((r) => r.key === "notify_poor_ocr")?.value;
  if (flag !== true && flag !== "true") return false;
  const confidence = result.confidence ?? 0;
  if (result.needsReview === true || confidence < threshold) return true;
  return false;
}
