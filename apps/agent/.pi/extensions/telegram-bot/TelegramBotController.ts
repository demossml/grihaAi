import {
  TelegramBridge,
  formatTelegramHtml,
  type GrishaAgent,
  type ProcessMediaResult,
  type RulePreFilter,
  type TelegramApprovalHandler,
  type TelegramReplySender,
  type TelegramResetHandler,
  type TelegramRulesHandler,
  type TelegramSendExtra,
  type TelegramUpdateGate,
  type TgMessage,
  type TgUpdate,
} from "./TelegramBridge.js";
import {
  telegramInlineKeyboard,
  type InlineButton,
} from "../../../src/utils/telegram/session-files.js";
import fs from "node:fs";
import {
  isManagedChatType,
  normalizeTelegramUpdate,
  type TelegramUpdateKind,
} from "./normalizer.js";
import { incMetric } from "./metrics.js";
import {
  computeSendDelayMs,
  parseTelegramError,
  shouldRetrySend,
  type ParsedTelegramError,
} from "./telegram-errors.js";
import { ChatSendQueue } from "./send-queue.js";
import { TELEGRAM_MAX_FILE_BYTES } from "./file-send.js";
import {
  setTelegramFileSender,
  type TelegramFileSendInput,
  type TelegramFileSendResult,
} from "./file-send-bridge.js";
import { setTelegramPinApi } from "./pin-bridge.js";
import {
  setTelegramMiniAppSender,
  type TelegramMiniAppSendInput,
  type TelegramMiniAppSendResult,
} from "./mini-app-bridge.js";
import {
  buildMiniAppButton,
  buildMiniAppDirectUrl,
  buildMiniAppTelegramLink,
  resolveTelegramMiniAppConfig,
} from "../../../src/services/telegram/TelegramMiniAppService.js";
import { logTelegramError } from "./telegram-diagnostics.js";
import { TelegramProgressReporter } from "./telegram-progress.js";
import { TelegramStreamingService } from "../../../src/services/telegram/TelegramStreamingService.js";
import { TelegramApiExt } from "../../../src/services/telegram/TelegramApiExt.js";
import { toRichPayload, type TelegramRichMessage } from "../../../src/services/telegram/TelegramRichRenderer.js";
import {
  isTelegramEphemeralV2Enabled,
  isTelegramNativeUxEnabled,
} from "../../../src/services/telegram/flags.js";
import { emit } from "@griha/observability";
import type {
  CommandAccessDecision,
  CommandAccessInput,
} from "../../../src/services/telegram/CommandRouter.js";
import type { TelegramCommand } from "@griha/shared-types";

/** Minimal callback-query context surface (grammy `callback_query:data`). */
export interface TelegramCallbackQueryContext {
  id?: string;
  from?: { id?: number };
  data?: string;
  inlineMessageId?: string;
  message?: { chat?: { id?: number }; message_id?: number; text?: string };
  answerCallbackQuery(text?: string, extra?: { showAlert?: boolean }): Promise<unknown>;
  editMessageText(text: string, extra?: { removeKeyboard?: boolean }): Promise<unknown>;
}

/** Событие my_chat_member (бота добавили/кикнули). */
export interface TelegramChatMemberEvent {
  oldStatus: string;
  newStatus: string;
  chat: { id: number; type?: string; title?: string };
  from: { id: number };
}

/** G7: заявка на вступление в чат. */
export interface TelegramJoinRequestEvent {
  chat: { id: number; type?: string; title?: string };
  from: { id: number; firstName?: string; username?: string };
  userChatId: number;
  bio?: string;
}

export interface TelegramBusinessConnectionEvent {
  businessConnectionId: string;
  userId: string;
  canReply: boolean;
  canReadMessages: boolean;
  enabled: boolean;
}

export interface TelegramBusinessMessageEvent {
  businessConnectionId: string;
  chatId: string;
  userId: string;
  messageId?: string;
  text?: string;
}

export interface TelegramGuestMessageEvent {
  queryId: string;
  chatId: string;
  userId: string;
  text?: string;
  reply: (text: string) => Promise<unknown>;
}

export interface TelegramCommunityEvent {
  kind: "added" | "removed";
  communityId: string;
  chatId: string;
  title?: string;
  userId?: string;
}

export interface TelegramWidgetQueryEvent {
  id: string;
  userId: string;
  chatId?: string;
  chatType?: string;
  messageId?: string;
  widgetId?: string;
  data: string;
  shared: boolean;
}

export interface TelegramStoppedGenerationEvent {
  chatId: number;
  threadId?: string;
  draftId: number;
}

export interface TelegramPollAnswerEvent {
  pollId: string;
  userId: string;
  optionIds: number[];
}

export interface TelegramManagedBotEvent {
  userId: string;
  botId?: string;
  botUsername?: string;
}

/** M4 (thread_id): extra для sendMessage — messageThreadId только когда задан (1:1 иначе). */
export function sendNotifyExtra(messageThreadId?: number): { messageThreadId?: number } {
  return messageThreadId !== undefined ? { messageThreadId } : {};
}

/** Minimal surface of a grammy Bot needed for long polling. */
export interface TelegramBotLike {
  on(
    filter:
      | "message"
      | "channel_post"
      | "edited_message"
      | "edited_channel_post"
      | "callback_query:data"
      | "my_chat_member"
      | "chat_join_request"
      | "business_connection"
      | "business_message"
      | "guest_message"
      | "message:community_chat_added"
      | "message:community_chat_removed"
      | "stopped_message_generation"
      | "poll_answer"
      | "managed_bot",
    handler: ((ctx: unknown) => unknown) | ((ctx: TelegramCallbackQueryContext) => unknown),
  ): void;
  /** Global middleware (grammY bot.use); used for update types missing from grammY 1.46 filters. */
  use?(
    middleware: (ctx: unknown, next?: () => Promise<unknown>) => unknown,
  ): void;
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  api: {
    sendMessage(
      chatId: number,
      text: string,
      extra?: {
        parseMode?: "HTML";
        inlineButtons?: InlineButton[][];
        messageThreadId?: number;
      },
    ): Promise<unknown>;
    editMessageText?(
      chatId: number,
      messageId: number,
      text: string,
      extra?: { parseMode?: "HTML"; messageThreadId?: number },
    ): Promise<unknown>;
    deleteMessage?(chatId: number, messageId: number): Promise<unknown>;
    sendDocument(
      chatId: number,
      filePath: string,
      extra?: { caption?: string; messageThreadId?: number },
    ): Promise<unknown>;
    /** G2: фото из локального файла. */
    sendPhoto?(
      chatId: number,
      filePath: string,
      extra?: { caption?: string; messageThreadId?: number },
    ): Promise<unknown>;
    sendChatAction(
      chatId: number,
      action: "typing" | "upload_document",
      extra?: { messageThreadId?: number },
    ): Promise<unknown>;
    setMyCommands(
      commands: Array<{ command: string; description: string }>,
      extra?: { scope?: { type: "default" | "all_private_chats" | "all_group_chats" | "all_chat_administrators" } },
    ): Promise<unknown>;
    /** Raw Bot API call (used by Stage 3 drafts/rich/ephemeral methods). */
    raw?: (method: string, payload: Record<string, unknown>) => Promise<unknown>;
    setMessageReaction(chatId: number, messageId: number, reaction: string): Promise<unknown>;
    getChatMember(chatId: number, userId: number): Promise<{ status: string }>;
    /** G6: закрепить сообщение. */
    pinChatMessage?(chatId: number, messageId: number): Promise<unknown>;
    /** G7: approve/decline join request. */
    approveChatJoinRequest?(chatId: number, userId: number): Promise<unknown>;
    declineChatJoinRequest?(chatId: number, userId: number): Promise<unknown>;
    /** Stage 7 moderation: restrict member (only after approval). */
    restrictChatMember?(
      chatId: number,
      userId: number,
      permissions: Record<string, unknown>,
    ): Promise<unknown>;
    /** Stage 8 guest replies (Bot API 10.x takes an InlineQueryResult). */
    answerGuestQuery?(queryId: string, result: Record<string, unknown>): Promise<unknown>;
  };
}

export interface TelegramBotFactory {
  (token: string): TelegramBotLike;
}

/** Commands advertised to Telegram via setMyCommands — only real bridge commands. */
export const DEFAULT_TELEGRAM_COMMANDS: Array<{ command: string; description: string }> = [
  { command: "start", description: "Приветствие" },
  { command: "new", description: "Начать новую сессию" },
  { command: "cancel", description: "Отменить текущий ход" },
  { command: "queue", description: "Очередь сообщений: list / move / cancel" },
  { command: "usage", description: "Расход токенов по провайдерам" },
  { command: "status", description: "Статус бота" },
  { command: "rules", description: "Управление правилами пользователя" },
  { command: "groups", description: "Управление группами (DM)" },
  { command: "setup", description: "Настройка групп (DM)" },
  { command: "approve", description: "Одобрить запрос: /approve <id>" },
  { command: "deny", description: "Отклонить запрос: /deny <id>" },
  { command: "runs", description: "Запуски агента: /runs" },
  { command: "run", description: "Детали запуска: /run <id>" },
  { command: "pause", description: "Пауза запуска: /pause <id>" },
  { command: "resume", description: "Продолжить запуск: /resume <id>" },
  { command: "reject", description: "Отклонить подтверждение: /reject <id>" },
];

/** Commands that make sense only in private chats and should not be shown in group menus. */
export const TELEGRAM_DM_ONLY_COMMANDS: Record<string, true> = {
  setup: true,
  groups: true,
  pair: true,
  dashboard: true,
  approvals: true,
  runs: true,
  run: true,
  pause: true,
  resume: true,
  reject: true,
  receipts: true,
  settings: true,
  invite: true,
  managed: true,
};

export function telegramCommandsForGroup(
  commands: Array<{ command: string; description: string }>,
): Array<{ command: string; description: string }> {
  return commands.filter((c) => TELEGRAM_DM_ONLY_COMMANDS[c.command] !== true);
}

export interface TelegramBotControllerOptions {
  prefilter?: RulePreFilter;
  rulesHandler?: TelegramRulesHandler;
  /** server-side getChatMember для авторизации мутаций /rules (PROMPT 08). */
  rulesGetChatMember?: (chatId: number, userId: number) => Promise<{ status: string }>;
  resetHandler?: TelegramResetHandler;
  /** `/cancel` — отменить активный ход сессии. */
  cancelHandler?: (sessionKey: string, userId: number, chatId: string) => string | Promise<string>;
  /** `/usage` — сводка использования провайдеров. */
  usageHandler?: (userId: string) => string | Promise<string>;
  /** `/queue [list|move <from> <to>|cancel <n>]` — управление очередью хода. */
  queueHandler?: (
    args: string,
    ctx: { sessionKey: string; userId: number; chatId: string },
  ) => string | Promise<string>;
  /** Streaming/progress messages in Telegram (default true; false disables). */
  streamingProgress?: boolean;
  /** Shared approve/deny logic (approval-gate) — used by both /approve|/deny text and callback buttons. */
  approvalHandler?: TelegramApprovalHandler;
  /** Calendar & Tasks v2: callback tt:done|snooze:<id> — ACL по конкретному telegram_id. */
  taskActionHandler?: (
    action: "done" | "snooze",
    id: string,
    actorTelegramId: string,
  ) => string | Promise<string>;
  /** PR-09: canonical run/approval commands; null falls back to legacy handlers. */
  runCommandHandler?: (text: string, ctx: { userId: string; chatId: string }) => string | null | Promise<string | null>;
  /** Early ACL-проверка (UsersService) — ДО prefilter и агента. */
  aclCheck?: (userId: string, chatId: string) => boolean | Promise<boolean>;
  /** V2: единый command gate (ACL/роль/pending). */
  commandAuthorizer?: (
    input: Omit<CommandAccessInput, "command"> & { command: TelegramCommand },
  ) => CommandAccessDecision | Promise<CommandAccessDecision>;
  /** V2: session key builder (shared group / per-user). */
  sessionKeyBuilder?: (input: {
    userId: number;
    chatId: number;
    chatType: string;
    threadId?: string;
  }) => string;
  /** V2: observe inbound message from a group before gate (discovery/pending). */
  onGroupSeen?: (input: {
    chatId: string;
    chatType: string;
    chatTitle?: string;
    userId?: string;
    updateId?: number;
  }) => void | Promise<void>;
  /** V2: service message (migrate_to_chat_id / membership changes). */
  onServiceMessage?: (input: {
    chatId: string;
    updateId?: number;
    migrateToChatId?: string;
    newChatMembers?: Array<{ id: number }>;
    leftChatMemberId?: string;
  }) => void | Promise<void>;
  /** V2: Telegram chat picker result in DM. */
  onChatShared?: (input: {
    chatId: string;
    title?: string;
    username?: string;
    userId: string;
  }) => void | Promise<void>;
  /** Прямой handler /users ... (UsersService + canManage guard). */
  usersCommandHandler?: (
    args: string,
    ctx: { chatId: string; userId: string },
  ) => string | Promise<string>;
  /** Прямой handler /setup ... (DM-only, шлёт keyboard). */
  setupCommandHandler?: (
    args: string,
    ctx: { chatId: string; userId: string; isPrivate: boolean },
    send: TelegramReplySender,
    deps: {
      /** Проверка реального статуса actor в чате (getChatMember). */
      getChatMember: (chatId: number, userId: number) => Promise<{ status: string }>;
    },
  ) => string | Promise<string>;
  /** D9: подсказка в /start про pending-группы. */
  pendingGroupsHint?: (userId: string) => string | Promise<string>;
  /** D3: STT-транскрипция голосового до агента. */
  transcribeVoice?: (
    fileId: string,
    meta: { chatId: string; userId: string },
  ) => Promise<string>;
  /** Перехват custom-текста онбординга в DM (true → не звать агента). */
  customSetupInterceptor?: (
    input: { userId: string; chatId: string; text: string; isPrivate: boolean },
    send: TelegramReplySender,
  ) => Promise<boolean>;
  /** Обработчик cs:-callbacks (чат-онбординг). */
  setupCallbackHandler?: (
    data: string,
    ctx: TelegramCallbackQueryContext,
    deps: {
      /** Проверка реального статуса actor в чате (getChatMember). */
      getChatMember: (chatId: number, userId: number) => Promise<{ status: string }>;
    },
  ) => Promise<boolean>;
  /** S6: прямой handler /groups | /group <chatId> (DM-only, canManage). */
  groupsCommandHandler?: (
    args: string,
    ctx: { chatId: string; userId: string; isPrivate: boolean },
    send: TelegramReplySender,
  ) => string | Promise<string>;
  /** S6: callback g:... (карточка группы: сценарий/архив/активировать). */
  groupsCallbackHandler?: (
    data: string,
    ctx: TelegramCallbackQueryContext,
  ) => Promise<boolean>;
  /** P05: callback cl:<checkId>:confirm|dismiss (ACL canManage — внутри handler'а). */
  cleaningCallbackHandler?: (
    data: string,
    ctx: TelegramCallbackQueryContext,
  ) => Promise<boolean>;
  /** Обработчик «бота добавили в чат» (онбординг). */
  chatMemberHandler?: (
    event: TelegramChatMemberEvent,
    deps: {
      sendMessage: (
        chatId: number,
        text: string,
        extra?: { parseMode?: "HTML"; inlineButtons?: InlineButton[][] },
      ) => Promise<unknown>;
    },
  ) => Promise<void>;
  /** Единый медиа-конвейер (photo/document/voice/video/audio): OCR/STT → archive → expenses до агента. */
  processMedia?: (
    msg: TgMessage,
    ctx: {
      chatId: string;
      userId: string;
      kind: "photo" | "document" | "voice" | "video" | "video_note" | "audio";
      allowed: boolean;
      archive: boolean;
    },
  ) => Promise<ProcessMediaResult | null>;
  /** G1: окно буфера альбома. */
  albumBufferMs?: number;
  /** G1: обработка альбома одним batch'ем. */
  processMediaAlbum?: (
    batch: import("./media-group-buffer.js").AlbumBatch,
    ctx: {
      chatId: string;
      userId: string;
      threadId?: string;
      allowed: boolean;
      archive: boolean;
      suppressReply: boolean;
      rulesContext: string;
    },
  ) => Promise<ProcessMediaResult | null>;
  /** G6: /pin handler. */
  pinHandler?: (ctx: { chatId: string; userId: string; messageId?: number }) => Promise<string>;
  /** G7: заявка на вступление (chat_join_request). */
  joinRequestHandler?: (
    event: TelegramJoinRequestEvent,
    deps: {
      sendMessage: (chatId: number, text: string, extra?: { parseMode?: "HTML" }) => Promise<unknown>;
      approve: (chatId: number, userId: number) => Promise<unknown>;
      decline: (chatId: number, userId: number) => Promise<unknown>;
    },
  ) => Promise<void>;
  /** G11: /status для admin (метрики). */
  statusHandler?: (userId: string) => string | Promise<string>;
  /** V2: /diagnose [chatId] — capabilities/privacy diagnostics. */
  diagnoseHandler?: (
    args: string,
    ctx: { chatId: string; userId: string; chatType: string },
  ) => string | Promise<string>;
  /** V2: /pair <code> — claim one-time pairing code. */
  pairHandler?: (
    args: string,
    ctx: { chatId: string; userId: string; chatType: string },
  ) => string | Promise<string>;
  /** V2: /visibility <mode> — explicit chat visibility mode. */
  visibilityHandler?: (
    args: string,
    ctx: { chatId: string; userId: string; chatType: string },
  ) => string | Promise<string>;
  /** system_update: /update [status] — private-only, owner. */
  updateCommandHandler?: (
    args: string,
    ctx: { chatId: string; userId: string; isPrivate: boolean },
  ) => string | Promise<string>;
  /** G4: bot username для deep links. */
  botUsername?: string;
  /** Архивариус: сохранить текст/медиа в chat_archive (тихо, без ack). */
  archiveHandler?: (
    msg: TgMessage,
    ctx: {
      chatId: string;
      userId: string;
      kind: "text" | "photo" | "document" | "voice" | "video" | "video_note" | "audio";
    },
  ) => Promise<{ stored: boolean; notify?: string }>;
  /** Group Runtime Contract: единая подготовка хода (configured → rules → prefilter). */
  prepareTurn?: (
    input: import("./group-runtime.js").PrepareTurnInput,
  ) => import("./group-runtime.js").PrepareTurnResult;
  /** S2: тихий детект явных напоминаний (без LLM). Не пишет в чат. */
  detectReminder?: (input: {
    chatId: string;
    userId: string;
    text: string;
    threadId?: string;
    messageId?: string;
    displayName?: string;
    isGroup: boolean;
  }) => void | Promise<void>;
  /** R7: upsert участника группы (после gate, каждый group message). */
  participantUpsert?: (input: {
    chatId: string;
    userId: string;
    displayName?: string;
    isGroup: boolean;
  }) => void | Promise<void>;
  /** Stage 4: observe inbound group text for decision ledger extraction. */
  onGroupMessage?: (input: {
    chatId: string;
    userId: string;
    text: string;
    threadId?: string;
    messageId?: string;
    displayName?: string;
    isGroup: boolean;
  }) => void | Promise<void>;
  /** self-инфо бота (id/username) для расчёта mention/reply флагов. */
  getBotSelf?: () => { id: number; username?: string } | undefined;
  /** R1: false → pending-группа silent (ChatSetupService.isConfiguredSync). */
  getGroupConfigured?: (chatId: string) => boolean;
  /** Title refresh: best-effort обновление chatTitle из inbound update (без getChat). */
  updateChatMeta?: (chatId: string, title: string) => void | Promise<void>;
  /** Advertised bot commands (defaults to DEFAULT_TELEGRAM_COMMANDS). */
  commands?: Array<{ command: string; description: string }>;
  /** Send retry policy (injectable for tests). */
  sendRetry?: {
    maxAttempts?: number;
    /** Optional override; receives attempt + parsed error. */
    delayMs?: (attempt: number, parsed: ParsedTelegramError) => number;
  };
  /** Delay between long-polling reconnects. */
  reconnectDelayMs?: number;
  /** Injectable sleep (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** PROMPT 6: idempotency gate по update_id (claim/lease + markDone). */
  updateGate?: TelegramUpdateGate;
  /** Stage 8: Business connection update. */
  onBusinessConnection?: (event: TelegramBusinessConnectionEvent) => void | Promise<void>;
  /** Stage 8: Business message update. */
  onBusinessMessage?: (event: TelegramBusinessMessageEvent) => void | Promise<void>;
  /** Stage 8: Guest message update. */
  onGuestMessage?: (event: TelegramGuestMessageEvent) => void | Promise<void>;
  /** Stage 8: Community chat added/removed. */
  onCommunityChange?: (event: TelegramCommunityEvent) => void | Promise<void>;
  /** Stage 10: Widget queries from sendWidget messages. */
  onWidgetQuery?: (event: TelegramWidgetQueryEvent) => void | Promise<void>;
  /** Stage 10: User pressed Stop on a streamed draft. */
  onStoppedGeneration?: (event: TelegramStoppedGenerationEvent) => void | Promise<void>;
  /** Stage 10: Poll answer / vote update. */
  onPollAnswer?: (event: TelegramPollAnswerEvent) => void | Promise<void>;
  /** Stage 10: Managed bot created/token changed. */
  onManagedBot?: (event: TelegramManagedBotEvent) => void | Promise<void>;
  /** Stage 10: native commands (/dashboard, /settings, /invite, /poll, /managed). */
  nativeCommandHandler?: (
    command: string,
    args: string,
    ctx: { chatId: string; userId: string; chatType: string; threadId?: string; displayName?: string },
  ) => Promise<string | null>;
  /** Stage 7: moderation evaluation hook (dry-run decisions by default). */
  moderationCheck?: (input: {
    chatId: string;
    threadId?: string;
    messageId: string;
    userId: string;
    text?: string;
  }) => void | Promise<void>;
  /** Called when a bot API instance is created (moderation executor wiring). */
  onBotApi?: (api: TelegramBotLike["api"]) => void;
}

const DEFAULT_RECONNECT_DELAY_MS = 10_000;
const DEFAULT_SEND_MAX_ATTEMPTS = 5;

/** Telegram-лимит sendMessage: текст длиннее 4096 отклоняется API. */
export const MAX_TELEGRAM_MESSAGE_LENGTH = 4096;
/** Целевой размер чанка сырого текста — с запасом на HTML-теги после форматирования. */
export const SPLIT_TARGET_LENGTH = 4000;

/**
 * Разбивает СЫРОЙ (до formatTelegramHtml) текст на чанки по границам абзацев,
 * затем предложений. Критерий — длина УЖЕ ОТФОРМАТИРОВАННОГО кандидата ≤
 * Telegram-лимита, поэтому добавление тегов разметки не выталкивает чанк за
 * 4096. Слишком длинное предложение режется жёстко по `target` сырых символов
 * (патологический случай; в обычном тексте не встречается).
 */
export function splitTelegramText(text: string, target = SPLIT_TARGET_LENGTH): string[] {
  if (formatTelegramHtml(text).length <= MAX_TELEGRAM_MESSAGE_LENGTH) return [text];

  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const units: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= target) {
      units.push(paragraph);
      continue;
    }
    const sentences =
      paragraph.match(/[^.!?…]+[.!?…]+\s*|[^.!?…]+$/g)?.map((s) => s.trim()).filter((s) => s.length > 0) ??
      [paragraph];
    for (const sentence of sentences) {
      if (formatTelegramHtml(sentence).length <= MAX_TELEGRAM_MESSAGE_LENGTH) {
        units.push(sentence);
      } else {
        for (let i = 0; i < sentence.length; i += target) {
          units.push(sentence.slice(i, i + target));
        }
      }
    }
  }

  const chunks: string[] = [];
  let current = "";
  for (const unit of units) {
    const candidate = current.length === 0 ? unit : `${current}\n\n${unit}`;
    if (
      current.length === 0 ||
      formatTelegramHtml(candidate).length <= MAX_TELEGRAM_MESSAGE_LENGTH
    ) {
      current = candidate;
    } else {
      chunks.push(current);
      current = unit;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Owns a long-polling Telegram bot: wires incoming messages to the bridge,
 * starts/stops polling. The bot is created via an injected factory so the
 * lifecycle is unit-testable without a real token.
 *
 * Long polling runs in a reconnect loop: Telegram из РФ доступен нестабильно
 * (РКН блокирует IP), поэтому при сбое start() бот пересоздаётся и пробует
 * снова, а не сдаётся после первой ошибки. Отправка идёт с ретраями, потому
 * что grammy не ретраит HTTP 502 от прокси.
 */
export class TelegramBotController {
  private bot: TelegramBotLike | null = null;
  private running = false;
  /** Per-chat очередь исходящих sendMessage/sendDocument (не глобальная). */
  private readonly sendQueue = new ChatSendQueue();
  /** Throttled progress message per chat/thread; uses this.bot at call time. */
  private readonly progressReporter = new TelegramProgressReporter({
    send: async (chatId, text, threadId) => {
      if (!this.bot) return undefined;
      const msg = await this.bot.api.sendMessage(
        chatId,
        text,
        threadId !== undefined ? { messageThreadId: Number(threadId) } : undefined,
      );
      if (msg && typeof msg === "object" && "message_id" in msg) {
        const messageId = Number((msg as { message_id?: unknown }).message_id);
        return Number.isFinite(messageId) ? messageId : undefined;
      }
      return undefined;
    },
    edit: async (chatId, messageId, text) => {
      await this.bot?.api.editMessageText?.(chatId, messageId, text);
    },
    delete: async (chatId, messageId) => {
      await this.bot?.api.deleteMessage?.(chatId, messageId);
    },
  });

  /** Stage 3 native drafts with automatic fallback to progressReporter. */
  private readonly streaming = new TelegramStreamingService({
    native: {
      sendDraft: async (chatId, draftId, text, threadId, opts) => {
        const raw = this.bot?.api.raw;
        if (!raw) throw new Error("raw Telegram API unavailable");
        const ext = new TelegramApiExt(raw);
        await ext.sendMessageDraft(chatId, draftId, text, {
          ...(threadId !== undefined ? { messageThreadId: Number(threadId) } : {}),
          ...(opts?.canStop !== undefined ? { canStop: opts.canStop } : {}),
          ...(opts?.keepOnStop !== undefined ? { keepOnStop: opts.keepOnStop } : {}),
        });
      },
      sendRichDraft: async (chatId, draftId, rich, threadId, opts) => {
        const raw = this.bot?.api.raw;
        if (!raw) throw new Error("raw Telegram API unavailable");
        const ext = new TelegramApiExt(raw);
        await ext.sendRichMessageDraft(chatId, draftId, rich, {
          ...(threadId !== undefined ? { messageThreadId: Number(threadId) } : {}),
          ...(opts?.canStop !== undefined ? { canStop: opts.canStop } : {}),
          ...(opts?.keepOnStop !== undefined ? { keepOnStop: opts.keepOnStop } : {}),
        });
      },
    },
    fallback: {
      update: (chatId, threadId, text) => this.progressReporter.update(chatId, threadId, text),
      finish: (chatId, threadId) => this.progressReporter.finish(chatId, threadId),
      sendPartial: async (chatId, threadId, text) => {
        if (!this.bot) return;
        await this.bot.api.sendMessage(chatId, formatTelegramHtml(text), {
          parseMode: "HTML",
          ...(threadId !== undefined ? { messageThreadId: Number(threadId) } : {}),
        });
      },
    },
    throttleMs: 400,
  });

  constructor(
    private readonly agent: GrishaAgent,
    private readonly allowedUserIds: number[],
    private readonly botFactory: TelegramBotFactory,
    private readonly options?: TelegramBotControllerOptions,
  ) {
    // Инструмент send_file в субсессиях шлёт файлы через ЭТОТ контроллер
    // (текущий bot instance + per-chat очередь + retry). Метод читает this.bot
    // в момент вызова, поэтому регистрация в конструкторе валидна при реконнектах.
    setTelegramFileSender((input) => this.sendFileToChat(input));
    setTelegramMiniAppSender((input) => this.sendMiniAppToChat(input));
    // G6: /pin — тот же паттерн (текущий bot instance).
    setTelegramPinApi(async (chatId, messageId) => {
      if (!this.bot?.api.pinChatMessage) return false;
      await this.bot.api.pinChatMessage(chatId, messageId);
      return true;
    });
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Тихий outbound notify (expense brief → owner DM): текущий bot instance +
   * per-chat очередь + retry. Plain text, без кнопок. Если бот не поднят —
   * молча пропускаем (уведомление не критично).
   */
  async sendNotify(
    chatId: number,
    text: string,
    messageThreadId?: number,
    inlineButtons?: InlineButton[][],
  ): Promise<boolean> {
    if (!this.bot) return false;
    let ok = false;
    await this.sendQueue.enqueue(chatId, async () => {
      const extra = {
        ...sendNotifyExtra(messageThreadId),
        ...(inlineButtons ? { inlineButtons } : {}),
      };
      ok = await this.sendWithRetry(
        () => this.bot!.api.sendMessage(chatId, text, extra),
        "sendNotify",
      );
    });
    return ok;
  }

  /**
   * Отправка кнопки Mini App (Пульт Гриши): в личке — web_app, в группе —
   * URL-кнопка t.me/<bot>/<app>?startapp=... . Возвращает итоговый URL.
   */
  async sendMiniAppToChat(input: TelegramMiniAppSendInput): Promise<TelegramMiniAppSendResult> {
    if (!this.bot) return { ok: false, error: "Telegram-бот сейчас не запущен" };
    const botUsername =
      this.options?.getBotSelf?.()?.username ?? process.env.TELEGRAM_BOT_USERNAME;
    const config = resolveTelegramMiniAppConfig({ botUsername });
    if (!config) {
      return { ok: false, error: "Mini App не настроен (GRIHA_MINI_APP_URL)" };
    }
    const buttonText = input.buttonText ?? input.text;
    const button = buildMiniAppButton({
      chatType: input.chatType,
      config,
      ...(input.route !== undefined ? { route: input.route } : {}),
      ...(buttonText !== undefined ? { text: buttonText } : {}),
    });
    const directUrl = buildMiniAppDirectUrl(config, input.route);
    if (!button) {
      return { ok: false, error: `Не удалось построить кнопку Mini App. Ссылка: ${directUrl}` };
    }
    const url =
      button.webAppUrl ?? button.url ?? buildMiniAppTelegramLink(config, input.route) ?? directUrl;
    const messageText = input.caption?.trim() || input.text?.trim() || "Открыть Пульт Гриши";
    let ok = false;
    let messageId: number | undefined;
    await this.sendQueue.enqueue(input.chatId, async () => {
      ok = await this.sendWithRetry(
        async () => {
          const sent = await this.bot!.api.sendMessage(input.chatId, messageText, {
            parseMode: "HTML",
            ...(input.threadId !== undefined ? { messageThreadId: Number(input.threadId) } : {}),
            inlineButtons: [[button]],
          });
          if (sent && typeof sent === "object" && "message_id" in sent && typeof sent.message_id === "number") {
            messageId = sent.message_id;
          }
        },
        "sendMiniApp",
      );
    });
    const buttonKind: "web_app" | "url" = button.webAppUrl ? "web_app" : "url";
    return ok
      ? { ok: true, url, buttonKind, ...(messageId !== undefined ? { messageId } : {}) }
      : { ok: false, url, error: "sendMessage failed" };
  }

  private sleep(ms: number): Promise<void> {
    if (this.options?.sleep) return this.options.sleep(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  start(token: string): void {
    if (this.running) return;
    this.running = true;
    void this.pollLoop(token);
  }

  /**
   * Publish the command menu to Telegram for private chats and groups.
   * Telegram keeps the previous menu when this call fails, so retry instead of
   * relying on a single fire-and-forget request during unstable startup.
   */
  private async advertiseCommands(bot: TelegramBotLike): Promise<void> {
    const commands = this.options?.commands ?? DEFAULT_TELEGRAM_COMMANDS;
    const groupCommands = telegramCommandsForGroup(commands);
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (!this.running) return;
      try {
        await bot.api.setMyCommands(commands);
        await bot.api.setMyCommands(groupCommands, { scope: { type: "all_group_chats" } });
        console.log(
          `[telegram-bot] commands advertised: default=${commands.length}, group=${groupCommands.length}`,
        );
        return;
      } catch (err: unknown) {
        console.error(
          `[telegram-bot] setMyCommands failed (attempt ${attempt}/${maxAttempts}):`,
          err instanceof Error ? err.message : err,
        );
        if (attempt < maxAttempts) await this.sleep(1000 * attempt);
      }
    }
  }

  /**
   * Long-polling loop with automatic reconnect. Exits only when stop() is
   * called (running=false) — an error in bot.start() leads to a recreated bot
   * after a delay, never to a silently dead controller.
   */
  private async pollLoop(token: string): Promise<void> {
    while (this.running) {
      const bot = this.botFactory(token);
      this.bot = bot;
      try {
        this.options?.onBotApi?.(bot.api);
      } catch (err: unknown) {
        console.warn("[telegram-bot] onBotApi failed:", err instanceof Error ? err.message : err);
      }

      const bridge = new TelegramBridge(
        this.allowedUserIds,
        this.agent,
        // Per-chat очередь: бурст в один chat_id сериализуется (меньше 429),
        // разные чаты не блокируют друг друга.
        async (chatId, text, filePath, extra) =>
          this.sendQueue.enqueue(chatId, () => this.sendReply(bot, chatId, text, filePath, extra)),
        {
          prefilter: this.options?.prefilter,
          rulesHandler: this.options?.rulesHandler,
          rulesGetChatMember: (chatId, userId) => bot.api.getChatMember(chatId, userId),
          resetHandler: this.options?.resetHandler,
          cancelHandler: this.options?.cancelHandler,
          usageHandler: this.options?.usageHandler,
          queueHandler: this.options?.queueHandler,
          progressHandler: ({ chatId, threadId, text }) => {
            if (this.options?.streamingProgress === false) return;
            if (isTelegramNativeUxEnabled()) {
              void this.streaming.update(chatId, threadId, text, chatId > 0 ? "private" : "group");
              return;
            }
            void this.progressReporter.update(chatId, threadId, text);
          },
          approvalHandler: this.options?.approvalHandler,
          runCommandHandler: this.options?.runCommandHandler,
          // Индикатор «печатает…» перед тем, как агент начнёт отвечать.
          beforeAgent: (chatId) => {
            void bot.api
              .sendChatAction(chatId, "typing")
              .catch((err: unknown) => console.error("[telegram-bot] sendChatAction failed:", err));
          },
          // Реакция на исходное сообщение — только тривиальные подтверждения
          // (например, 👍 на принятом контакте), не заменяет ответы агента.
          react: (chatId, messageId, emoji) => {
            void bot.api
              .setMessageReaction(chatId, messageId, emoji)
              .catch((err: unknown) => console.error("[telegram-bot] setMessageReaction failed:", err));
          },
          aclCheck: this.options?.aclCheck,
          usersCommandHandler: this.options?.usersCommandHandler,
          setupCommandHandler: this.options?.setupCommandHandler
            ? (args, ctx, send) => {
                const handler = this.options?.setupCommandHandler;
                if (!handler) return "Настройка временно недоступна.";
                return handler(args, ctx, send, {
                  getChatMember: (chatId, userId) => bot.api.getChatMember(chatId, userId),
                });
              }
            : undefined,
          groupsCommandHandler: this.options?.groupsCommandHandler,
          pendingGroupsHint: this.options?.pendingGroupsHint,
          transcribeVoice: this.options?.transcribeVoice,
          customSetupInterceptor: this.options?.customSetupInterceptor,
          processMedia: this.options?.processMedia,
          albumBufferMs: this.options?.albumBufferMs,
          processMediaAlbum: this.options?.processMediaAlbum,
          pinHandler: this.options?.pinHandler,
          statusHandler: this.options?.statusHandler,
          diagnoseHandler: this.options?.diagnoseHandler,
          pairHandler: this.options?.pairHandler,
          visibilityHandler: this.options?.visibilityHandler,
          nativeCommandHandler: this.options?.nativeCommandHandler,
          updateCommandHandler: this.options?.updateCommandHandler,
          botUsername: this.options?.botUsername,
          archiveHandler: this.options?.archiveHandler,
          prepareTurn: this.options?.prepareTurn,
          detectReminder: this.options?.detectReminder,
          participantUpsert: this.options?.participantUpsert,
          onGroupMessage: this.options?.onGroupMessage,
          // PROMPT 6: idempotency gate + метрики (duplicates/reclaim/agent).
          updateGate: this.options?.updateGate,
          onMetric: (name) => incMetric(name),
          // Typing heartbeat: тот же thread, что у входящего сообщения.
          sendChatAction: (chatId, action, extra) => bot.api.sendChatAction(chatId, action, extra),
          commandAuthorizer: this.options?.commandAuthorizer,
          sessionKeyBuilder: this.options?.sessionKeyBuilder,
          onChatShared: this.options?.onChatShared,
        },
      );

      // Bot API 10.4 widget_query/shared_widget_query are not L1 filters in
      // grammY 1.46.0. Intercept them in global middleware instead of
      // bot.on("widget_query"), which throws before polling starts.
      bot.use?.((ctx: unknown, next?: () => Promise<unknown>) => {
        if (ctx && typeof ctx === "object") {
          const update = (ctx as { update?: Record<string, unknown> }).update;
          if (update?.widget_query || update?.shared_widget_query) {
            const event = this.toWidgetQueryEvent(ctx, Boolean(update.shared_widget_query));
            if (event) {
              void Promise.resolve(this.options?.onWidgetQuery?.(event)).catch(() => undefined);
            }
          }
        }
        return next?.();
      });

      for (const filter of ["message", "channel_post", "edited_message", "edited_channel_post"] as const) {
        bot.on(filter, (ctx: unknown) => {
          void this.handleTelegramUpdate(ctx, filter, bridge).catch((err: unknown) => {
            console.error(
              "[telegram-bot] update dispatch failed:",
              err instanceof Error ? err.message : err,
            );
          });
        });
      }

      bot.on("my_chat_member", (ctx: unknown) => {
        const event = this.toChatMemberEvent(ctx);
        if (!event) {
          console.log("[telegram-bot] my_chat_member: unparseable update (ignored)");
          return;
        }
        // FR-9: лог события ДО обработки (отладка онбординга без «вслепую»).
        console.log(
          `[telegram-bot] my_chat_member: old=${event.oldStatus} new=${event.newStatus} ` +
            `chat=${event.chat.id} actor=${event.from.id}`,
        );
        void (async () => {
          try {
            await this.options?.chatMemberHandler?.(event, {
              // Исходящий онбординг — тоже через per-chat очередь.
              sendMessage: (chatId, text, extra) =>
                this.sendQueue.enqueue(chatId, async () => {
                  await bot.api.sendMessage(chatId, text, {
                    parseMode: "HTML",
                    inlineButtons: extra?.inlineButtons,
                  });
                }),
            });
            console.log(`[telegram-bot] my_chat_member handled for chat ${event.chat.id}`);
          } catch (err: unknown) {
            console.error(
              "[telegram-bot] chat member handler failed:",
              err instanceof Error ? err.message : err,
            );
          }
        })();
      });

      bot.on("callback_query:data", (ctx: TelegramCallbackQueryContext) => {
        void this
          .handleCallbackQuery(ctx)
          .catch((err: unknown) => {
            console.error(
              "[telegram-bot] callback_query handling failed:",
              err instanceof Error ? err.message : err,
            );
          });
      });

      // G7: заявка на вступление в группу/канал.
      bot.on("chat_join_request", (ctx: unknown) => {
        const event = this.toJoinRequestEvent(ctx);
        if (!event) return;
        void (async () => {
          try {
            await this.options?.joinRequestHandler?.(event, {
              sendMessage: (chatId, text, extra) =>
                bot.api.sendMessage(chatId, text, {
                  ...(extra?.parseMode ? { parseMode: extra.parseMode } : {}),
                }),
              approve: (chatId, userId) =>
                bot.api.approveChatJoinRequest
                  ? bot.api.approveChatJoinRequest(chatId, userId)
                  : Promise.reject(new Error("approveChatJoinRequest unavailable")),
              decline: (chatId, userId) =>
                bot.api.declineChatJoinRequest
                  ? bot.api.declineChatJoinRequest(chatId, userId)
                  : Promise.reject(new Error("declineChatJoinRequest unavailable")),
            });
          } catch (err: unknown) {
            console.error(
              "[telegram-bot] chat_join_request handler failed:",
              err instanceof Error ? err.message : err,
            );
          }
        })();
      });

      // Stage 8: Business / Guest / Communities update handlers.
      bot.on("business_connection", (ctx: unknown) => {
        const event = this.toBusinessConnectionEvent(ctx);
        if (event) void Promise.resolve(this.options?.onBusinessConnection?.(event)).catch(() => undefined);
      });
      bot.on("business_message", (ctx: unknown) => {
        const event = this.toBusinessMessageEvent(ctx);
        if (event) void Promise.resolve(this.options?.onBusinessMessage?.(event)).catch(() => undefined);
      });
      bot.on("guest_message", (ctx: unknown) => {
        const event = this.toGuestMessageEvent(ctx, bot);
        if (event) void Promise.resolve(this.options?.onGuestMessage?.(event)).catch(() => undefined);
      });
      // community_chat_added/removed are Message service fields in Bot API;
      // in grammY they are L2 filters (`message:<field>`), not L1 updates.
      bot.on("message:community_chat_added", (ctx: unknown) => {
        const event = this.toCommunityEvent(ctx, "added");
        if (event) void Promise.resolve(this.options?.onCommunityChange?.(event)).catch(() => undefined);
      });
      bot.on("message:community_chat_removed", (ctx: unknown) => {
        const event = this.toCommunityEvent(ctx, "removed");
        if (event) void Promise.resolve(this.options?.onCommunityChange?.(event)).catch(() => undefined);
      });

      // Stage 10: Bot API 10.x stop / polls / managed bots (widgets are
      // handled by the global middleware above).
      bot.on("stopped_message_generation", (ctx: unknown) => {
        const event = this.toStoppedGenerationEvent(ctx);
        if (!event) return;
        void (async () => {
          const handled = await this.streaming
            .handleStoppedGeneration({
              chatId: event.chatId,
              ...(event.threadId !== undefined ? { threadId: event.threadId } : {}),
              draftId: event.draftId,
            })
            .catch(() => false);
          await this.options?.onStoppedGeneration?.(event);
          if (!handled && this.options?.onStoppedGeneration === undefined) {
            console.warn("[telegram-bot] stopped_message_generation for unknown draft");
          }
        })();
      });
      bot.on("poll_answer", (ctx: unknown) => {
        const event = this.toPollAnswerEvent(ctx);
        if (event) void Promise.resolve(this.options?.onPollAnswer?.(event)).catch(() => undefined);
      });
      bot.on("managed_bot", (ctx: unknown) => {
        const event = this.toManagedBotEvent(ctx);
        if (event) void Promise.resolve(this.options?.onManagedBot?.(event)).catch(() => undefined);
      });

      // Рекламируем реально существующие команды (меню в поле ввода Telegram).
      // Fire-and-forget: не задерживаем bot.start() (контракт start() синхронный).
      // При нестабильной сети/прокси setMyCommands может упасть на старте —
      // поэтому повторяем с backoff и отдельно задаём меню для групп.
      void this.advertiseCommands(bot);

      try {
        console.log("[telegram-bot] long polling started");
        await bot.start();
        // bot.start() resolved — normal stop via stop().
        this.bot = null;
        return;
      } catch (err: unknown) {
        const reason =
          err instanceof Error
            ? `${err.name}: ${err.message}${err.stack ? `\n${err.stack}` : ""}`
            : String(err);
        this.bot = null;
        if (!this.running) return;
        const delay = this.options?.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
        console.error(
          `[telegram-bot] long polling failed, recreating bot in ${delay}ms: ${reason}`,
        );
        await this.sleep(delay);
      }
    }
  }

  /**
   * Inline-кнопка «Одобрить/Отклонить»: разбор callbackData "approve:<id>"/"deny:<id>",
   * та же общая функция, что и у текстовых команд /approve//deny, затем
   * answerCallbackQuery + снятие клавиатуры с исходного сообщения.
   */
  private async handleCallbackQuery(ctx: TelegramCallbackQueryContext): Promise<void> {
    // Chat-setup (cs:...) — пермишены внутри обработчика (canManage/addedBy +
    // getChatMember), legacy-whitelist к ним не применяется.
    if ((ctx.data ?? "").startsWith("cs:") && this.options?.setupCallbackHandler) {
      const handled = await this.options.setupCallbackHandler(ctx.data as string, ctx, {
        getChatMember: (chatId, userId) => {
          const bot = this.bot;
          if (!bot) return Promise.reject(new Error("bot not running"));
          return bot.api.getChatMember(chatId, userId);
        },
      });
      if (handled) return;
    }
    // S6: карточка группы (g:...) — guard canManage внутри handler'а.
    if ((ctx.data ?? "").startsWith("g:") && this.options?.groupsCallbackHandler) {
      const handled = await this.options.groupsCallbackHandler(ctx.data as string, ctx);
      if (handled) return;
    }
    // P05: cleaning confirm/dismiss — guard canManage внутри handler'а.
    if ((ctx.data ?? "").startsWith("cl:") && this.options?.cleaningCallbackHandler) {
      const handled = await this.options.cleaningCallbackHandler(ctx.data as string, ctx);
      if (handled) return;
    }
    const userId = ctx.from?.id;
    if (userId === undefined) {
      await ctx.answerCallbackQuery("Недоступно.").catch(() => undefined);
      return;
    }
    // D4: единый источник ACL — UsersService (aclCheck). allowedUserIds —
    // только legacy fallback, когда aclCheck не настроен.
    const callbackChatId = String(ctx.message?.chat?.id ?? userId);
    const allowed = this.options?.aclCheck
      ? await this.options.aclCheck(String(userId), callbackChatId)
      : this.allowedUserIds.includes(userId);
    if (!allowed) {
      await ctx.answerCallbackQuery("Недоступно.").catch(() => undefined);
      return;
    }
    const taskMatch = /^tt:(done|snooze):(.+)$/.exec(ctx.data ?? "");
    if (taskMatch && this.options?.taskActionHandler) {
      const message = await Promise.resolve(
        this.options.taskActionHandler(
          taskMatch[1] as "done" | "snooze",
          taskMatch[2] as string,
          String(userId),
        ),
      ).catch(() => "Не удалось выполнить действие.");
      await ctx.answerCallbackQuery(message).catch(() => undefined);
      const original = ctx.message?.text?.trim() ?? "";
      await ctx
        .editMessageText(original ? `${original}\n\n${message}` : message, { removeKeyboard: true })
        .catch(() => undefined);
      return;
    }
    const match = /^(approve|deny):(.+)$/.exec(ctx.data ?? "");
    if (!match || !this.options?.approvalHandler) {
      await ctx.answerCallbackQuery("Неизвестное действие.").catch(() => undefined);
      return;
    }
    const message = this.options.approvalHandler(
      match[1] as "approve" | "deny",
      match[2],
      String(userId),
    );
    await ctx.answerCallbackQuery(message).catch(() => undefined);
    if (
      ctx.id &&
      isTelegramEphemeralV2Enabled() &&
      ctx.message?.chat?.id !== undefined &&
      this.bot?.api.raw
    ) {
      await new TelegramApiExt(this.bot.api.raw)
        .sendEphemeralMessage(ctx.message.chat.id, message, {
          receiverUserId: userId,
          callbackQueryId: ctx.id,
        })
        .catch(() => undefined);
    }
    const original = ctx.message?.text?.trim() ?? "";
    await ctx
      .editMessageText(original ? `${original}\n\n${message}` : message, { removeKeyboard: true })
      .catch(() => undefined);
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    const bot = this.bot;
    this.bot = null;
    if (bot) {
      try {
        await bot.stop();
      } catch (err: unknown) {
        console.error(
          "[telegram-bot] bot.stop() failed:",
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  /**
   * Отправка с ретраями: до maxAttempts попыток с нарастающей паузой
   * (по умолчанию 3с × attempt). Возвращает true при успехе, false — после
   * исчерпания попыток (не бросает: сбой отправки не должен ронять polling).
   */
  private async sendWithRetry(
    fn: () => Promise<unknown>,
    label: string,
  ): Promise<boolean> {
    const maxAttempts = this.options?.sendRetry?.maxAttempts ?? DEFAULT_SEND_MAX_ATTEMPTS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await fn();
        return true;
      } catch (err: unknown) {
        const parsed = parseTelegramError(err);

        if (!shouldRetrySend(parsed, attempt, maxAttempts)) {
          console.error(
            `[telegram-bot] ${label} non-retryable or exhausted:`,
            parsed.kind,
            parsed.description ?? (err instanceof Error ? err.message : err),
          );
          return false;
        }

        const delay =
          this.options?.sendRetry?.delayMs?.(attempt, parsed) ??
          computeSendDelayMs(parsed, attempt);

        console.error(
          `[telegram-bot] ${label} ${parsed.kind} (attempt ${attempt}/${maxAttempts}), ` +
            `waiting ${delay}ms` +
            (parsed.retryAfterSec != null ? ` (retry_after=${parsed.retryAfterSec}s)` : ""),
        );
        await this.sleep(delay);
      }
    }
    return false;
  }

  /**
   * Отправка ответа в чат: чанки (HTML с ретраями) + документ. Один чанк:
   * 1) HTML через sendWithRetry; 2) при неудаче — plain без parseMode тоже
   * через sendWithRetry (429 на plain не теряет сообщение). Невалидный HTML
   * (bad_request) не ретраится — сразу plain.
   */
  private async sendReply(
    bot: TelegramBotLike,
    chatId: number,
    text: string,
    filePath?: string,
    extra?: TelegramSendExtra,
  ): Promise<void> {
    // Group approval/private cards: never leak to other members. Try the real
    // ephemeral API; if unavailable, send the same content in DM to the user.
    if (
      extra?.ephemeralReceiverUserId !== undefined ||
      extra?.ephemeralCallbackQueryId !== undefined
    ) {
      const ok = await this.sendEphemeralReply(bot, chatId, text, filePath, extra);
      await this.streaming.finish(chatId, extra.threadId);
      await this.progressReporter.finish(chatId, extra.threadId);
      if (!ok) console.error("[telegram-bot] ephemeral reply failed");
      return;
    }
    if (extra?.rich) {
      const richOk = await this.trySendRich(bot, chatId, extra.rich, extra);
      if (richOk) {
        await this.streaming.finish(chatId, extra.threadId);
        await this.progressReporter.finish(chatId, extra.threadId);
        return;
      }
    }
    const rawChunks = splitTelegramText(text);
    let textOk = true;
    for (let i = 0; i < rawChunks.length; i++) {
      const chunkHtml = formatTelegramHtml(rawChunks[i]);
      const isLast = i === rawChunks.length - 1;
      let ok = await this.sendWithRetry(
        () =>
          bot.api.sendMessage(chatId, chunkHtml, {
            parseMode: "HTML",
            // Кнопки — только к последнему чанку, иначе продублируются в каждом.
            inlineButtons: isLast ? extra?.inlineButtons : undefined,
            // Ответ в тему форума (message_thread_id) из входящего сообщения.
            messageThreadId: extra?.threadId !== undefined ? Number(extra.threadId) : undefined,
          }),
        "sendMessage:html",
      );
      // D7 + спека Пакета A: HTML не ушёл → plain-фолбэк того же чанка
      // (с ретраями только для retry_after/retryable).
      if (!ok) {
        ok = await this.sendWithRetry(
          () =>
            bot.api.sendMessage(chatId, rawChunks[i], {
              inlineButtons: isLast ? extra?.inlineButtons : undefined,
              messageThreadId: extra?.threadId !== undefined ? Number(extra.threadId) : undefined,
            }),
          "sendMessage:plain",
        );
      }
      if (!ok) textOk = false;
    }
    let docOk = true;
    if (filePath) {
      // Индикатор загрузки документа перед отправкой файла.
      void bot.api
        .sendChatAction(chatId, "upload_document")
        .catch((err: unknown) => console.error("[telegram-bot] sendChatAction failed:", err));
      docOk = await this.sendWithRetry(
        () =>
          bot.api.sendDocument(chatId, filePath, {
            caption: extra?.documentCaption,
            // Форум: документ — в ту же тему, что и входящее сообщение.
            messageThreadId: extra?.threadId !== undefined ? Number(extra.threadId) : undefined,
          }),
        "sendDocument",
      );
      // O4: факт отправки документа.
      let bytes: number | undefined;
      try {
        bytes = fs.statSync(filePath).size;
      } catch {
        bytes = undefined;
      }
      emit({
        component: "telegram.send",
        event: "telegram.send.document",
        ok: docOk,
        chatId: String(chatId),
        data: { bytes },
      });
    }
    await this.streaming.finish(chatId, extra?.threadId);
    await this.progressReporter.finish(chatId, extra?.threadId);
    if (textOk && docOk) {
      console.log(
        `[telegram-bot] reply sent to chat ${chatId}${filePath ? " (with document)" : ""}`,
      );
      // P1: наблюдаемость успешной отправки (без текста сообщения).
      emit({
        component: "telegram.send",
        event: "telegram.send.reply",
        ok: true,
        chatId: String(chatId),
        data: { hadFile: Boolean(filePath) },
      });
    } else {
      console.error(`[telegram-bot] reply to chat ${chatId} failed`);
      // P1: тихие сбои доставки текста теперь видны в prod obs.
      emit({
        component: "telegram.send",
        event: "telegram.send.reply",
        ok: false,
        chatId: String(chatId),
        data: { textOk, docOk, hadFile: Boolean(filePath) },
      });
    }
  }

  private async trySendRich(
    bot: TelegramBotLike,
    chatId: number,
    rich: TelegramRichMessage,
    extra?: TelegramSendExtra,
  ): Promise<boolean> {
    if (!bot.api.raw) return false;
    try {
      await new TelegramApiExt(bot.api.raw).sendRichMessage(chatId, toRichPayload(rich), {
        ...(extra?.threadId !== undefined ? { messageThreadId: Number(extra.threadId) } : {}),
      });
      return true;
    } catch {
      return false;
    }
  }

  private async sendEphemeralReply(
    bot: TelegramBotLike,
    chatId: number,
    text: string,
    filePath?: string,
    extra?: TelegramSendExtra,
  ): Promise<boolean> {
    const chunks = splitTelegramText(text);
    const receiverUserId = extra?.ephemeralReceiverUserId;
    if (bot.api.raw) {
      try {
        const ext = new TelegramApiExt(bot.api.raw);
        for (let i = 0; i < chunks.length; i++) {
          const isLast = i === chunks.length - 1;
          await ext.sendEphemeralMessage(chatId, formatTelegramHtml(chunks[i]), {
            ...(receiverUserId !== undefined ? { receiverUserId: Number(receiverUserId) } : {}),
            ...(extra?.ephemeralCallbackQueryId
              ? { callbackQueryId: extra.ephemeralCallbackQueryId }
              : {}),
            ...(extra?.replaceCallbackQueryMessage !== undefined
              ? { replaceCallbackQueryMessage: extra.replaceCallbackQueryMessage }
              : {}),
            ...(extra?.threadId !== undefined ? { messageThreadId: Number(extra.threadId) } : {}),
            parseMode: "HTML",
            ...(isLast && extra?.inlineButtons
              ? { replyMarkup: telegramInlineKeyboard(extra.inlineButtons) }
              : {}),
          });
        }
        if (filePath && receiverUserId !== undefined) {
          await this.sendWithRetry(
            () =>
              bot.api.sendDocument(Number(receiverUserId), filePath, {
                caption: extra?.documentCaption,
              }),
            "ephemeral:dm-document",
          );
        }
        return true;
      } catch {
        // fall through to DM fallback
      }
    }
    if (receiverUserId === undefined) return false;
    let ok = true;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const chunkOk = await this.sendWithRetry(
        () =>
          bot.api.sendMessage(Number(receiverUserId), formatTelegramHtml(chunks[i]), {
            parseMode: "HTML",
            inlineButtons: isLast ? extra?.inlineButtons : undefined,
          }),
        "ephemeral:dm",
      );
      if (!chunkOk) ok = false;
    }
    if (filePath) {
      const docOk = await this.sendWithRetry(
        () => bot.api.sendDocument(Number(receiverUserId), filePath, { caption: extra?.documentCaption }),
        "ephemeral:dm-document",
      );
      ok = ok && docOk;
    }
    return ok;
  }

  /**
   * Отправка файла по запросу инструмента send_file: текущий bot instance,
   * per-chat очередь + sendWithRetry (уважает retry_after/429). Форум —
   * message_thread_id из контекста сессии. Размер проверяется ДО очереди.
   */
  async sendFileToChat(input: TelegramFileSendInput): Promise<TelegramFileSendResult> {
    const bot = this.bot;
    if (!bot) return { ok: false, error: "Telegram-бот не запущен." };

    // Валидация на входе (инструмент тоже проверяет — защита в глубину).
    let sizeBytes: number;
    try {
      const stat = fs.statSync(input.filePath);
      if (!stat.isFile()) return { ok: false, error: "Это не файл." };
      sizeBytes = stat.size;
    } catch (err: unknown) {
      // PROMPT 4: причина сбоя stat фиксируется диагностикой (ответ пользователю
      // остаётся прежним безопасным).
      logTelegramError({
        operation: "send_file_stat",
        chatId: input.chatId,
        error: err,
        detail: input.filePath,
      });
      return { ok: false, error: `Файл не найден: ${input.filePath}` };
    }
    if (sizeBytes > TELEGRAM_MAX_FILE_BYTES) {
      return {
        ok: false,
        error: `Файл ${(sizeBytes / (1024 * 1024)).toFixed(1)} МБ — больше лимита Telegram (50 МБ).`,
      };
    }

    let result: unknown;
    let ok = false;
    await this.sendQueue.enqueue(input.chatId, async () => {
      const kind = input.kind ?? "document";
      if (kind === "photo" && bot.api.sendPhoto) {
        ok = await this.sendWithRetry(
          async () => {
            result = await bot.api.sendPhoto!(input.chatId, input.filePath, {
              caption: input.caption,
              messageThreadId: input.threadId,
            });
          },
          "sendPhoto:send_file",
        );
      } else {
        ok = await this.sendWithRetry(
          async () => {
            result = await bot.api.sendDocument(input.chatId, input.filePath, {
              caption: input.caption,
              messageThreadId: input.threadId,
            });
          },
          "sendDocument:send_file",
        );
      }
    });

    if (!ok) {
      return { ok: false, error: "Не удалось отправить файл (лимиты/сеть Telegram)." };
    }
    const rec = (result ?? null) as {
      message_id?: number;
      document?: { file_id?: string };
    } | null;
    return {
      ok: true,
      fileId: rec?.document?.file_id,
      messageId: rec?.message_id,
    };
  }

  /**
   * Единая точка входа для всех message-like update'ов (PROMPT 02):
   * message | channel_post | edited_message | edited_channel_post.
   * Служебные сообщения отсекаются ДО bridge/агента (FR-6).
   */
  private async handleTelegramUpdate(
    ctx: unknown,
    kind: TelegramUpdateKind,
    bridge: TelegramBridge,
  ): Promise<void> {
    const update = this.toTgUpdate(ctx);
    if (!update) return;
    const msg = update.message;
    // Title refresh (best-effort, без getChat): chat.title из inbound update.
    const chat = msg?.chat;
    const chatTitle = chat?.title?.trim();
    if (chat && chat.type && chat.type !== "private") {
      try {
        void Promise.resolve(
          this.options?.onGroupSeen?.({
            chatId: String(chat.id),
            chatType: chat.type,
            chatTitle,
            userId: msg?.from?.id !== undefined ? String(msg.from.id) : undefined,
            updateId: update.updateId,
          }),
        ).catch((err: unknown) => {
          console.warn(
            "[telegram-bot] onGroupSeen failed:",
            err instanceof Error ? err.message : err,
          );
        });
      } catch (err: unknown) {
        console.warn(
          "[telegram-bot] onGroupSeen failed:",
          err instanceof Error ? err.message : err,
        );
      }
    }
    if (chat && chatTitle) {
      const updateMeta = this.options?.updateChatMeta;
      if (updateMeta) {
        Promise.resolve(updateMeta(String(chat.id), chatTitle)).catch((err: unknown) => {
          console.warn(
            "[telegram-bot] updateChatMeta failed:",
            err instanceof Error ? err.message : err,
          );
        });
      }
    }
    if (msg?.isService) {
      if (msg.chat && this.options?.onServiceMessage) {
        try {
          await this.options.onServiceMessage({
            chatId: String(msg.chat.id),
            updateId: update.updateId,
            migrateToChatId: msg.migrateToChatId,
            newChatMembers: msg.newChatMembers,
            leftChatMemberId: msg.leftChatMemberId,
          });
        } catch (err: unknown) {
          console.warn(
            "[telegram-bot] onServiceMessage failed:",
            err instanceof Error ? err.message : err,
          );
        }
      }
      console.log(
        `[telegram-bot] service message chat=${msg.chat?.id ?? "?"} handled (not agent input)`,
      );
      return;
    }
    if (
      this.options?.moderationCheck &&
      msg?.chat &&
      msg.from?.id !== undefined &&
      msg.chat.type &&
      msg.chat.type !== "private"
    ) {
      try {
        void Promise.resolve(
          this.options.moderationCheck({
            chatId: String(msg.chat.id),
            ...(msg.threadId ? { threadId: msg.threadId } : {}),
            messageId: String(msg.messageId ?? ""),
            userId: String(msg.from.id),
            ...(msg.text !== undefined
              ? { text: msg.text }
              : msg.caption !== undefined
                ? { text: msg.caption }
                : {}),
          }),
        ).catch((err: unknown) => {
          console.warn("[telegram-bot] moderationCheck failed:", err instanceof Error ? err.message : err);
        });
      } catch (err: unknown) {
        console.warn("[telegram-bot] moderationCheck failed:", err instanceof Error ? err.message : err);
      }
    }
    incMetric("telegram_updates_total");
    // O4: факт приёма update (без текста).
    emit({
      component: "telegram.bot",
      event: "update.received",
      updateId: update.updateId,
      chatId: msg?.chat?.id !== undefined ? String(msg.chat.id) : undefined,
      data: { chatType: msg?.chat?.type },
    });
    console.log(
      `[telegram-bot] incoming update kind=${kind} user=${msg?.from?.id ?? "?"} ` +
        `sender_chat=${msg?.senderChat?.id ?? "-"} chat=${msg?.chat?.id ?? "?"} type=${msg?.chat?.type ?? "?"} ` +
        `msg_id=${msg?.messageId ?? "?"} thread=${msg?.threadId ?? "-"} edited=${msg?.isEdited ? "yes" : "no"} ` +
        `content=${msg?.text ? "text" : msg?.photo?.length ? "photo" : msg?.document ? "document" : msg?.voice ? "voice" : msg?.contact ? "contact" : msg?.location ? "location" : "other"}`,
    );
    void bridge.handleUpdate(update).catch((err: unknown) => {
      incMetric("telegram_updates_failed");
      console.error(
        "[telegram-bot] message handling failed:",
        err instanceof Error ? err.message : err,
      );
    });
  }

  private toTgUpdate(ctx: unknown): TgUpdate | null {
    const n = normalizeTelegramUpdate(ctx, { botSelf: this.options?.getBotSelf?.() });
    if (!n) return null;

    const chatIdNum = Number(n.chat.id);
    const isManaged = isManagedChatType(n.chat.type);
    // R1: для group/supergroup/channel всегда boolean (pending → false → silent);
    // private — undefined.
    const groupConfigured = isManaged
      ? (this.options?.getGroupConfigured?.(n.chat.id) ?? false)
      : undefined;

    const sender = n.message.sender;
    return {
      updateId: n.updateId,
      updateKind: n.updateKind,
      message: {
        from: sender?.userId
          ? { id: Number(sender.userId), firstName: sender.displayName }
          : undefined,
        senderChat: sender?.senderChatId
          ? { id: Number(sender.senderChatId), title: sender.senderChatTitle }
          : undefined,
        chat: { id: chatIdNum, type: n.chat.type, title: n.chat.title },
        messageId: n.message.id !== "0" ? Number(n.message.id) : undefined,
        threadId: n.message.threadId,
        isForum: n.chat.isForum,
        groupConfigured,
        text: n.message.text,
        caption: n.message.caption,
        voice: n.message.voice as { file_id?: string } | undefined,
        video: n.message.video as { file_id?: string; file_unique_id?: string; duration?: number; mime_type?: string } | undefined,
        videoNote: n.message.video_note as { file_id?: string; file_unique_id?: string; duration?: number } | undefined,
        audio: n.message.audio as { file_id?: string; file_unique_id?: string; duration?: number; mime_type?: string; file_name?: string } | undefined,
        mediaGroupId: n.message.mediaGroupId,
        replyTo: n.message.replyTo,
        chatShared: n.message.chatShared,
        migrateToChatId: n.message.migrateToChatId,
        newChatMembers: n.message.newChatMembers,
        leftChatMemberId: n.message.leftChatMemberId,
        document: n.message.document,
        photo: n.message.photo,
        contact: n.message.contact,
        location: n.message.location,
        fromIsBot: sender?.isBot === true,
        isService: n.message.isService,
        isEdited: n.message.isEdited,
        editDate: n.message.editDate,
        botMentioned: n.message.botMentioned,
        repliedToBot: n.message.repliedToBot,
        startsWithOtherMention: n.message.startsWithOtherMention,
        entityMention: n.message.entityMention,
        textualMention: n.message.textualMention,
        botUsername: n.message.botUsername,
        entityCount: n.message.entityCount,
      },
    };
  }

  /** G7: грамми/сырой chat_join_request → нейтральное событие. */
  private toJoinRequestEvent(ctx: unknown): TelegramJoinRequestEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as {
      chat?: { id?: number; type?: string; title?: string };
      chatJoinRequest?: {
        chat?: { id?: number; type?: string; title?: string };
        from?: { id?: number; first_name?: string; username?: string };
        user_chat_id?: number;
        bio?: string;
      };
      chat_join_request?: {
        chat?: { id?: number; type?: string; title?: string };
        from?: { id?: number; first_name?: string; username?: string };
        user_chat_id?: number;
        bio?: string;
      };
      update?: { chat_join_request?: unknown };
    };
    const jr = c.chatJoinRequest ?? c.chat_join_request ?? (c.update?.chat_join_request as {
      chat?: { id?: number; type?: string; title?: string };
      from?: { id?: number; first_name?: string; username?: string };
      user_chat_id?: number;
      bio?: string;
    } | undefined);
    if (!jr) return null;
    const chat = jr.chat ?? c.chat;
    const from = jr.from;
    if (!chat?.id || !from?.id) return null;
    return {
      chat: { id: chat.id, type: chat.type, title: chat.title },
      from: {
        id: from.id,
        firstName: from.first_name,
        username: from.username,
      },
      userChatId: jr.user_chat_id ?? from.id,
      bio: jr.bio,
    };
  }

  private toChatMemberEvent(ctx: unknown): TelegramChatMemberEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as {
      // P0-фикс: grammy отдаёт событие через getter myChatMember (camelCase),
      // а плоское snake_case ctx.my_chat_member отсутствует — всегда undefined.
      myChatMember?: {
        old_chat_member?: { status?: string };
        new_chat_member?: { status?: string };
      };
      // Сырой update (совместимость с фейками и прямым прогоном update-объекта).
      my_chat_member?: {
        old_chat_member?: { status?: string };
        new_chat_member?: { status?: string };
      };
      update?: {
        my_chat_member?: {
          old_chat_member?: { status?: string };
          new_chat_member?: { status?: string };
        };
      };
      chat?: { id?: number; type?: string; title?: string };
      from?: { id?: number };
    };
    const cu = c.myChatMember ?? c.my_chat_member ?? c.update?.my_chat_member;
    if (!cu) return null;
    const oldStatus = cu.old_chat_member?.status;
    const newStatus = cu.new_chat_member?.status;
    if (!oldStatus || !newStatus || !c.chat || !c.from?.id) return null;
    return {
      oldStatus,
      newStatus,
      chat: { id: c.chat.id ?? 0, type: c.chat.type, title: c.chat.title },
      from: { id: c.from.id },
    };
  }

  private toBusinessConnectionEvent(ctx: unknown): TelegramBusinessConnectionEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const raw = (c.businessConnection ?? c.business_connection ?? c.update?.business_connection) as
      | Record<string, unknown>
      | undefined;
    if (!raw) return null;
    const id = raw.id ?? raw.business_connection_id;
    const user = raw.user as { id?: number } | undefined;
    const userId = user?.id ?? raw.user_id ?? raw.owner_id;
    if (typeof id !== "string" || userId === undefined) return null;
    return {
      businessConnectionId: id,
      userId: String(userId),
      canReply: raw.can_reply !== false,
      canReadMessages: raw.can_read_messages !== false,
      enabled: raw.is_enabled !== false && raw.enabled !== false,
    };
  }

  private toBusinessMessageEvent(ctx: unknown): TelegramBusinessMessageEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const raw = (c.businessMessage ?? c.business_message ?? c.update?.business_message) as
      | Record<string, unknown>
      | undefined;
    if (!raw) return null;
    const chat = raw.chat as { id?: number } | undefined;
    const from = raw.from as { id?: number } | undefined;
    const chatId = chat?.id ?? raw.chat_id;
    const userId = from?.id ?? raw.user_id;
    const connectionId = raw.business_connection_id ?? raw.businessConnectionId;
    if (chatId === undefined || userId === undefined || typeof connectionId !== "string") return null;
    return {
      businessConnectionId: connectionId,
      chatId: String(chatId),
      userId: String(userId),
      ...(raw.message_id !== undefined ? { messageId: String(raw.message_id) } : {}),
      ...(typeof raw.text === "string" ? { text: raw.text } : {}),
    };
  }

  private toGuestMessageEvent(
    ctx: unknown,
    bot: TelegramBotLike,
  ): TelegramGuestMessageEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const raw = (c.guestMessage ?? c.guest_message ?? c.update?.guest_message) as
      | Record<string, unknown>
      | undefined;
    if (!raw) return null;
    const chat = raw.chat as { id?: number } | undefined;
    const from = raw.from as { id?: number } | undefined;
    const chatId = chat?.id ?? raw.chat_id;
    const userId = from?.id ?? raw.user_id;
    const queryId = raw.guest_query_id ?? raw.query_id ?? raw.queryId;
    if (chatId === undefined || userId === undefined || typeof queryId !== "string") return null;
    return {
      queryId,
      chatId: String(chatId),
      userId: String(userId),
      ...(typeof raw.text === "string" ? { text: raw.text } : {}),
      reply: (text) => {
        const result = {
          type: "article",
          id: `guest-${queryId}`,
          title: "Ответ Гриши",
          input_message_content: { message_text: text },
        };
        if (bot.api.answerGuestQuery) return bot.api.answerGuestQuery(queryId, result);
        const rawCall = bot.api.raw;
        if (!rawCall) return Promise.reject(new Error("answerGuestQuery unavailable"));
        return new TelegramApiExt(rawCall).answerGuestQuery(queryId, result);
      },
    };
  }

  private toWidgetQueryEvent(
    ctx: unknown,
    shared: boolean,
  ): TelegramWidgetQueryEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const key = shared ? "shared_widget_query" : "widget_query";
    const raw = (c[key] ?? c.update?.[key]) as Record<string, unknown> | undefined;
    if (!raw) return null;
    const from = raw.from as { id?: number } | undefined;
    const chat = raw.chat as { id?: number; type?: string } | undefined;
    const userId = from?.id ?? raw.user_id;
    const id = raw.id;
    const data = raw.data;
    if (userId === undefined || typeof id !== "string" || typeof data !== "string") return null;
    return {
      id,
      userId: String(userId),
      ...(chat?.id !== undefined ? { chatId: String(chat.id) } : {}),
      ...(chat?.type ? { chatType: chat.type } : {}),
      ...(raw.message_id !== undefined ? { messageId: String(raw.message_id) } : {}),
      ...(typeof raw.widget_id === "string" ? { widgetId: raw.widget_id } : {}),
      data,
      shared,
    };
  }

  private toStoppedGenerationEvent(ctx: unknown): TelegramStoppedGenerationEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const raw = (c.stoppedMessageGeneration ??
      c.stopped_message_generation ??
      c.update?.stopped_message_generation) as Record<string, unknown> | undefined;
    if (!raw) return null;
    const chat = raw.chat as { id?: number } | undefined;
    const chatId = chat?.id ?? raw.chat_id;
    const draftId = raw.draft_id;
    if (chatId === undefined || typeof draftId !== "number") return null;
    return {
      chatId: Number(chatId),
      ...(raw.message_thread_id !== undefined
        ? { threadId: String(raw.message_thread_id) }
        : {}),
      draftId,
    };
  }

  private toPollAnswerEvent(ctx: unknown): TelegramPollAnswerEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const raw = (c.pollAnswer ?? c.poll_answer ?? c.update?.poll_answer) as
      | Record<string, unknown>
      | undefined;
    if (!raw) return null;
    const from = raw.user as { id?: number } | undefined;
    const pollId = raw.poll_id;
    const userId = from?.id ?? raw.user_id;
    const optionIds = raw.option_ids;
    if (typeof pollId !== "string" || userId === undefined || !Array.isArray(optionIds)) {
      return null;
    }
    return {
      pollId,
      userId: String(userId),
      optionIds: optionIds.filter((id): id is number => typeof id === "number"),
    };
  }

  private toManagedBotEvent(ctx: unknown): TelegramManagedBotEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const raw = (c.managedBot ?? c.managed_bot ?? c.update?.managed_bot) as
      | Record<string, unknown>
      | undefined;
    if (!raw) return null;
    const user = raw.user as { id?: number } | undefined;
    const bot = raw.bot as { id?: number; username?: string } | undefined;
    const userId = user?.id ?? raw.user_id;
    if (userId === undefined) return null;
    return {
      userId: String(userId),
      ...(bot?.id !== undefined ? { botId: String(bot.id) } : {}),
      ...(bot?.username ? { botUsername: bot.username } : {}),
    };
  }

  private toCommunityEvent(ctx: unknown, kind: "added" | "removed"): TelegramCommunityEvent | null {
    if (!ctx || typeof ctx !== "object") return null;
    const c = ctx as Record<string, unknown> & { update?: Record<string, unknown> };
    const key = kind === "added" ? "community_chat_added" : "community_chat_removed";
    const message = c.message as Record<string, unknown> | undefined;
    const raw = (message?.[key] ??
      c[key] ??
      c.update?.[key] ??
      (c.update?.message as Record<string, unknown> | undefined)?.[key]) as
      | Record<string, unknown>
      | undefined;
    if (!raw) return null;
    const chat = raw.chat as { id?: number; title?: string } | undefined;
    const community = raw.community as { id?: number | string } | undefined;
    const communityId = community?.id ?? raw.community_id;
    const chatId = chat?.id ?? raw.chat_id;
    if (communityId === undefined || chatId === undefined) return null;
    const from = raw.from as { id?: number } | undefined;
    return {
      kind,
      communityId: String(communityId),
      chatId: String(chatId),
      ...(chat?.title ?? raw.title ? { title: String(chat?.title ?? raw.title) } : {}),
      ...(from?.id !== undefined ? { userId: String(from.id) } : {}),
    };
  }
}
