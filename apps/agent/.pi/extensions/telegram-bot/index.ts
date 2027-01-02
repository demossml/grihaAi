import { Bot, InputFile } from "grammy";
import os from "node:os";
import path from "node:path";
import { buildBotOptions, resolveProxyUrl } from "./proxy.js";
import {
  sharedTelegramFetcher,
  startPeriodicIpRefresh,
} from "./telegram-network.js";
import {
  archiveFromTelegram,
  getChatArchiveService,
  getDocumentsRepository,
  getListenerMediaPipeline,
  processMediaRetryJob,
  setExpenseBriefNotifier,
} from "../../../src/services/documents/index.js";
import { TelegramUpdateDedup } from "../../../src/services/documents/update-dedup.js";
import { setCronDeliveryNotifier, notifierArgs } from "../cron/delivery-wiring.js";
import {
  MediaRetryQueue,
  isTransientMediaError,
  startMediaRetryWorker,
  type MediaRetryJob,
} from "../../../src/services/documents/media-retry.js";
import { getOcrRateLimiter } from "../../../src/services/documents/ocr-limiter.js";
import { runExpenseReportDispatch } from "../../../src/services/documents/expense-report-dispatch.js";
import { getOrchestrationService, isOrchestrationEnabled } from "../../../src/runtime/orchestration/index.js";
import type { ListenerMediaResult } from "../../../src/services/documents/ListenerMediaPipeline.js";
import { downloadTelegramFileToDisk } from "../../../src/utils/telegram/telegram-files.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type GrishaAgent, type ProcessMediaResult, type TgMessage } from "./TelegramBridge.js";
import {
  DEFAULT_TELEGRAM_COMMANDS,
  TelegramBotController,
  type TelegramBotFactory,
} from "./TelegramBotController.js";
import { TelegramSessionPool } from "./TelegramSessionPool.js";
import { getConfigDir, loadConfig, saveConfig } from "@griha/config";
import { evaluatePreFilter } from "../user-rules/prefilter.js";
import { formatRulesContext } from "../user-rules/format-rules-context.js";
import { getLastGroupGate, prepareGroupTurn, shouldNotifyPoorOcr } from "./group-runtime.js";
import { buildGroupProfileSection } from "./group-profile.js";
import { makeGuardedRulesHandler } from "./rules-auth.js";
import { incMetric, getTelegramMetrics } from "./metrics.js";
import { getTelegramPinApi } from "./pin-bridge.js";
import { getUserRulesService } from "../user-rules/UserRulesService.js";
import { recordChatPolicyFromRules, rulesToChatPolicy } from "../user-rules/chat-policy.js";
import { buildExtractionPrompt } from "../chat-setup/policy-extraction.js";
import { createHttpLearningLlm } from "../../../src/utils/learning/http-learning.js";
import { telegramRulesHandler } from "../user-rules/index.js";
import { applyApprovalDecision, listPendingApprovalRequests } from "../approval-gate/index.js";
import { getUsersService, resolveOwnerId } from "../../../src/services/UsersService.js";
import { mirrorTelegramMessageToRoom } from "../../../src/services/telegram/RoomMirrorClient.js";
import { SystemUpdateService } from "../../../src/services/update/SystemUpdateService.js";
import { defaultUpdateSnapshot } from "../../../src/services/update/snapshot.js";
import { isOwnerUserId } from "../../../src/services/update/owner.js";
import { formatExpenseBrief } from "../../../src/services/documents/groupHistoryTools.js";
import { handleUsersCommand } from "../../../src/services/users-command.js";
import {
  buildPwaAppUrl,
  handleTelegramInviteCommand,
  handleTelegramJoinCommand,
  type TelegramInviteDeps,
} from "../../../src/services/telegram/TelegramInviteService.js";
import {
  getChatSetupService,
} from "../chat-setup/ChatSetupService.js";
import {
  handleSetupCallback,
  isRemovalStatus,
  onChatMemberAdded,
  onChatMemberRemoved,
  runSetupCommand,
  tryHandleCustomText,
} from "../chat-setup/handlers.js";
import { handleGroupCallback, runGroupsCommand } from "../chat-setup/groups.js";
import { presetRulesWithActor, presetMarkerKey, type PresetId } from "../chat-setup/RulePresets.js";
import { mapChatMemberStatus } from "./chat-auth.js";
import { getTelegramUsageLedger } from "../../../src/runtime/providers/telegram-usage.js";
import { setTelegramFileAclCheck } from "./file-send-bridge.js";
import { setTelegramWidgetRawCall } from "./widget-send-bridge.js";
import { telegramInlineKeyboard } from "../../../src/utils/telegram/session-files.js";
import {
  buildMiniAppButton,
  buildMiniAppDirectUrl,
  buildMiniAppTelegramLink,
  miniAppNotConfiguredMessage,
  resolveTelegramMiniAppConfig,
} from "../../../src/services/telegram/TelegramMiniAppService.js";
import { getLastTelegramWidgetBlocked } from "../../../src/services/telegram/TelegramWidgetService.js";
import { transcribeVoice } from "@griha/stt";
import { logTelegramError } from "./telegram-diagnostics.js";
import { emit } from "@griha/observability";
import { getGroupReminderService } from "../../../src/services/reminders/GroupReminderService.js";
import { getGroupMemoryService } from "../../../src/services/memory/GroupMemoryService.js";
import { getCleaningService } from "../../../src/services/cleaning/service.js";
import { setCleaningNotifier } from "../../../src/services/cleaning/notify.js";
import { getWorkspaceService } from "../../../src/services/workspace/WorkspaceService.js";
import { getTopicPolicyService } from "../../../src/services/workspace/TopicPolicyService.js";
import { handleCleaningCallback } from "../../../src/services/cleaning/callback.js";
import { detectExplicitReminder } from "../../../src/services/reminders/detect-reminder.js";
import { shouldUseCleaningMode } from "../../../src/services/cleaning/mode.js";
import { isAutoRemindersEnabled } from "../user-rules/auto-reminders.js";
import { getGroupParticipantService } from "../../../src/services/secretary/participants.js";
import { getChatRegistryService } from "../../../src/services/telegram/ChatRegistryService.js";
import { applyTaskAction, openSecretaryStore, createKernelStoreAdapters } from "@griha/secretary-data";
import { ApprovalService } from "@griha/agent-kernel";
import { GroupDiscoveryService } from "../../../src/services/telegram/GroupDiscoveryService.js";
import { OnboardingService } from "../../../src/services/telegram/OnboardingService.js";
import { migrateChatIdInLegacyStores } from "../../../src/services/telegram/migrations.js";
import {
  isGroupMemoryV2Enabled,
  isGroupSharedSessionEnabled,
  isTelegramBusinessLiveEnabled,
  isTelegramBusinessModeEnabled,
  isTelegramCommunitiesEnabled,
  isTelegramCommunitiesLiveEnabled,
  isTelegramEphemeralV2Enabled,
  isTelegramExtraNativeEnabled,
  isTelegramGuestLiveEnabled,
  isTelegramGuestModeEnabled,
  isTelegramManagedBotsEnabled,
  isTelegramManagedLiveEnabled,
  isTelegramModerationEnabled,
  isTelegramPollsEnabled,
  isTelegramRichV2Enabled,
  isTelegramSettingsEnabled,
  isTelegramStreamStopEnabled,
  isTelegramV2Enabled,
  isTelegramWidgetsEnabled,
} from "../../../src/services/telegram/flags.js";
import { getModerationService } from "../../../src/services/moderation/ModerationService.js";
import {
  getBusinessModeService,
  getCommunitiesService,
  getGuestModeService,
  getManagedBotService,
} from "../../../src/services/telegram/TelegramModesService.js";
import { TelegramApiExt, type TelegramRawCall } from "../../../src/services/telegram/TelegramApiExt.js";
import { TelegramWidgetService, type TelegramWidgetState } from "../../../src/services/telegram/TelegramWidgetService.js";
import {
  TelegramSettingsService,
  runTelegramSettingsCommand,
} from "../../../src/services/telegram/TelegramSettingsService.js";
import { TelegramPollService } from "../../../src/services/telegram/TelegramPollService.js";
import {
  BusinessResponder,
  GuestResponder,
  ManagedBotPool,
  buildCommunityDigest,
} from "../../../src/services/telegram/TelegramModesRuntime.js";
import { authorizeCommand } from "../../../src/services/telegram/CommandRouter.js";
import { TelegramSessionRouter } from "../../../src/services/telegram/SessionRouter.js";
import {
  TelegramCapabilitiesService,
  type TelegramCapabilitiesApi,
} from "../../../src/services/telegram/TelegramCapabilitiesService.js";

// Один раз на процесс: первичное обнаружение IP + периодическое (10 минут).
// Не должно повторяться на каждом реконнекте бота (иначе плодятся таймеры).
startPeriodicIpRefresh(sharedTelegramFetcher);
void sharedTelegramFetcher.refreshIps().catch(() => {});

// self-инфо бота (id/username) — для расчёта mention/reply флагов pre-filter'а.
let botSelf: { id: number; username?: string } | undefined;

/**
 * A2: self-инфо с ретраями (getMe может упасть на нестабильной сети).
 * Вызывается ДО обработки сообщений; env-fallback TELEGRAM_BOT_USERNAME,
 * если API не вернул username.
 */
async function ensureBotSelf(
  api: { getMe(): Promise<{ id: number; username?: string }> },
  maxAttempts = 5,
): Promise<{ id: number; username?: string } | undefined> {
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      const me = await api.getMe();
      const username = me.username ?? process.env.TELEGRAM_BOT_USERNAME;
      console.log(`[telegram-bot] getMe ok: id=${me.id} username=${username ?? ""}`);
      // O3: перед long polling — факт готовности бота (без токена).
      emit({ component: "telegram.bot", event: "polling.started", ok: true, data: { username: username ?? "" } });
      return { id: me.id, username };
    } catch (err: unknown) {
      console.error(
        `[telegram-bot] getMe failed ${i}/${maxAttempts}`,
        err instanceof Error ? err.message : err,
      );
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
  return undefined;
}

/**
 * Adapts the real grammy Bot to the framework-free `TelegramBotLike` surface.
 * Document delivery wraps the path in grammy's `InputFile` (a raw string would
 * be treated as a remote file_id, not a local file).
 *
 * Сеть: по умолчанию Telegram ходит напрямую через кастомную fetch поверх
 * node:https (DoH-обнаружение + мульти-IP sticky + keep-alive) — Telegram из РФ
 * блокируется по отдельным IP, поэтому один прокси с захардкоженным IP ненадёжен.
 * Legacy-путь через HTTPS_PROXY включается только TELEGRAM_USE_PROXY=1.
 */
const realBotFactory: TelegramBotFactory = (token) => {
  const proxyUrl = resolveProxyUrl();
  let bot: Bot;
  if (process.env.TELEGRAM_USE_PROXY === "1" && proxyUrl) {
    console.log("[telegram-bot] using HTTPS proxy for Telegram API (legacy TELEGRAM_USE_PROXY=1)");
    bot = new Bot(token, buildBotOptions(proxyUrl)!);
  } else {
    bot = new Bot(token, {
      // Типы fetch в grammy (node-fetch) и @types/node (undici) несовместимы
      // номинально; сигнатура нашей реализации соответствует им обоим.
      client: { fetch: sharedTelegramFetcher.fetch as never },
    });
  }
  activeBot = bot;
  return {
    on: (filter, handler) => {
      if (filter === "callback_query:data") {
        void bot.on("callback_query:data", (gctx) => {
          const cbq = gctx.callbackQuery;
          void handler({
            id: cbq?.id,
            from: cbq?.from?.id != null ? { id: cbq.from.id } : undefined,
            data: cbq?.data,
            inlineMessageId: cbq?.inline_message_id,
            message: cbq?.message
              ? {
                  chat: cbq.message.chat?.id != null ? { id: cbq.message.chat.id } : undefined,
                  message_id: cbq.message.message_id,
                  text: cbq.message.text,
                }
              : undefined,
            answerCallbackQuery: (text, extra) =>
              gctx.answerCallbackQuery(text !== undefined ? { text, show_alert: extra?.showAlert } : {}),
            editMessageText: (text, extra) =>
              gctx.editMessageText(text, {
                // Исходное сообщение отправлялось как HTML — редактируем в том же режиме.
                parse_mode: "HTML",
                ...(extra?.removeKeyboard ? { reply_markup: { inline_keyboard: [] } } : {}),
              }),
          });
        });
        return;
      }
      void bot.on(filter as never, handler as never);
    },
    use: (middleware) => {
      bot.use(middleware as never);
    },
    start: async () => {
      // A2: self-инфо для mention/reply-флагов — ДО обработки сообщений, с
      // ретраями (getMe на нестабильной сети). username логируется.
      if (!botSelf) {
        botSelf = await ensureBotSelf(bot.api);
      }
      // A4: явный список allowed_updates — не тянем ненужные update-типы.
      return bot.start({
        allowed_updates: [
          "message",
          "edited_message",
          "channel_post",
          "edited_channel_post",
          "callback_query",
          "my_chat_member",
          "chat_join_request",
          "business_connection",
          "business_message",
          "guest_message",
          "widget_query",
          "shared_widget_query",
          "stopped_message_generation",
          "poll_answer",
          "managed_bot",
        ] as never,
      });
    },
    stop: () => bot.stop(),
    api: {
      sendMessage: (chatId, text, extra) =>
        bot.api.sendMessage(chatId, text, {
          ...(extra?.parseMode ? { parse_mode: extra.parseMode } : {}),
          ...(extra?.messageThreadId ? { message_thread_id: extra.messageThreadId } : {}),
          ...(extra?.inlineButtons
            ? { reply_markup: telegramInlineKeyboard(extra.inlineButtons) as never }
            : {}),
        }),
      editMessageText: (chatId, messageId, text, extra) =>
        bot.api.editMessageText(chatId, messageId, text, {
          ...(extra?.parseMode ? { parse_mode: extra.parseMode } : {}),
          ...(extra?.messageThreadId ? { message_thread_id: extra.messageThreadId } : {}),
        }),
      deleteMessage: (chatId, messageId) => bot.api.deleteMessage(chatId, messageId),
      sendDocument: (chatId, filePath, extra) =>
        bot.api.sendDocument(chatId, new InputFile(filePath), {
          ...(extra?.caption ? { caption: extra.caption } : {}),
          ...(extra?.messageThreadId ? { message_thread_id: extra.messageThreadId } : {}),
        }),
      // G2: фото из локального файла (тот же InputFile-паттерн).
      sendPhoto: (chatId, filePath, extra) =>
        bot.api.sendPhoto(chatId, new InputFile(filePath), {
          ...(extra?.caption ? { caption: extra.caption } : {}),
          ...(extra?.messageThreadId ? { message_thread_id: extra.messageThreadId } : {}),
        }),
      sendChatAction: (chatId, action, extra) =>
        bot.api.sendChatAction(chatId, action, {
          ...(extra?.messageThreadId !== undefined
            ? { message_thread_id: extra.messageThreadId }
            : {}),
        }),
      setMyCommands: (commands, extra) =>
        extra ? bot.api.setMyCommands(commands, extra as never) : bot.api.setMyCommands(commands),
      raw: async (method, payload) => {
        const raw = (bot.api as unknown as {
          raw?: Record<string, (input: Record<string, unknown>) => Promise<unknown>>;
        }).raw;
        const fn = raw?.[method];
        if (!fn) throw new Error(`Telegram raw method unavailable: ${method}`);
        return fn(payload);
      },
      setMessageReaction: (chatId, messageId, reaction) =>
        // grammy типизирует emoji как литеральный union — здесь строка из бриджа.
        bot.api.setMessageReaction(chatId, messageId, [{ type: "emoji", emoji: reaction as never }]),
      getChatMember: (chatId, userId) => bot.api.getChatMember(chatId, userId),
      // G6: закрепить сообщение (тихо).
      pinChatMessage: (chatId, messageId) =>
        bot.api.pinChatMessage(chatId, messageId, { disable_notification: true }),
      // G7: заявки на вступление.
      approveChatJoinRequest: (chatId, userId) => bot.api.approveChatJoinRequest(chatId, userId),
      declineChatJoinRequest: (chatId, userId) => bot.api.declineChatJoinRequest(chatId, userId),
      // Stage 7/8: optional methods on newer Bot API / grammY.
      restrictChatMember: async (chatId, userId, permissions) => {
        const api = bot.api as unknown as {
          restrictChatMember?: (
            c: number,
            u: number,
            p: Record<string, unknown>,
          ) => Promise<unknown>;
        };
        if (!api.restrictChatMember) throw new Error("restrictChatMember unavailable");
        return api.restrictChatMember(chatId, userId, permissions);
      },
      answerGuestQuery: async (queryId, result) => {
        const api = bot.api as unknown as {
          answerGuestQuery?: (q: string, r: Record<string, unknown>) => Promise<unknown>;
        };
        if (!api.answerGuestQuery) throw new Error("answerGuestQuery unavailable");
        return api.answerGuestQuery(queryId, result);
      },
    },
  };
};

let controller: TelegramBotController | null = null;
let pool: TelegramSessionPool | null = null;
/** Last grammY bot created by the factory (replaced on reconnect). */
let activeBot: Bot | null = null;
let activeRawCall: TelegramRawCall | undefined;
let widgetService: TelegramWidgetService | null = null;
let settingsService: TelegramSettingsService | null = null;
let pollService: TelegramPollService | null = null;
let managedPool: ManagedBotPool | null = null;

// Инструмент send_widget в суб-сессиях получает активный raw API через мост.
setTelegramWidgetRawCall(getActiveRawCall);

function getActiveRawCall(): TelegramRawCall | undefined {
  if (activeRawCall) return activeRawCall;
  const raw = (activeBot?.api as unknown as { raw?: TelegramRawCall } | undefined)?.raw;
  return raw;
}

async function buildFinanceState(
  chatId: string,
  current?: TelegramWidgetState,
): Promise<TelegramWidgetState> {
  const result = await getDocumentsRepository().query({ chatId, limit: 50 });
  const totals = result.totalsByCurrency ?? {};
  const currency = result.currency ?? (Object.keys(totals)[0] ?? "RUB");
  const total = result.totalSum || totals[currency] || 0;
  const byCategory = new Map<string, number>();
  for (const doc of result.documents) {
    const key = doc.supplier || "Без поставщика";
    byCategory.set(key, (byCategory.get(key) ?? 0) + (doc.total ?? 0));
  }
  const categories = [...byCategory.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, amount]) => ({ name, amount }));
  const rev = (current?.kind === "finance" ? current.rev : 0) + 1;
  return { v: 1, kind: "finance", rev, total, currency, categories };
}

function buildApprovalState(userId: string): TelegramWidgetState {
  const pending = listPendingApprovalRequests(userId).slice(0, 5);
  return {
    v: 1,
    kind: "approval",
    rev: 1,
    items: pending.map((item) => ({
      id: item.id,
      title: `${item.action}${item.target ? `: ${item.target}` : ""}`.slice(0, 80),
      status: item.status === "pending" ? "pending" : "approved",
    })),
  };
}

async function buildReceiptState(chatId: string): Promise<TelegramWidgetState> {
  const result = await getDocumentsRepository().query({ chatId, limit: 20 });
  const items = result.documents
    .filter((doc) => doc.needsReview)
    .slice(0, 5)
    .map((doc) => ({
      id: doc.id,
      merchant: (doc.supplier || doc.fileName || "Документ").slice(0, 48),
      amount: doc.total ?? 0,
      currency: doc.currency ?? "RUB",
      status: "needs_review" as const,
    }));
  return { v: 1, kind: "receipt", rev: 1, items };
}

function buildGroupStatusState(): TelegramWidgetState {
  let groups: Array<{ title: string; messages?: number }> = [];
  try {
    const registry = isTelegramV2Enabled() ? getChatRegistryService() : undefined;
    groups = (registry?.list() ?? [])
      .filter((record) => record.chatType !== "private")
      .slice(0, 5)
      .map((record) => ({
        title: record.chatTitle ?? record.chatId,
        messages: 0,
      }));
  } catch {
    groups = [];
  }
  return { v: 1, kind: "group_status", rev: 1, groups, queue: 0, handoffs: 0 };
}

function getWidgetService(): TelegramWidgetService {
  if (!widgetService) {
    widgetService = new TelegramWidgetService({
      getRawCall: getActiveRawCall,
      isAllowed: (userId) => getUsersService().isAllowed(userId, "private") || isOwnerUserId(userId),
      onAction: async (input) => {
        if (input.kind === "approval" && (input.action === "approve" || input.action === "deny")) {
          if (!input.arg) return { result: { ok: false, error: "missing_id" } };
          const decision = applyApprovalDecision(
            input.action,
            input.arg,
            input.userId,
          );
          const items = input.state.kind === "approval" ? input.state.items : [];
          const next: TelegramWidgetState = {
            v: 1,
            kind: "approval",
            rev: input.state.rev + 1,
            items: items.map((item) =>
              item.id === input.arg
                ? {
                    ...item,
                    status: input.action === "approve" ? "approved" : "denied",
                  }
                : item,
            ),
          };
          return { state: next, result: { ok: decision.ok, message: decision.message } };
        }
        if (input.kind === "receipt" && (input.action === "confirm" || input.action === "skip")) {
          const items = input.state.kind === "receipt" ? input.state.items : [];
          const next: TelegramWidgetState = {
            v: 1,
            kind: "receipt",
            rev: input.state.rev + 1,
            items: items.map((item) =>
              item.id === input.arg
                ? { ...item, status: input.action === "confirm" ? "confirmed" : "skipped" }
                : item,
            ),
          };
          return { state: next, result: { ok: true } };
        }
        if (input.kind === "finance") {
          return {
            state: await buildFinanceState(input.chatId ?? "private", input.state),
            result: { ok: true },
          };
        }
        if (input.kind === "group_status") {
          return { state: buildGroupStatusState(), result: { ok: true } };
        }
        return { result: { ok: true } };
      },
    });
  }
  return widgetService;
}

function getSettingsService(): TelegramSettingsService {
  if (!settingsService) settingsService = new TelegramSettingsService(getActiveRawCall);
  return settingsService;
}

function getPollService(): TelegramPollService {
  if (!pollService) pollService = new TelegramPollService(getActiveRawCall);
  return pollService;
}

function getManagedPool(): ManagedBotPool {
  if (!managedPool) {
    managedPool = new ManagedBotPool({
      managed: getManagedBotService(),
      createController: (tenantId, token) => {
        const tenantAgent: GrishaAgent = async (input) =>
          grishaAgent()({
            ...input,
            sessionKey: `managed:${tenantId}:${input.sessionKey}`,
          });
        const controller = new TelegramBotController(
          tenantAgent,
          loadConfig()?.telegram?.allowedUserIds ?? [],
          realBotFactory,
          { streamingProgress: true },
        );
        controller.start(token);
        return {
          start: async () => undefined,
          stop: async () => {
            await controller.stop();
          },
          isRunning: () => controller.isRunning(),
        };
      },
      logger: (message) => console.warn(message),
    });
  }
  return managedPool;
}

/**
 * PROMPT 6: idempotency gate входящих updates.
 *   TELEGRAM_UPDATE_LEASE_MS — lease (default 30 мин);
 *   TELEGRAM_UPDATE_DEDUP=0  — полный bypass.
 */
function createUpdateDedup(): TelegramUpdateDedup {
  const leaseRaw = Number(process.env.TELEGRAM_UPDATE_LEASE_MS);
  const leaseMs =
    Number.isFinite(leaseRaw) && leaseRaw > 0 ? leaseRaw : undefined;
  return new TelegramUpdateDedup(getDocumentsRepository(), Date.now, {
    leaseMs,
    disabled: process.env.TELEGRAM_UPDATE_DEDUP === "0",
  });
}

function grishaAgent(): GrishaAgent {
  return async (input) => {
    if (!pool) return { text: "Гриша временно недоступен." };
    // D2: пул ключуется sessionKey (чай/тема), не только userId.
    // R-GR-3: rulesContext передаётся в prompt на каждый ход.
    return pool.handleMessage(input.sessionKey, input.userId, input.message, {
      chatId: input.chatId,
      threadId: input.threadId,
      updateId: input.updateId,
      messageId: input.messageId,
      rulesContext: input.rulesContext,
      hasImage: input.hasImage,
      hasVoice: input.hasVoice,
      chatType: input.chatType,
      onProgress: input.onProgress,
    });
  };
}

// ── Media retry (R-GR-7): сбой скачивания не теряет file_id ───────────────────
let mediaRetry: MediaRetryQueue | null = null;
let stopMediaWorker: (() => void) | null = null;

function startMediaRetry(): void {
  if (stopMediaWorker) return;
  mediaRetry = new MediaRetryQueue();
  stopMediaWorker = startMediaRetryWorker({
    queue: mediaRetry,
    processJob: async (job: MediaRetryJob) => {
      // L6: ретрай выполняет ПОЛНЫЙ pipeline (OCR + archive + structured ingest),
      // не только сырой archive.
      await processMediaRetryJob(job, getListenerMediaPipeline());
    },
  });
}

function stopMediaRetry(): void {
  stopMediaWorker?.();
  stopMediaWorker = null;
  mediaRetry?.close();
  mediaRetry = null;
}

function getController(): TelegramBotController {
  if (!controller) {
    const cfg = loadConfig();
    // Users ACL: единственный сервис на процесс; входящие апдейты проверяются
    // по нему на каждый апдейт (disk store + cache, writes — без рестарта).
    const users = getUsersService();
    const setup = getChatSetupService();
    const registry = isTelegramV2Enabled() ? getChatRegistryService() : undefined;
    const sessionRouter = new TelegramSessionRouter({
      groupScope: isGroupSharedSessionEnabled() ? "shared_group" : "per_user",
    });
    const capabilitiesApi: TelegramCapabilitiesApi = {
      async getMe() {
        if (!activeBot) throw new Error("telegram bot not created");
        return (await activeBot.api.getMe()) as never;
      },
      async getChat(chatId) {
        if (!activeBot) throw new Error("telegram bot not created");
        return (await activeBot.api.getChat(chatId)) as never;
      },
      async getChatAdministrators(chatId) {
        if (!activeBot) throw new Error("telegram bot not created");
        return (await activeBot.api.getChatAdministrators(chatId)) as never;
      },
      async getChatMember(chatId, userId) {
        if (!activeBot) throw new Error("telegram bot not created");
        return (await activeBot.api.getChatMember(chatId, userId)) as never;
      },
    };
    const capabilities = registry
      ? new TelegramCapabilitiesService({ api: capabilitiesApi })
      : undefined;
    const discovery = registry
      ? new GroupDiscoveryService({
          registry,
          capabilities,
          notifyNewGroup: async (record) => {
            const recipient = resolveOwnerId(cfg) ?? record.addedByUserId;
            if (!recipient || !controller) return;
            const title = record.chatTitle ?? record.chatId;
            await controller.sendNotify(
              Number(recipient),
              `Бот добавлен в новую группу «${title}» (${record.chatId}).\n` +
                `Отправьте /setup, чтобы выбрать режим и привязать workspace.`,
            );
          },
          migrations: [
            (fromChatId, toChatId) => {
              const res = migrateChatIdInLegacyStores({
                configDir: getConfigDir(),
                fromChatId,
                toChatId,
              });
              if (res.errors.length > 0) {
                throw new Error(`legacy store migration errors: ${res.errors.join("; ")}`);
              }
            },
          ],
        })
      : undefined;
    const onboarding = registry
      ? new OnboardingService({
          registry,
          ownerUserId: () => resolveOwnerId(cfg),
        })
      : undefined;
    // ACL для инструмента send_file — тот же источник (UsersService).
    setTelegramFileAclCheck((userId, chatId) => users.isAllowed(userId, chatId));
    controller = new TelegramBotController(
      grishaAgent(),
      cfg?.telegram?.allowedUserIds ?? [],
      realBotFactory,
      {
        prefilter: (input) =>
          evaluatePreFilter(getUserRulesService().getHardRules(input.chatId), input),
        // Group Runtime Contract: единый конвейер configured → rules → prefilter
        // (R-GR-1/3/4) с rulesContext для каждого хода агента.
        prepareTurn: (input) =>
          prepareGroupTurn(input, {
            isGroupConfigured: (chatId) => setup.isConfiguredSync(chatId),
            getHardRules: (chatId, threadId) => [
              ...getUserRulesService().getHardRules(chatId),
              ...getTopicPolicyService().get(chatId, threadId),
            ],
            getSoftRules: (chatId, threadId) => [
              ...getUserRulesService().getSoftRules(chatId),
              ...getTopicPolicyService()
                .get(chatId, threadId)
                .filter((r) => r.kind === "soft"),
            ],
            evaluate: (rules, prefilterInput) => evaluatePreFilter(rules, prefilterInput),
            formatRules: (hard, soft) => formatRulesContext(hard, soft),
            // O1 (§29): групповой profile-override за флагом (правило agent_profile).
            profileSection: (hard, soft) =>
              buildGroupProfileSection(process.env, [...hard, ...soft]),
            // S4: scenario → belt listen_only в prepareGroupTurn.
            getScenario: (chatId) => setup.getScenarioSync(chatId),
            getVisibility: (chatId) =>
              registry ? registry.get(chatId)?.visibilityMode : undefined,
            getBotAccess: (chatId) => {
              const caps = registry?.get(chatId)?.capabilities;
              return caps
                ? { botCanReadAll: caps.botCanReadAll, botIsAdmin: caps.botIsAdmin }
                : undefined;
            },
          }),
        // S2: тихий детект напоминаний из входящего текста (secretary scenario).
        detectReminder: async (input) => {
          if (!input.isGroup) return;
          try {
            if (setup.getScenarioSync(input.chatId) !== "secretary") return;
            if (!isAutoRemindersEnabled(input.chatId)) return; // R6: auto_reminders BEFORE add
            const detected = detectExplicitReminder({ text: input.text });
            if (!detected) return;
            getGroupReminderService().add({
              chatId: input.chatId,
              threadId: input.threadId,
              sourceMessageId: input.messageId,
              dueAt: detected.dueAt.toISOString(),
              text: detected.text,
              confidence: detected.confidence,
            });
          } catch {
            // тихий детект — не роняем ход
          }
        },
        // R7: upsert участника группы (addedByUserId → owner при первом появлении).
        participantUpsert: async (input) => {
          if (!input.isGroup) return;
          try {
            const rec = await setup.get(input.chatId);
            const role =
              rec?.addedByUserId && String(rec.addedByUserId) === input.userId ? "owner" : undefined;
            getGroupParticipantService().upsert({
              chatId: input.chatId,
              userId: input.userId,
              displayName: input.displayName,
              role,
            });
          } catch {
            // не роняем ход
          }
        },
        onGroupMessage: async (input) => {
          if (!input.isGroup) return;
          void mirrorTelegramMessageToRoom({
            chatId: input.chatId,
            messageId: input.messageId,
            userId: input.userId,
            text: input.text,
            ...(input.displayName ? { displayName: input.displayName } : {}),
          });
          if (!isGroupMemoryV2Enabled()) return;
          try {
            if (!setup.isConfiguredSync(input.chatId)) return;
            getGroupMemoryService().observeMessage({
              chatId: input.chatId,
              threadId: input.threadId,
              messageId: input.messageId,
              text: input.text,
              userId: input.userId,
              displayName: input.displayName,
            });
          } catch (err: unknown) {
            console.warn(
              "[telegram-bot] group memory observe failed:",
              err instanceof Error ? err.message : err,
            );
          }
        },
        rulesHandler: makeGuardedRulesHandler({
          run: (args, ctx) => telegramRulesHandler(args, ctx),
          users,
        }),
        commandAuthorizer: registry
          ? async (input) => {
              const isPrivate = input.chatType === "private";
              const isRules = input.command.name === "rules";
              const aclAllowed =
                input.command.name === "start" ||
                input.command.name === "pair" ||
                isRules
                  ? true
                  : await users.isAllowed(input.userId, input.chatId);
              const canManage = await users.canManage(input.userId);
              return authorizeCommand({
                ...input,
                groupConfigured: isPrivate ? undefined : setup.isConfiguredSync(input.chatId),
                aclAllowed,
                canManage,
                enforceManagement: true,
              });
            }
          : undefined,
        sessionKeyBuilder: registry
          ? (input) => sessionRouter.key(input)
          : undefined,
        resetHandler: (sessionKey) => pool?.reset(sessionKey),
        cancelHandler: async (sessionKey) => {
          if (!pool) return "Гриша временно недоступен.";
          const cancelled = await pool.cancel(sessionKey);
          return cancelled ? "Текущий ход отменён." : "Нет активного хода для отмены.";
        },
        diagnoseHandler: registry ? async (args, ctx) => {
          if (!capabilities) {
            return "Диагностика недоступна.";
          }
          const targetChat = args.trim() || ctx.chatId;
          const diag = await capabilities.diagnose(targetChat);
          const lines: string[] = [diag.summary];
          const botUsername = botSelf?.username ?? process.env.TELEGRAM_BOT_USERNAME;
          const mini = resolveTelegramMiniAppConfig({ botUsername });
          lines.push(
            mini
              ? `Mini App: ${mini.url} (startapp=${mini.defaultStartapp}${mini.botUsername ? `, bot=@${mini.botUsername}` : ", ссылка t.me недоступна"})`
              : "Mini App: не настроен (GRIHA_MINI_APP_URL)",
          );
          const blocked = getLastTelegramWidgetBlocked();
          lines.push(
            blocked
              ? `HTML-виджеты: Telegram отклонил sendWidget (${blocked.code}, ${blocked.at})`
              : `HTML-виджеты: флаг ${isTelegramWidgetsEnabled() ? "включён" : "выключен"}; Telegram в production блокирует sendWidget`,
          );
          const chatRecord = registry?.get(targetChat);
          if (chatRecord || targetChat.startsWith("-")) {
            if (chatRecord) {
              lines.push(
                `Группа: status=${chatRecord.status}, visibility=${chatRecord.visibilityMode}, ` +
                  `scenario=${chatRecord.scenario ?? "—"}, configured=${chatRecord.status === "active"}`,
              );
            } else {
              lines.push("Группа: запись в реестре не найдена");
            }
            const lastGate = getLastGroupGate(targetChat);
            if (lastGate) {
              lines.push(
                `Последний gate: process=${lastGate.process}, reason=${lastGate.blockReason ?? lastGate.reason ?? "ok"}, ` +
                  `botMentioned=${lastGate.botMentioned}, repliedToBot=${lastGate.repliedToBot}`,
              );
            }
          }
          return lines.join("\n");
        } : undefined,
        pairHandler: registry ? async (args, ctx) => {
          if (!onboarding) return "Привязка недоступна.";
          const code = args.trim();
          if (!code) return "Формат: /pair <код>";
          const peeked = registry?.peekPairingCode(code);
          if (!peeked) return "Код не найден или истёк.";
          if (peeked.targetType === "chat" && peeked.targetId && !registry?.get(peeked.targetId)) {
            return `Чат ${peeked.targetId} ещё не обнаружен. Добавьте бота в группу и повторите — код остаётся активным.`;
          }
          const claim = onboarding.claimPairingCode(code);
          if (!claim) return "Код не найден или истёк.";
          if (claim.targetType === "chat" && claim.targetId && registry) {
            const rec = registry.get(claim.targetId);
            if (!rec) return "Код принят, но чат не найден.";
            if (claim.workspaceId) registry.bindWorkspace(rec.chatId, claim.workspaceId);
            registry.upsertMember({
              chatId: rec.chatId,
              userId: ctx.userId,
              role: "owner",
              status: "active",
              source: "pairing",
            });
            return `Чат ${rec.chatId} привязан${claim.workspaceId ? ` к workspace ${claim.workspaceId}` : ""}.`;
          }
          if (claim.targetType === "workspace" && claim.workspaceId) {
            return `Workspace ${claim.workspaceId} подтверждён для пользователя ${ctx.userId}.`;
          }
          return `Код принят (${claim.targetType}${claim.targetId ? `:${claim.targetId}` : ""}).`;
        } : undefined,
        visibilityHandler: registry ? async (args, ctx) => {
          if (!registry) return "Режим видимости недоступен.";
          const mode = args.trim() as "mentions_only" | "shared_group" | "archive_only";
          if (!["mentions_only", "shared_group", "archive_only"].includes(mode)) {
            return "Формат: /visibility mentions_only|shared_group|archive_only";
          }
          if (ctx.chatType === "private") {
            return "Выбор видимости — в рабочей группе (команда /visibility <mode>).";
          }
          const rec = registry.setVisibility(ctx.chatId, mode);
          if (!rec) return `Чат ${ctx.chatId} ещё не обнаружен.`;
          return `Видимость чата ${ctx.chatId}: ${mode}.`;
        } : undefined,
        nativeCommandHandler: async (command, args, ctx) => {
          // Telegram-native invite: works without the PWA (GRIHA_SECRETARY_PWA).
          if (command === "start" && args.trim().startsWith("inv_")) {
            if (ctx.chatType !== "private") return "Команда /start работает только в личном чате с ботом.";
            return handleTelegramJoinCommand(telegramInviteDeps(), args.trim().slice(4), {
              userId: String(ctx.userId),
              ...(ctx.displayName ? { displayName: ctx.displayName } : {}),
            });
          }
          if (command === "register") {
            if (ctx.chatType !== "private") return "Команда /register работает только в личном чате с ботом.";
            return handleTelegramJoinCommand(telegramInviteDeps(), args.trim(), {
              userId: String(ctx.userId),
              ...(ctx.displayName ? { displayName: ctx.displayName } : {}),
            });
          }
          if (command === "app") {
            if (process.env.GRIHA_SECRETARY_PWA !== "1") {
              return "PWA «Гриша-Секретарь» отключена: включите GRIHA_SECRETARY_PWA=1 на сервере.";
            }
            if (ctx.chatType !== "private") return "Команда /app работает только в личном чате с ботом.";
            try {
              const store = openSecretaryStore();
              try {
                const telegramId = String(ctx.userId);
                let user = store.getUserByTelegramId(telegramId);
                if (!user) {
                  if (!isTelegramOwner(telegramId)) {
                    return "Вы ещё не в Грише. Попросите владельца отправить ссылку-приглашение или код и напишите /register КОД.";
                  }
                  user = store.ensureOwner(telegramId, ctx.displayName ?? "Owner");
                }
                const pair = store.createPairCode(user.id);
                const url = buildPwaAppUrl(process.env.GRIHA_APP_URL) ?? "/app/";
                return `Гриша-Секретарь: ${url}\nОдноразовый код: ${pair.code} (действует 5 минут).`;
              } finally {
                store.close();
              }
            } catch (err) {
              return `Не удалось создать код входа: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
          if (command === "pult" || command === "panel") {
            const botUsername = botSelf?.username ?? process.env.TELEGRAM_BOT_USERNAME;
            const config = resolveTelegramMiniAppConfig({ botUsername });
            if (!config) return miniAppNotConfiguredMessage();
            const button = buildMiniAppButton({
              chatType: ctx.chatType,
              config,
              route: "griha",
              text: "Открыть Пульт Гриши",
            });
            if (!button) {
              return `Пульт Гриши: ${buildMiniAppDirectUrl(config, "griha")}`;
            }
            const sent = controller
              ? await controller.sendNotify(
                  Number(ctx.chatId),
                  "Пульт Гриши — правила, память, диагностика и настройки.",
                  ctx.threadId ? Number(ctx.threadId) : undefined,
                  [[button]],
                )
              : false;
            if (!sent) {
              return `Пульт Гриши: ${buildMiniAppTelegramLink(config, "griha") ?? buildMiniAppDirectUrl(config, "griha")}`;
            }
            return "";
          }
          if (command === "dashboard") {
            if (!isTelegramWidgetsEnabled()) return null;
            if (ctx.chatType !== "private") {
              return "Виджеты в production работают только в личке с ботом.";
            }
              const state = await buildFinanceState(ctx.chatId);
            try {
              await getWidgetService().sendWidget(Number(ctx.chatId), ctx.userId, state, {
                ...(ctx.threadId ? { messageThreadId: Number(ctx.threadId) } : {}),
              });
              return "";
            } catch (err: unknown) {
              return getWidgetService().fallbackText(state);
            }
          }
          if (command === "approvals") {
            if (!isTelegramWidgetsEnabled()) return null;
            if (ctx.chatType !== "private") {
              return "Виджет согласований доступен в личке с ботом.";
            }
            const state = buildApprovalState(ctx.userId);
            try {
              await getWidgetService().sendWidget(Number(ctx.chatId), ctx.userId, state);
              return "";
            } catch {
              return getWidgetService().fallbackText(state);
            }
          }
          if (command === "receipts") {
            if (!isTelegramWidgetsEnabled()) return null;
            if (ctx.chatType !== "private") {
              return "Виджет сверки чеков доступен в личке с ботом.";
            }
            const state = await buildReceiptState(ctx.chatId);
            try {
              await getWidgetService().sendWidget(Number(ctx.chatId), ctx.userId, state);
              return "";
            } catch {
              return getWidgetService().fallbackText(state);
            }
          }
          if (command === "settings") {
            if (!isTelegramSettingsEnabled()) return null;
            if (ctx.chatType !== "private") return "Настройки бота доступны только в личке.";
            if (!isOwnerUserId(ctx.userId)) return "Настройки доступны только владельцу.";
            const result = await runTelegramSettingsCommand(getSettingsService(), args);
            return result.reply;
          }
          if (command === "invite") {
            if (ctx.chatType !== "private") return "Приглашение доступно только в личке.";
            if (!isTelegramOwner(ctx.userId)) return "Приглашение доступно только владельцу.";
            return handleTelegramInviteCommand(telegramInviteDeps(), args, {
              userId: String(ctx.userId),
              ...(ctx.displayName ? { displayName: ctx.displayName } : {}),
            });
          }
          if (command === "poll") {
            if (!isTelegramPollsEnabled()) return null;
            const parts = args.split("|").map((part) => part.trim()).filter(Boolean);
            const [question, ...options] = parts;
            if (!question || options.length === 0) {
              return "Формат: /poll Вопрос | Вариант 1 | Вариант 2";
            }
            await getPollService().sendPoll(Number(ctx.chatId), {
              question: question.slice(0, 300),
              options: options.slice(0, 12),
              isAnonymous: false,
              ...(ctx.threadId ? { messageThreadId: Number(ctx.threadId) } : {}),
            });
            return "";
          }
          if (command === "community") {
            if (!isTelegramCommunitiesLiveEnabled()) return null;
            const digest = buildCommunityDigest(
              getCommunitiesService(),
              getGroupMemoryService(),
              ctx.chatId,
            );
            return digest?.text ?? "Этот чат не привязан к сообществу.";
          }
          if (command === "managed") {
            if (!isTelegramManagedBotsEnabled()) return null;
            if (ctx.chatType !== "private") return "Управление ботами доступно только в личке.";
            if (!isOwnerUserId(ctx.userId)) return "Управление ботами доступно только владельцу.";
            const [sub, suggested] = args.trim().split(/\s+/).filter(Boolean);
            if (sub === "link") {
              if (!suggested) return "Формат: /managed link <suggested_username>";
              const info = await getSettingsService().getInfo();
              const manager = info.username ?? info.activeUsernames[0];
              if (!manager) return "Не удалось определить username управляющего бота.";
              return `Ссылка создания managed-бота:\nhttps://t.me/newbot/${manager}/${suggested}`;
            }
            const tenants = getManagedBotService().list();
            if (tenants.length === 0) {
              return "Managed-боты не зарегистрированы. Создайте через /managed link <username> при включённом /settings managed on.";
            }
            return `Managed-боты:\n${tenants
              .map((t) => `${t.tenantId}: ${t.displayName} (${t.enabled ? "on" : "off"})`)
              .join("\n")}`;
          }
          return null;
        },
        commands: (() => {
          const list = [
            ...(registry
              ? [
                  ...DEFAULT_TELEGRAM_COMMANDS,
                  { command: "diagnose", description: "Диагностика прав бота в группе" },
                  { command: "visibility", description: "Режим видимости группы" },
                  { command: "pair", description: "Привязать чат по одноразовому коду" },
                ]
              : DEFAULT_TELEGRAM_COMMANDS),
          ];
          list.push({ command: "invite", description: "Пригласить человека в Гришу (код-ссылка)" });
          list.push({ command: "register", description: "Войти в Гришу по коду приглашения" });
          if (process.env.GRIHA_SECRETARY_PWA === "1") {
            list.push({ command: "app", description: "Открыть Гришу-Секретаря (PWA)" });
          }
          if (resolveTelegramMiniAppConfig()) {
            list.push({ command: "pult", description: "Открыть Пульт Гриши" });
          }
          if (isTelegramWidgetsEnabled()) {
            list.push(
              { command: "dashboard", description: "Финансовый виджет" },
              { command: "approvals", description: "Виджет согласований" },
              { command: "receipts", description: "Виджет сверки чеков" },
            );
          }
          if (isTelegramSettingsEnabled()) {
            list.push({ command: "settings", description: "Настройки Telegram-бота" });
          }
          if (isTelegramPollsEnabled()) list.push({ command: "poll", description: "Создать опрос" });
          if (isTelegramCommunitiesLiveEnabled()) {
            list.push({ command: "community", description: "Дайджест сообщества" });
          }
          if (isTelegramManagedBotsEnabled()) {
            list.push({ command: "managed", description: "Managed-боты" });
          }
          return list;
        })(),
        usageHandler: async () => {
          // R-08: /usage reads the Telegram usage ledger (provider_usage + daily).
          const ledger = getTelegramUsageLedger();
          if (!ledger) return "Учёт расхода токенов отключён (GRIHA_TELEGRAM_USAGE=0).";
          const rows = ledger.report();
          const today = ledger.dailyUsage();
          const todayLine =
            `Сегодня (${today.day}, ${process.env.GRIHA_TZ?.trim() || "Europe/Moscow"}): ${today.totalTokens} токенов, ` +
            `${today.calls} вызовов, $${today.costUsd.toFixed(4)}` +
            (today.budget > 0 ? `, дневной лимит ${today.budget}${today.exceeded ? " — исчерпан" : ""}` : "");
          if (rows.length === 0) return `Расход токенов пока не зафиксирован.\n${todayLine}`;
          const lines = rows.map(
            (r) =>
              `• ${r.providerId}/${r.model}: ${r.calls} вызовов, ` +
              `${r.inputTokens + r.outputTokens} токенов, $${r.costUsd.toFixed(4)}`,
          );
          return `Использование провайдеров:\n${todayLine}\n${lines.join("\n")}`;
        },
        queueHandler: async (args, ctx) => {
          if (!pool) return "Гриша временно недоступен.";
          const [sub, ...rest] = args.trim().split(/\s+/).filter(Boolean);
          const snapshot = pool.getQueueSnapshot(ctx.sessionKey);
          if (!sub || sub === "list") {
            const lines: string[] = [];
            if (snapshot.running) {
              lines.push(`Сейчас выполняется: ${snapshot.running.preview}`);
            }
            if (snapshot.pending.length === 0) {
              lines.push("Очередь пуста.");
            } else {
              lines.push("Очередь:");
              for (const item of snapshot.pending) {
                lines.push(`${item.index}. ${item.preview}`);
              }
              lines.push("Управление: /queue move <from> <to>, /queue cancel <n>");
            }
            return lines.join("\n");
          }
          if (sub === "move") {
            const from = Number(rest[0]);
            const to = Number(rest[1]);
            if (!Number.isInteger(from) || !Number.isInteger(to)) {
              return "Формат: /queue move <from> <to>";
            }
            const ok = pool.moveQueued(ctx.sessionKey, from, to);
            return ok ? `Перемещено: ${from} → ${to}.` : "Неверный индекс очереди.";
          }
          if (sub === "cancel") {
            const index = Number(rest[0]);
            if (!Number.isInteger(index)) return "Формат: /queue cancel <n>";
            const ok = pool.cancelQueued(ctx.sessionKey, index);
            return ok ? `Отменён элемент очереди ${index}.` : "Неверный индекс очереди.";
          }
          return "Формат: /queue [list|move <from> <to>|cancel <n>]";
        },
        approvalHandler: (action, id, actorId) =>
          applyApprovalDecision(action, id, actorId).message,
        taskActionHandler: async (action, id, actorTelegramId) => {
          const store = openSecretaryStore();
          try {
            const user = store.getUserByTelegramId(actorTelegramId);
            if (!user) return "Нет доступа.";
            const isReminder = id.startsWith("rem_");
            const result = action === "snooze"
              ? applyTaskAction(store, {
                  tenantId: user.tenantId,
                  actorUserId: user.id,
                  ...(isReminder ? { reminderId: id } : { taskId: id }),
                  action: "snooze",
                  minutes: 15,
                  source: "telegram",
                })
              : isReminder
                ? applyTaskAction(store, { tenantId: user.tenantId, actorUserId: user.id, reminderId: id, action: "done", source: "telegram" })
                : applyTaskAction(store, { tenantId: user.tenantId, actorUserId: user.id, taskId: id, action: "complete", source: "telegram" });
            console.log(`[task-action] source=telegram actorId=${user.id} ${isReminder ? `reminderId=${id}` : `taskId=${id}`} action=${action} ok=${result.ok}${result.error ? ` error=${result.error}` : ""}`);
            if (!result.ok) {
              if (result.error === "task_not_found") return "Задача не найдена.";
              if (result.error === "reminder_not_found") return "Напоминание не найдено.";
              if (result.error === "forbidden") return "Нет прав на это действие.";
              if (result.error === "invalid_state") return "Действие уже недоступно.";
              return "Не удалось выполнить действие.";
            }
            store.appendAudit({
              tenantId: user.tenantId,
              userId: user.id,
              action: action === "snooze" ? "task.snooze" : isReminder ? "reminder.done" : "task.complete",
              targetType: isReminder ? "reminder" : "task",
              targetId: id,
              meta: { source: "telegram", ...(action === "snooze" ? { minutes: 15 } : {}) },
            });
            return action === "snooze" ? "Отложено на 15 минут." : "Готово ✓";
          } catch {
            return "Не удалось выполнить действие.";
          } finally {
            store.close();
          }
        },
        runCommandHandler: async (text, ctx) => {
          const match = /^\/(runs|run|pause|resume|cancel|approve|reject)(?:@\w+)?(?:\s+(.*))?$/.exec(text.trim());
          if (!match) return null;
          const store = openSecretaryStore();
          const user = store.getUserByTelegramId(ctx.userId);
          if (!user) return null;
          const command = match[1];
          const arg = (match[2] ?? "").trim();
          if (command === "runs") {
            const runs = store.listKernelRuns(user.tenantId, { limit: 10 }).filter((run) => user.role === "owner" || user.role === "admin" || String(run.user_id) === user.id);
            if (runs.length === 0) return "Запусков пока нет.";
            return ["Запуски:", ...runs.map((run) => `${String(run.run_id)} — ${String(run.status)}${run.workflow_name ? ` (${String(run.workflow_name)})` : ""}`)].join("\n");
          }
          if (command === "run") {
            if (!arg) return "Формат: /run <id>";
            const run = store.getKernelRun(arg);
            if (!run || run.tenant_id !== user.tenantId) return "Запуск не найден.";
            if (user.role !== "owner" && user.role !== "admin" && String(run.user_id) !== user.id) return "Нет доступа.";
            const nodes = store.listKernelRunNodes(arg);
            return [`Запуск ${arg}: ${String(run.status)}`, ...nodes.map((node) => `- ${String(node.node_id)}: ${String(node.status)}${node.error ? ` (${String(node.error)})` : ""}`)].join("\n");
          }
          if (command === "pause" || command === "resume" || command === "cancel") {
            if (!arg) return command === "cancel" ? null : `Формат: /${command} <id>`;
            const run = store.getKernelRun(arg);
            if (!run || run.tenant_id !== user.tenantId) return "Запуск не найден.";
            if (user.role !== "owner" && user.role !== "admin" && String(run.user_id) !== user.id) return "Нет доступа.";
            const currentStatus = String(run.status ?? "");
            if (currentStatus === "succeeded" || currentStatus === "failed" || currentStatus === "cancelled") return `Запуск уже завершён: ${currentStatus}.`;
            if (command === "pause" && (currentStatus === "paused" || currentStatus === "dead_letter")) return `Нельзя поставить на паузу из статуса ${currentStatus}.`;
            if (command === "resume" && currentStatus !== "paused" && currentStatus !== "waiting" && currentStatus !== "queued" && currentStatus !== "dead_letter") return `Нельзя продолжить из статуса ${currentStatus}.`;
            const nowIso = new Date().toISOString();
            if (command === "cancel") {
              for (const node of store.listKernelRunNodes(arg)) {
                if (String(node.status) === "pending" || String(node.status) === "running" || String(node.status) === "waiting") {
                  store.upsertKernelRunNode({ runId: arg, nodeId: String(node.node_id), status: "cancelled", attempt: Number(node.attempt ?? 0), input: node.input_json, updatedAt: nowIso });
                }
              }
            }
            if (command === "resume" && currentStatus === "dead_letter") {
              for (const node of store.listKernelRunNodes(arg)) {
                const nodeStatus = String(node.status);
                if (nodeStatus === "failed" || nodeStatus === "running" || nodeStatus === "waiting") {
                  store.upsertKernelRunNode({ runId: arg, nodeId: String(node.node_id), status: "pending", attempt: 0, input: node.input_json, updatedAt: nowIso });
                }
              }
            }
            const status = command === "pause" ? "paused" : command === "resume" ? "queued" : "cancelled";
            store.updateKernelRun(arg, { status, updatedAt: nowIso, ...(command === "cancel" ? { completedAt: nowIso } : {}), ...(command === "pause" ? { error: "paused_by_user", leaseOwner: undefined, leaseUntil: undefined } : {}), ...(command === "resume" ? { error: undefined, leaseOwner: undefined, leaseUntil: undefined, ...(currentStatus === "dead_letter" ? { attempt: 0, output: undefined } : {}) } : {}) });
            return `Запуск ${arg}: ${status}.`;
          }
          if (command === "approve" || command === "reject") {
            if (!arg) return null;
            const approvalService = new ApprovalService({ persistence: createKernelStoreAdapters(store).approvals });
            const current = await approvalService.get(arg);
            if (!current) return null;
            if (current.tenantId !== user.tenantId) return "Подтверждение не найдено.";
            if (current.actorId !== user.id && user.role !== "owner" && user.role !== "admin") return "Нет доступа.";
            const decided = await approvalService.decide(arg, {
              tenantId: user.tenantId,
              actorId: user.id,
              allowAdmin: user.role === "owner" || user.role === "admin",
              decision: command === "approve" ? "approve" : "reject",
            });
            if (!decided.ok) return `Не удалось: ${decided.message}`;
            return command === "approve" ? `Подтверждено: ${arg}` : `Отклонено: ${arg}`;
          }
          return null;
        },
        aclCheck: (userId, chatId) => users.isAllowed(userId, chatId),
        // PROMPT 6: claim-and-lease idempotency (TELEGRAM_UPDATE_DEDUP=0 — bypass).
        updateGate: createUpdateDedup(),
        onBotApi: (api) => {
          activeRawCall = api.raw;
          if (isTelegramModerationEnabled()) {
            getModerationService().setExecutor({
              execute: async (decision) => {
                if (decision.action === "delete") {
                  if (!api.deleteMessage) return { ok: false, reason: "delete_unavailable" };
                  await api.deleteMessage(Number(decision.chatId), Number(decision.messageId));
                  return { ok: true };
                }
                if (decision.action === "restrict") {
                  if (!api.restrictChatMember) return { ok: false, reason: "restrict_unavailable" };
                  await api.restrictChatMember(
                    Number(decision.chatId),
                    Number(decision.userId),
                    {
                      permissions: { can_send_messages: false },
                      until_date: Math.floor(Date.now() / 1000) + 3600,
                    },
                  );
                  return { ok: true };
                }
                return { ok: true };
              },
            });
          }
        },
        moderationCheck: isTelegramModerationEnabled()
          ? (input) => {
              getModerationService().checkMessage({
                workspaceId: input.chatId,
                chatId: input.chatId,
                threadId: input.threadId,
                messageId: input.messageId,
                userId: input.userId,
                text: input.text,
                dryRun: true,
              });
            }
          : undefined,
        onBusinessConnection: isTelegramBusinessModeEnabled()
          ? (event) => {
              getBusinessModeService().handleConnection({
                businessConnectionId: event.businessConnectionId,
                userId: event.userId,
                canReply: event.canReply,
                canReadMessages: event.canReadMessages,
                enabled: event.enabled,
              });
            }
          : undefined,
        onBusinessMessage: isTelegramBusinessModeEnabled()
          ? async (event) => {
              getBusinessModeService().observeMessage(event.businessConnectionId);
              if (!isTelegramBusinessLiveEnabled()) return;
              const responder = new BusinessResponder({
                business: getBusinessModeService(),
                runAgent: async (input) => {
                  const res = await grishaAgent()({
                    sessionKey: `business:${input.businessConnectionId}:${input.chatId}`,
                    userId: Number(input.userId) || 0,
                    message: input.text ?? "",
                    platform: "telegram",
                    chatId: input.chatId,
                    chatType: "private",
                  });
                  return res.text;
                },
                send: async (chatId, businessConnectionId, text) => {
                  const raw = getActiveRawCall();
                  if (!raw) throw new Error("raw Telegram API unavailable");
                  await new TelegramApiExt(raw).sendBusinessMessage(
                    chatId,
                    businessConnectionId,
                    text,
                  );
                },
              });
              await responder.handle(event);
            }
          : undefined,
        onGuestMessage: isTelegramGuestModeEnabled()
          ? async (event) => {
              if (isTelegramGuestLiveEnabled()) {
                const responder = new GuestResponder({
                  guest: getGuestModeService(),
                  runAgent: async (input) => {
                    if (!pool) return "Гриша временно недоступен.";
                    const sessionKey = `guest:${input.userId}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
                    try {
                      const res = await pool.handleMessage(
                        sessionKey,
                        Number(input.userId) || 0,
                        input.text,
                        { chatId: input.chatId, chatType: "private" },
                      );
                      return res.text;
                    } finally {
                      await pool.reset(sessionKey).catch(() => undefined);
                    }
                  },
                });
                await responder.handle({ ...event, text: event.text ?? "" });
                return;
              }
              const result = await getGuestModeService().handleMessage(
                {
                  userId: event.userId,
                  chatId: event.chatId,
                  text: event.text ?? "",
                },
                async () => "Здравствуйте! Это гостевой режим: сообщение не сохраняется в истории.",
              );
              if (result.allowed && result.reply) await event.reply(result.reply);
            }
          : undefined,
        onWidgetQuery: isTelegramWidgetsEnabled()
          ? async (event) => {
              await getWidgetService().handleQuery(event);
            }
          : undefined,
        onStoppedGeneration: isTelegramStreamStopEnabled()
          ? async (event) => {
              if (event.chatId <= 0) return;
              const sessionKey = `tg:${event.chatId}:${event.chatId}${
                event.threadId ? `:t:${event.threadId}` : ""
              }`;
              await pool?.cancel(sessionKey).catch(() => undefined);
            }
          : undefined,
        onPollAnswer: isTelegramPollsEnabled()
          ? (event) => {
              getPollService().recordAnswer({
                pollId: event.pollId,
                userId: event.userId,
                optionIds: event.optionIds,
              });
            }
          : undefined,
        onManagedBot: isTelegramManagedBotsEnabled()
          ? async (event) => {
              if (!isTelegramManagedLiveEnabled() || !event.botId) return;
              const raw = getActiveRawCall();
              if (!raw) return;
              try {
                const token = await new TelegramApiExt(raw).getManagedBotToken(event.botId);
                if (!token) return;
                const tenantId = `managed:${event.botId}`;
                getManagedBotService().register({
                  tenantId,
                  token,
                  displayName: event.botUsername ?? event.botId,
                });
                await getManagedPool().reloadTenant(tenantId);
              } catch (err: unknown) {
                console.warn(
                  "[telegram-bot] managed bot registration failed:",
                  err instanceof Error ? err.message : err,
                );
              }
            }
          : undefined,
        onCommunityChange: isTelegramCommunitiesEnabled()
          ? (event) => {
              const svc = getCommunitiesService();
              if (event.kind === "added") {
                svc.handleChatAdded({
                  communityId: event.communityId,
                  chatId: event.chatId,
                  title: event.title,
                  addedBy: event.userId,
                });
              } else {
                svc.handleChatRemoved(event.communityId, event.chatId);
              }
            }
          : undefined,
        usersCommandHandler: (args, ctx) => handleUsersCommand(users, args, ctx),
        // Chat-setup (онбординг групп): my_chat_member → DM, cs:-callbacks,
        // custom-текст в DM, /setup с keyboard'ами (D5).
        chatMemberHandler: async (event, deps) => {
          // S2: уход из чата → markArchived (данные живы); добавление → онбординг.
          if (isRemovalStatus(event.newStatus)) {
            await onChatMemberRemoved(event, { setup });
            await discovery?.handleMyChatMember(event);
            return;
          }
          await onChatMemberAdded(event, { setup, users, sendMessage: deps.sendMessage });
          await discovery?.handleMyChatMember(event);
        },
        setupCallbackHandler: (data, ctx, deps) =>
          handleSetupCallback(data, ctx, {
            setup,
            users,
            sendMessage: async () => undefined,
            // Пакет B: статус actor в группе — из реального getChatMember.
            getChatMember: async (chatId, userId) =>
              mapChatMemberStatus((await deps.getChatMember(Number(chatId), Number(userId))).status),
          }),
        setupCommandHandler: (args, ctx, send, deps) =>
          runSetupCommand(args, ctx, {
            setup,
            users,
            sendMessage: async (chatId, text, extra) => {
              await send(chatId, text, undefined, extra);
            },
            getChatMember: async (chatId, userId) =>
              mapChatMemberStatus((await deps.getChatMember(Number(chatId), Number(userId))).status),
          }),
        groupsCommandHandler: (args, ctx, send) =>
          runGroupsCommand(args, ctx, { setup, users }, async (chatId, text, extra) => {
            await send(chatId, text, undefined, extra);
          }),
        onGroupSeen: registry
          ? async (input) => {
              await discovery?.observeInbound({
                chatId: input.chatId,
                chatType: input.chatType,
                chatTitle: input.chatTitle,
                actorUserId: input.userId,
                updateId: input.updateId !== undefined ? String(input.updateId) : undefined,
              });
            }
          : undefined,
        onServiceMessage: registry
          ? async (input) => {
              await discovery?.handleServiceMessage({
                chatId: input.chatId,
                updateId: input.updateId !== undefined ? String(input.updateId) : undefined,
                migrateToChatId: input.migrateToChatId,
                newChatMembers: input.newChatMembers,
                leftChatMemberId: input.leftChatMemberId,
              });
              if (input.migrateToChatId) {
                getUserRulesService().reload();
                setup.reload();
              }
            }
          : undefined,
        onChatShared: registry
          ? async (input) => {
              const rec = onboarding?.handleChatShared({
                chatId: input.chatId,
                title: input.title,
                username: input.username,
                actorUserId: input.userId,
              });
              if (rec && controller) {
                await controller.sendNotify(
                  Number(input.userId),
                  `Группа «${rec.chatTitle ?? rec.chatId}» добавлена в ожидающие. Откройте /setup для настройки.`,
                );
              }
            }
          : undefined,
        groupsCallbackHandler: (data, ctx) =>
          handleGroupCallback(data, ctx, { setup, users }),
        cleaningCallbackHandler: (data, ctx) => {
          const svc = getCleaningService();
          return handleCleaningCallback(
            data,
            ctx.from?.id !== undefined ? String(ctx.from.id) : undefined,
            {
              canManage: (id) => users.canManage(id),
              get: (id) => svc.get(id),
              setStatus: (id, status) => svc.setStatus(id, status),
              answer: (text) => ctx.answerCallbackQuery(text),
              edit: (text, opts) => ctx.editMessageText(text, opts),
              originalText: ctx.message?.text,
            },
          );
        },
        pendingGroupsHint: async (userId) => {
          // D9: только группы, добавленные этим пользователем.
          const pending = (await setup.list()).filter(
            (c) => c.status === "pending" && c.addedByUserId === userId,
          );
          return pending.length > 0
            ? `\n\nЕсть группы без настройки: ${pending.length}. Отправьте /setup чтобы получить кнопки.`
            : "";
        },
        // D3: голос транскрибируется до агента (STT через @griha/stt).
        transcribeVoice: async (fileId) => {
          const token = loadConfig()?.telegram?.botToken;
          if (!token) throw new Error("STT not configured");
          const dest = path.join(
            os.tmpdir(),
            `griha-voice-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          );
          const filePath = await downloadTelegramFileToDisk(token, fileId, dest);
          try {
            const result = await transcribeVoice(filePath, {});
            if (!result.ok || !result.text.trim()) throw new Error("empty transcription");
            return result.text;
          } finally {
            const fs = await import("node:fs/promises");
            await fs.rm(filePath, { force: true }).catch(() => undefined);
          }
        },
        customSetupInterceptor: (input, send) =>
          tryHandleCustomText(
            input,
            {
              setup,
              // PROMPT 06: LLM structured extraction (fallback — regex внутри).
              llmExtract: async (text) => {
                try {
                  const cfg = loadConfig();
                  if (!cfg) throw new Error("no config");
                  return await createHttpLearningLlm(cfg)(buildExtractionPrompt(text));
                } catch (err: unknown) {
                  console.warn(
                    "[telegram-bot] LLM policy extraction failed (regex fallback):",
                    err instanceof Error ? err.message : err,
                  );
                  throw err;
                }
              },
            },
            async (chatId, text, extra) => {
              await send(chatId, text, undefined, extra);
            },
          ),
        getBotSelf: () => botSelf,
        // R1: pending-группа silent (онбординг не завершён → prefilter false).
        getGroupConfigured: (chatId) => setup.isConfiguredSync(chatId),
        // Title refresh: chatTitle из inbound update (без getChat) — best-effort.
        updateChatMeta: (chatId, title) => setup.updateChatMeta(chatId, { title }),
        // Единый медиа-конвейер (photo/document/voice/video/audio): download →
        // OCR/STT → archive → expense. Одна точка для allowed-ходов (OCR до
        // агента) и фоновых путей (listener / archive_ocr_ingest).
        processMedia: async (msg, ctx) => {
          const res = await runMediaPipelineDurable(msg, {
            chatId: ctx.chatId,
            userId: ctx.userId,
            kind: ctx.kind,
            allowed: ctx.allowed,
            archive: ctx.archive,
          });
          // P0-2: best-effort lastSeen (throttle внутри) — не роняет pipeline.
          if (res?.archived) void setup.touchLastSeen(ctx.chatId).catch(() => undefined);
          return res;
        },
        // G1: альбом — каждый файл через тот же конвейер, один ответ агента.
        albumBufferMs: 1000,
        processMediaAlbum: async (batch, ctx) => {
          const results: ProcessMediaResult[] = [];
          for (const item of batch.items) {
            const res = await runMediaPipelineDurable(
              item as unknown as TgMessage,
              {
                chatId: ctx.chatId,
                userId: ctx.userId,
                kind: item.kind,
                allowed: ctx.allowed,
                archive: ctx.archive,
              },
              { caption: item.caption, threadId: ctx.threadId, messageId: item.messageId },
            );
            if (res) results.push(res);
          }
          const combinedRawText = results
            .map((r, i) => (r.rawText ? `[файл ${i + 1}]\n${r.rawText}` : null))
            .filter(Boolean)
            .join("\n====\n");
          const lastExpense = [...results].reverse().find((r) => r.expenseId)?.expenseId;
          return {
            rawText: combinedRawText || undefined,
            confidence: results.length ? Math.max(...results.map((r) => r.confidence ?? 0)) : 0,
            expenseId: lastExpense,
            ingestedExpense: results.some((r) => r.ingestedExpense),
            // PROMPT 7: факт архивации для outcome-трассы альбома.
            archived: results.some((r) => r.archived),
          };
        },
        // G6: /pin — canManage + права бота (can_pin_messages) проверяются здесь.
        pinHandler: async ({ chatId, userId, messageId }) => {
          if (messageId === undefined) return "Сделайте /pin как ответ (reply) на сообщение.";
          if (!(await users.canManage(userId))) return "Недостаточно прав (owner/admin).";
          const pin = getTelegramPinApi();
          if (!pin) return "Закрепление недоступно.";
          try {
            const ok = await pin(Number(chatId), Number(messageId));
            return ok ? "Сообщение закреплено." : "Не удалось закрепить сообщение.";
          } catch (err: unknown) {
            console.error("[telegram-bot] pin failed:", err instanceof Error ? err.message : err);
            return "Не удалось закрепить сообщение (проверьте права бота в чате).";
          }
        },
        // G11: /status — admin видит метрики.
        statusHandler: async (userId) => {
          if (!(await users.canManage(userId))) return "Гриша работает.";
          const metrics = getTelegramMetrics();
          const lines = Object.entries(metrics)
            .map(([k, v]) => `${k}: ${v}`)
            .join("\n");
          return `Гриша работает.\n\nМетрики:\n${lines || "(нет данных)"}`;
        },
        botUsername: botSelf?.username,
        // system_update: /update [status] — private-only, owner.
        updateCommandHandler: async (args, ctx) => {
          if (!ctx.isPrivate) return "Обновление — только в личных сообщениях с ботом.";
          if (!isOwnerUserId(ctx.userId)) return "Обновление доступно только владельцу бота.";
          const svc = new SystemUpdateService({
            repoDir: process.cwd(),
            assertOwner: (u) => isOwnerUserId(u),
            snapshot: defaultUpdateSnapshot,
          });
          const wantStatus = args === "status";
          const result = wantStatus
            ? await svc.status()
            : await svc.run({ userId: ctx.userId, fromCli: false });
          if (!result.ok) {
            return `Ошибка обновления (${result.code}): ${result.message}`;
          }
          if (wantStatus) {
            const dirty = result.log.find((l) => l.startsWith("dirty=")) ?? "dirty=no";
            return [
              `Статус обновления:`,
              `remote: ${result.remote}`,
              `branch: ${result.branch}`,
              `sha: ${result.beforeSha}`,
              dirty,
            ].join("\n");
          }
          return result.restarted
            ? `Обновлено ${result.beforeSha} → ${result.afterSha}. Перезапускаю…`
            : `Уже актуально (${result.beforeSha}).`;
        },
        // G7: заявка на вступление — по умолчанию ТОЛЬКО уведомление владельцу
        // (автоодобрение исключительно при явном правиле join_auto_approve).
        joinRequestHandler: async (event, deps) => {
          const chatId = String(event.chat.id);
          const userId = String(event.from.id);
          const rules = [
            ...getUserRulesService().getHardRules(chatId),
            ...getUserRulesService().getSoftRules(chatId),
          ];
          const autoApprove = [...rules].reverse().some(
            (r) => r.key === "join_auto_approve" && (r.value === true || r.value === "true"),
          );
          const allowed = await users.isAllowed(userId, chatId);
          const ownerId = resolveOwnerId(loadConfig());
          const title = event.chat.title ?? chatId;
          const who = `${event.from.firstName ?? "?"}${event.from.username ? ` (@${event.from.username})` : ""} id=${userId}`;
          if (autoApprove && allowed) {
            try {
              await deps.approve(Number(chatId), Number(userId));
              if (ownerId) {
                await deps.sendMessage(
                  Number(ownerId),
                  `Заявка ${who} в «${title}» одобрена автоматически (join_auto_approve).`,
                );
              }
            } catch (err: unknown) {
              console.error(
                "[telegram-bot] join auto-approve failed:",
                err instanceof Error ? err.message : err,
              );
            }
            return;
          }
          if (ownerId) {
            await deps
              .sendMessage(
                Number(ownerId),
                `Заявка на вступление: ${who} в чат «${title}». ` +
                  `Автоодобрение выключено (правило join_auto_approve).`,
              )
              .catch((err: unknown) =>
                console.error("[telegram-bot] join notify failed:", err instanceof Error ? err.message : err),
              );
          }
        },
        // Архивариус (listen_only): тихое сохранение ТЕКСТА (медиа — через processMedia).
        archiveHandler: async (msg, ctx) => {
          if (ctx.kind !== "text") return { stored: false };
          try {
            const svc = getChatArchiveService();
            const res = await archiveFromTelegram(
              msg as unknown as Parameters<typeof archiveFromTelegram>[0],
              { kind: "text" },
              svc,
              {
                download: async (fileId) => {
                  const token = loadConfig()?.telegram?.botToken;
                  if (!token) throw new Error("no botToken");
                  const dest = path.join(
                    os.tmpdir(),
                    `griha-archive-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                  );
                  return downloadTelegramFileToDisk(token, fileId, dest);
                },
              },
            );
            if (res.stored) {
              incMetric("telegram_listener_archived");
              // P0-2: best-effort lastSeen (throttle внутри).
              void setup.touchLastSeen(ctx.chatId).catch(() => undefined);
            }
            return { stored: res.stored };
          } catch (err: unknown) {
            console.error(
              "[telegram-bot] text archive failed:",
              err instanceof Error ? err.message : err,
            );
            return { stored: false };
          }
        },
      },
    );
  }
  return controller;
}

/** Owner ids shared by the bot and Mini App: config.ownerUserId / GRISHA_OWNER_ID + GRIHA_MINI_OWNER_IDS. */
function configuredOwnerIds(): string[] {
  const ids: string[] = [];
  const fromConfig = resolveOwnerId(loadConfig())?.trim();
  if (fromConfig) ids.push(fromConfig);
  for (const raw of (process.env.GRIHA_MINI_OWNER_IDS ?? "").split(",")) {
    const id = raw.trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function isTelegramOwner(userId: string | number): boolean {
  const id = String(userId).trim();
  return id.length > 0 && configuredOwnerIds().includes(id);
}

/**
 * Invite deps for Telegram-native invites (/invite, /register, /start inv_*).
 * The PWA part is optional; the bot flow works with GRIHA_SECRETARY_PWA unset.
 */
function telegramInviteDeps(): TelegramInviteDeps {
  let appBaseUrl = process.env.GRIHA_APP_URL?.trim() ?? "";
  if (!appBaseUrl) {
    try {
      const mini = process.env.GRIHA_MINI_APP_URL?.trim();
      if (mini) appBaseUrl = new URL(mini).origin;
    } catch {
      /* ignore malformed URL — invite will be code-only */
    }
  }
  return {
    openStore: () => openSecretaryStore(),
    users: getUsersService(),
    pwaEnabled: process.env.GRIHA_SECRETARY_PWA === "1",
    ...(appBaseUrl ? { appBaseUrl } : {}),
  };
}

/**
 * Bootstrap ACL при старте: legacy-whitelist → role="user", владельцы из
 * config.ownerUserId/env GRISHA_OWNER_ID/GRIHA_MINI_OWNER_IDS → role="owner" (не затирая поля).
 */
async function bootstrapUsers(): Promise<void> {
  const cfg = loadConfig();
  const users = getUsersService();
  await users.seedLegacyUsers(cfg?.telegram?.allowedUserIds);
  for (const id of configuredOwnerIds()) await users.ensureOwner(id);
  // R1: hydrate chat-setup cache до старта long polling (isConfiguredSync).
  const setup = getChatSetupService();
  setup.loadSync();
  // Миграция/repair правил completed-чатов: если у пресета нет его маркерного
  // hard-правила в SQLite — перезаписать managed-правила пресетом (идемпотентно,
  // статус НЕ трогаем). A3.
  for (const rec of await setup.list()) {
    if (rec.status !== "active" || !rec.presetId) continue;
    const presetId = rec.presetId as PresetId;
    const hard = getUserRulesService().getHardRules(rec.chatId);
    const marker = presetMarkerKey(presetId);
    if (!marker) continue;
    const needsRepair = !hard.some((r) => r.key === marker);
    if (!needsRepair) continue;
    const actorId = rec.addedByUserId ?? "system-repair";
    try {
      getUserRulesService().replaceChatManagedRules(
        rec.chatId,
        presetRulesWithActor(presetId, actorId),
        { source: `repair:${presetId}`, actorId },
      );
      recordChatPolicyFromRules(
        rec.chatId,
        [
          ...getUserRulesService().getHardRules(rec.chatId),
          ...getUserRulesService().getSoftRules(rec.chatId),
        ],
        { source: `repair:${presetId}`, actorId },
      );
      console.log(
        `[chat-setup] repaired preset rules for chatId=${rec.chatId} preset=${rec.presetId}`,
      );
    } catch (err: unknown) {
      console.error(
        `[chat-setup] repair failed for chat ${rec.chatId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

async function startBot(): Promise<boolean> {
  const token = loadConfig()?.telegram?.botToken;
  if (!token) {
    console.warn("[telegram-bot] startBot: no botToken configured");
    return false;
  }
  try {
    await bootstrapUsers();
    // U01: migrate existing chat-setup chats into the default workspace (idempotent).
    try {
      const chats = await getChatSetupService().list();
      getWorkspaceService().migrateChats(
        chats.map((c) => ({ chatId: c.chatId, title: c.chatTitle, chatType: c.chatType })),
      );
    } catch (err: unknown) {
      console.error(
        "[telegram-bot] workspace migration failed:",
        err instanceof Error ? err.message : err,
      );
    }
    getController().start(token);
    wireExpenseBriefNotify(getController());
    // P05: cleaning escalation → owner DM (buttons confirm/dismiss).
    setCleaningNotifier(async (chatId, text, extra) =>
      getController().sendNotify(chatId, text, undefined, extra?.inlineButtons),
    );
    // W10 (M4): Cron → TG доставка (P02). Единственная точка изменения
    // Telegram-слоя в wiring-этапе: регистрация sendNotify-notifier.
    // M4 (thread_id): форум-топики — message_thread_id из J5-поля thread_id.
    setCronDeliveryNotifier(async (target, text) => {
      const args = notifierArgs(target);
      await getController().sendNotify(args.chatId, text, args.messageThreadId);
    });
    // R-GR-7: фоновый воркер ретраев медиа — с ботом стартует/останавливается.
    startMediaRetry();
    // P0-3: напоминания групп — fireDue → sendNotify (active-чат).
    startReminderTick();
    if (isTelegramManagedBotsEnabled() && isTelegramManagedLiveEnabled()) {
      void getManagedPool()
        .start()
        .catch((err: unknown) =>
          console.warn(
            "[telegram-bot] managed pool start failed:",
            err instanceof Error ? err.message : err,
          ),
        );
    }
    return true;
  } catch (err: unknown) {
    console.error("[telegram-bot] startBot error:", err);
    return false;
  }
}

/**
 * §4: тихий брифинг по распознанному чеку. Только при правиле
 * notify_expense_brief=true в чате; получатель — addedByUserId настройки чата
 * или owner бота (DM). Сбой отправки молча игнорируется (не спамим в группу).
 */
function wireExpenseBriefNotify(ctl: TelegramBotController): void {
  setExpenseBriefNotifier(async (info) => {
    try {
      const rules = [
        ...getUserRulesService().getHardRules(info.chatId),
        ...getUserRulesService().getSoftRules(info.chatId),
      ];
      const enabled = [...rules].reverse().some(
        (r) => r.key === "notify_expense_brief" && (r.value === true || r.value === "true"),
      );
      if (!enabled) return;
      const rec = await getChatSetupService().get(info.chatId);
      const owner = resolveOwnerId(loadConfig());
      const addedBy =
        rec?.addedByUserId && rec.addedByUserId !== "0" ? rec.addedByUserId : undefined;
      const recipient = addedBy ?? (owner ? String(owner) : undefined);
      if (!recipient) return;
      await ctl.sendNotify(Number(recipient), formatExpenseBrief(info));
    } catch (err: unknown) {
      console.error(
        "[telegram-bot] expense brief failed:",
        err instanceof Error ? err.message : err,
      );
    }
  });
}

async function stopBot(): Promise<void> {
  await controller?.stop();
  if (managedPool) await managedPool.stop().catch(() => undefined);
  setCleaningNotifier(null);
  setCronDeliveryNotifier(null);
  stopMediaRetry();
  stopReminderTick();
}

// ── P0-3: reminders tick (fireDue → sendNotify) ──────────────────────────────
let reminderTicker: ReturnType<typeof setInterval> | null = null;

const REMINDER_TICK_MS = 30_000;

async function fireDueReminders(): Promise<void> {
  const setup = getChatSetupService();
  await getGroupReminderService().fireDue(new Date(), {
    isChatActive: (chatId) => setup.isConfiguredSync(chatId),
    isAutoRemindersEnabled: (chatId) => isAutoRemindersEnabled(chatId),
    send: async (chatId, text, threadId) => {
      const ctl = getController();
      await ctl.sendNotify(
        Number(chatId),
        `Напоминание: ${text}`,
        threadId !== undefined ? Number(threadId) : undefined,
      );
    },
  });
}

function startReminderTick(): void {
  if (reminderTicker) return;
  reminderTicker = setInterval(() => {
    void fireDueReminders().catch((err: unknown) => {
      // fireDue помечает fired ТОЛЬКО после успешного send → fail не теряет напоминание.
      logTelegramError({ operation: "group_reminder_tick", error: err });
    });
  }, REMINDER_TICK_MS);
}

function stopReminderTick(): void {
  if (reminderTicker) {
    clearInterval(reminderTicker);
    reminderTicker = null;
  }
}

/** file_id/file_unique_id из фото (самый большой размер), документа или медиа. */
function mediaFileOf(
  msg: {
    photo?: Array<{ file_id?: string; file_unique_id?: string }>;
    document?: { file_id?: string; file_unique_id?: string };
    voice?: { file_id?: string; file_unique_id?: string };
    video?: { file_id?: string; file_unique_id?: string };
    videoNote?: { file_id?: string; file_unique_id?: string };
    audio?: { file_id?: string; file_unique_id?: string };
  },
): { fileId: string; fileUniqueId?: string } | null {
  if (msg.photo && msg.photo.length > 0) {
    const last = msg.photo[msg.photo.length - 1];
    if (last.file_id) return { fileId: last.file_id, fileUniqueId: last.file_unique_id };
  }
  if (msg.document?.file_id) {
    return { fileId: msg.document.file_id, fileUniqueId: msg.document.file_unique_id };
  }
  if (msg.voice?.file_id) {
    return { fileId: msg.voice.file_id, fileUniqueId: msg.voice.file_unique_id };
  }
  if (msg.video?.file_id) {
    return { fileId: msg.video.file_id, fileUniqueId: msg.video.file_unique_id };
  }
  if (msg.videoNote?.file_id) {
    return { fileId: msg.videoNote.file_id, fileUniqueId: msg.videoNote.file_unique_id };
  }
  if (msg.audio?.file_id) {
    return { fileId: msg.audio.file_id, fileUniqueId: msg.audio.file_unique_id };
  }
  return null;
}

/**
 * Единый запуск медиа-конвейера для photo/document/voice/video/video_note/audio
 * с policy-решениями и G3-рейт-лимитом. Используется и одиночными media-updates,
 * и элементами альбома (G1).
 */
/**
 * Durable wrapper: media OCR/ingest runs as a durable `media.ocr` effect when
 * orchestration is enabled; falls back to the inline path on any failure.
 */
async function runMediaPipelineDurable(
  msg: TgMessage,
  ctx: {
    chatId: string;
    userId: string;
    kind: "photo" | "document" | "voice" | "video" | "video_note" | "audio";
    allowed: boolean;
    archive: boolean;
  },
  overrides?: { caption?: string; threadId?: string; messageId?: number },
): Promise<ProcessMediaResult | null> {
  if (!isOrchestrationEnabled()) return runMediaPipelineFor(msg, ctx, overrides);
  try {
    const orchestration = getOrchestrationService();
    const file = mediaFileOf(msg);
    const key = `media.ocr:${ctx.chatId}:${overrides?.messageId ?? msg.messageId ?? "-"}:${file?.fileUniqueId ?? file?.fileId ?? "unknown"}`;
    const result = await orchestration.runEffect(
      "media.ocr",
      key,
      { msg, ctx, overrides } as unknown as Record<string, unknown>,
      undefined,
      key,
    );
    return (result?.result ?? null) as ProcessMediaResult | null;
  } catch {
    return runMediaPipelineFor(msg, ctx, overrides);
  }
}

async function runMediaPipelineFor(
  msg: TgMessage,
  ctx: {
    chatId: string;
    userId: string;
    kind: "photo" | "document" | "voice" | "video" | "video_note" | "audio";
    allowed: boolean;
    archive: boolean;
  },
  overrides?: { caption?: string; threadId?: string; messageId?: number },
): Promise<ProcessMediaResult | null> {
  const svc = getUserRulesService();
  const rules = [...svc.getHardRules(ctx.chatId), ...svc.getSoftRules(ctx.chatId)];
  const ruleStr = (key: string): string | undefined => {
    const v = [...rules].reverse().find((r) => r.key === key)?.value;
    return typeof v === "string" ? v : undefined;
  };
  const ingestMode = ruleStr("ingest_mode") ?? "mention";
  const policy = rulesToChatPolicy(rules);

  const kindArchive =
    ctx.kind === "photo"
      ? policy.archive.photo
      : ctx.kind === "document"
        ? policy.archive.document
        : ctx.kind === "voice" || ctx.kind === "audio" || ctx.kind === "video_note" || ctx.kind === "video"
          ? policy.archive.voice
          : false;
  const kindProcess =
    ctx.kind === "photo"
      ? policy.processing.photoOcr
      : ctx.kind === "document"
        ? policy.processing.documentOcr
        : policy.processing.voiceStt;

  const caption = overrides?.caption ?? msg.caption;
  const mentioned = msg.botMentioned === true || msg.repliedToBot === true;
  const captionHint = /(чек|накладн|invoice|receipt|расход)/i.test(caption ?? "");
  const mentionIngest =
    ingestMode === "always" || (ingestMode === "mention" && (mentioned || captionHint));

  if (!ctx.allowed && !ctx.archive && !kindArchive && !kindProcess && !mentionIngest) {
    return { skipped: true };
  }

  // G3: per-chat rate limit — без vision/STT-вызова при превышении лимита.
  const limiter = getOcrRateLimiter();
  const rateOk = limiter.allow(ctx.chatId, policy.processing.maxOcrPerHour);

  // P03: cleaning photos — no OCR/expense; media is stored by the pipeline,
  // but chat_archive is skipped to keep retention (P08) clean.
  const cleaningMode = shouldUseCleaningMode({
    rules,
    kind: ctx.kind,
    threadId: overrides?.threadId ?? msg.threadId,
    mimeType: msg.document?.mime_type,
  });
  const doArchive = cleaningMode ? false : ctx.archive || kindArchive;
  const doOcrIngest = cleaningMode ? false : kindProcess || mentionIngest;

  try {
    const result = await getListenerMediaPipeline().process(
      {
        chatId: ctx.chatId,
        threadId: overrides?.threadId ?? msg.threadId,
        messageId:
          overrides?.messageId !== undefined
            ? String(overrides.messageId)
            : msg.messageId !== undefined
              ? String(msg.messageId)
              : undefined,
        fromUserId: msg.from?.id !== undefined ? String(msg.from.id) : undefined,
        caption,
        botMentioned: msg.botMentioned,
        repliedToBot: msg.repliedToBot,
        isEdited: msg.isEdited === true,
        photo: msg.photo as Array<{ file_id: string; file_unique_id?: string }> | undefined,
        document: msg.document as {
          file_id: string;
          file_unique_id?: string;
          file_name?: string;
          mime_type?: string;
        } | undefined,
        voice: msg.voice as
          | { file_id: string; file_unique_id?: string; duration?: number; mime_type?: string }
          | undefined,
        video: msg.video as
          | { file_id: string; file_unique_id?: string; duration?: number; mime_type?: string }
          | undefined,
        video_note: msg.videoNote as { file_id: string; file_unique_id?: string; duration?: number } | undefined,
        audio: msg.audio as
          | { file_id: string; file_unique_id?: string; duration?: number; mime_type?: string; file_name?: string }
          | undefined,
      },
      {
        archive: doArchive,
        ocrIngest: doOcrIngest,
        skipExtraction: !rateOk || cleaningMode,
        ocrMinBytes: policy.processing.minFileSizeBytes,
        ocrMaxBytes: policy.processing.maxFileSizeBytes,
        skipOcrIfNoHint: policy.processing.skipIfNoDocumentHint,
      },
    );
    incMetric("telegram_media_total");
    if (result.archived && !ctx.allowed) incMetric("telegram_listener_archived");
    if (result.needsReview) {
      if (ctx.kind === "voice" || ctx.kind === "audio" || ctx.kind === "video_note") {
        incMetric("telegram_stt_failed");
      } else if (ctx.kind === "photo" || ctx.kind === "document") {
        incMetric("telegram_ocr_failed");
      }
    }
    incMetric("telegram_media_processed");
    console.log(
      `[telegram-bot] media done chat=${ctx.chatId} kind=${ctx.kind} msg_id=${msg.messageId ?? "-"} ` +
        `status=${rateOk ? "processed" : "rate-limited"} cleaning=${cleaningMode} archived=${result.archived} expense=${result.ingestedExpense} confidence=${result.confidence.toFixed(2)}`,
    );
    const notify =
      result.needsReview &&
      shouldNotifyPoorOcr(rules, {
        needsReview: result.needsReview,
        confidence: result.confidence,
      })
        ? "Не удалось уверенно распознать документ. Пришлите, пожалуйста, более чёткое фото."
        : undefined;
    return {
      rawText: result.rawText,
      confidence: result.confidence,
      expenseId: result.expenseId,
      ingestedExpense: result.ingestedExpense,
      // PROMPT 7: факт архивации для outcome-трассы.
      archived: result.archived,
      notify,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const media = mediaFileOf(msg);
    if (media && mediaRetry && isTransientMediaError(message)) {
      await mediaRetry.enqueue({
        chatId: ctx.chatId,
        threadId: overrides?.threadId ?? msg.threadId,
        messageId: overrides?.messageId ?? msg.messageId,
        fileId: media.fileId,
        fileUniqueId: media.fileUniqueId,
        kind: ctx.kind,
      });
    }
    console.error("[telegram-bot] media pipeline failed (enqueued retry):", message);
    incMetric("telegram_media_failed");
    console.error(
      `[telegram-bot] media failed chat=${ctx.chatId} kind=${ctx.kind} msg_id=${msg.messageId ?? "-"} status=failed error=${message}`,
    );
    return { failed: true };
  }
}

export default function telegramBot(pi: ExtensionAPI): void {
  pool = new TelegramSessionPool({ durableQueue: isOrchestrationEnabled() });

  pi.on("session_start", () => {
    if (isOrchestrationEnabled()) {
      try {
        const orchestration = getOrchestrationService();
        orchestration.registerEffectHandler("media.ocr", async (effect) => {
          const payload = effect.payload as unknown as {
            msg: TgMessage;
            ctx: {
              chatId: string;
              userId: string;
              kind: "photo" | "document" | "voice" | "video" | "video_note" | "audio";
              allowed: boolean;
              archive: boolean;
            };
            overrides?: { caption?: string; threadId?: string; messageId?: number };
          };
          const result = await runMediaPipelineFor(payload.msg, payload.ctx, payload.overrides);
          return { result };
        });
        orchestration.registerEffectHandler("report.render", async (effect) => {
          const payload = effect.payload as unknown as {
            chatId: string;
            threadId?: string;
            userId?: string;
            mode: "summary" | "detailed" | "item_search";
            itemQuery?: string;
          };
          const result = await runExpenseReportDispatch(
            {
              chatId: payload.chatId,
              threadId: payload.threadId,
              userId: payload.userId,
              mode: payload.mode,
              itemQuery: payload.itemQuery,
            },
            { repo: getDocumentsRepository() },
          );
          return { ...result };
        });
      } catch {
        // orchestration effects are optional; inline fallback remains
      }
    }
    void startBot().then(async (started) => {
      if (!started || !pool || !isOrchestrationEnabled()) return;
      try {
        await pool.restoreDurableQueue(async (row, reply) => {
          const chatId = Number(row.meta.chatId);
          if (!Number.isFinite(chatId)) return;
          const threadId = typeof row.meta.threadId === "string" ? Number(row.meta.threadId) : undefined;
          const ctl = getController();
          if (reply.filePath) {
            await ctl.sendFileToChat({
              chatId,
              filePath: reply.filePath,
              caption: reply.documentCaption,
              threadId: Number.isFinite(threadId) ? threadId : undefined,
            });
          }
          if (reply.text.trim()) {
            await ctl.sendNotify(
              chatId,
              reply.text,
              Number.isFinite(threadId) ? threadId : undefined,
              reply.inlineButtons,
            );
          }
        });
      } catch (err: unknown) {
        logTelegramError({ operation: "restore_durable_queue", error: err });
      }
    });
  });

  pi.on("session_shutdown", async () => {
    await stopBot();
    await pool?.disposeAll();
    pool = null;
    controller = null;
  });

  pi.on("before_agent_start", async (event) => {
    const configured = Boolean(loadConfig()?.telegram?.botToken);
    const note = [
      "## Telegram-бот (long polling)",
      configured
        ? "Встроенный Telegram-бот активен. Команды: /telegram-setup (перенастройка), /telegram-status (статус), /telegram-stop, /telegram-start."
        : "Встроенный Telegram-бот есть, но не настроен. Чтобы включить: получить токен у @BotFather и выполнить /telegram-setup.",
    ].join("\n");
    return { systemPrompt: `${event.systemPrompt}\n\n${note}` };
  });

  pi.registerCommand("telegram-setup", {
    description: "Set up the Telegram bot (token + allowed users)",
    async handler(_args, ctx) {
      if (!ctx.hasUI) {
        ctx.ui.notify("Telegram setup needs interactive mode.", "error");
        return;
      }
      const cfg = loadConfig();
      if (!cfg) {
        ctx.ui.notify("No config found — run /setup first.", "error");
        return;
      }

      const token = await ctx.ui.input("Telegram bot token:", "");
      if (!token?.trim()) return;

      const usersRaw = await ctx.ui.input("Allowed user ids (comma-separated, optional):", "");
      const allowed = (usersRaw ?? "")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);

      cfg.telegram = { botToken: token.trim(), allowedUserIds: allowed };
      saveConfig(cfg);

      await stopBot();
      controller = null;
      await startBot();

      ctx.ui.notify("Telegram bot configured (long polling).", "info");
    },
  });

  pi.registerCommand("telegram-status", {
    description: "Show Telegram bot status",
    async handler() {
      const tg = loadConfig()?.telegram;
      const running = controller?.isRunning() ?? false;
      const text = !tg
        ? "Telegram bot не настроен. Используй /telegram-setup."
        : `Token: ${tg.botToken ? "set" : "missing"}\nAllowed users: ${tg.allowedUserIds?.length ?? 0}\nRunning: ${running ? "да (long polling)" : "нет"}\nActive user sessions: ${pool?.activeCount() ?? 0}`;
      pi.sendMessage({
        customType: "telegram-status",
        content: [{ type: "text", text }],
        display: true,
      });
    },
  });

  pi.registerCommand("telegram-start", {
    description: "Start Telegram long polling",
    async handler() {
      const started = await startBot();
      pi.sendMessage({
        customType: "telegram-start",
        content: [
          {
            type: "text",
            text: started
              ? "Telegram bot started (long polling)."
              : "No bot token configured — run /telegram-setup.",
          },
        ],
        display: true,
      });
    },
  });

  pi.registerCommand("telegram-stop", {
    description: "Stop Telegram long polling",
    async handler() {
      await stopBot();
      pi.sendMessage({
        customType: "telegram-stop",
        content: [{ type: "text", text: "Telegram bot stopped." }],
        display: true,
      });
    },
  });
}
