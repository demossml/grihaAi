import path from "node:path";
import { createHash } from "node:crypto";
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
  type AgentSession,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { getConfigDir, loadConfig } from "@griha/config";
import { createEvolutionClientFromEnv, emptyResponseText, parseEvolutionCommand } from "@griha/core";
import { getTelegramUsageLedger, recordAssistantMessageUsage, recordEstimatedTurnUsage } from "../../../src/runtime/providers/telegram-usage.js";
import { applyConfig } from "../../../src/utils/bootstrap/provider-bootstrap.js";
import { checkCanonicalProviderLimits, loadEffectiveConfig } from "../../../src/utils/bootstrap/provider-config.js";
import { isOwnerUserId } from "../../../src/services/update/owner.js";
import { buildCoreShadowRecord, isCoreShadowEnabled } from "./core-shadow.js";
import { clearPiToolRegistry, createPiToolBridge, registerPiToolRegistry } from "./pi-tool-bridge.js";
import { takeSessionFileRecord, takeSessionInlineButtons, type InlineButton } from "../../../src/utils/telegram/session-files.js";
import {
  checkFileDelivery,
  clearRequestedFormat,
  formatGuardUserNote,
  setRequestedFormat,
} from "../../../src/utils/telegram/output-format.js";
import {
  detectFormatIntent,
  formatFromPath,
  shouldRunReportPdfFastPath,
} from "../../../src/runtime/routing/format-intent.js";
import coreAgent from "../core-agent/index.js";
import appSecrets from "../app-secrets/index.js";
import httpClient from "../http-client/index.js";
import multiAgent from "../multi-agent/index.js";
import modelRouter from "../model-router/index.js";
import userRules from "../user-rules/index.js";
import gateway from "../gateway/index.js";
import reportGenerator from "../report-generator/index.js";
import approvalGate from "../approval-gate/index.js";
import commitmentTracking from "../commitment-tracking/index.js";
import voiceIntake from "../voice-intake/index.js";
import proactiveAssistant from "../proactive-assistant/index.js";
import financeExtension from "../finance/index.js";
import crmExtension from "../crm/index.js";
import travelExtension from "../travel/index.js";
import connector from "../connector/index.js";
import coffeeTimesheet from "../coffee-timesheet/index.js";
import tgcli from "../tgcli/index.js";
import ops from "../ops/index.js";
import telegramFileSend from "../telegram-file-send/index.js";
import telegramWidgetSend from "../telegram-widget-send/index.js";
import telegramMiniAppTool from "../telegram-mini-app/index.js";
import telegramMiniWidgets from "../telegram-mini-widgets/index.js";
import excelExport from "../excel-export/index.js";
import documents from "../documents/index.js";
import cleaning from "../cleaning/index.js";
import groupMemory from "../group-memory/index.js";
import governance from "../governance/index.js";
import moderation from "../moderation/index.js";
import insights from "../insights/index.js";
import handoff from "../handoff/index.js";
import obsTools from "../obs-tools/index.js";
import systemUpdate from "../system-update/index.js";
import evolutionExtension from "../evolution/index.js";
import { clearSessionContext, getSessionUsedSkills, setSessionContext } from "../user-rules/context.js";
import { clearSessionTrust, setSessionTrust } from "../../../src/sandbox/gateway-context.js";
import {
  clearSessionScopes,
  scopesForMode,
  setSessionScopes,
} from "../../../src/runtime/security/capabilities.js";
import {
  runExpenseReportDispatch,
  detectReportMode,
  detectItemQuery,
  type ReportDispatchResult,
} from "../../../src/services/documents/expense-report-dispatch.js";
import { getDocumentsRepository } from "../../../src/services/documents/index.js";
import { getTurnExperienceStore, recordTurnExperience, recordTurnSkillOutcomes } from "../../../src/runtime/learning/index.js";
import {
  getOrchestrationService,
  isOrchestrationEnabled,
  TurnQueueStore,
  type DurableQueueRow,
  type OrchestrationService,
} from "../../../src/runtime/orchestration/index.js";
import { TraceManager, buildToolTrace, categoryForCode, codeFromTurnCode, computeTaskOutcome, getAgentVersion, getTraceStore, hashToolArgs, registerTrace, unregisterTrace, validateToolResult, type AgentTraceStatus, type FailureChainEntry } from "../../../src/runtime/observability/index.js";
import { buildTelegramCorrelationId, logTelegramError, logTelegramEvent } from "./telegram-diagnostics.js";
import { sanitizeDirSegment } from "./session-key.js";
import { preparePoolRouting, applyRouteGuidance, applyOutputFormatGuidance, type PoolRoutingResult } from "./pool-routing.js";
import { flashDepsFromConfig } from "./pool-call-flash.js";
import { applyBudgetToModel } from "./pool-apply-budget.js";
import {
  emit,
  emitGenerationBudget,
  emitGenerationFinish,
  emitTurnEnd,
  emitTurnStart,
  isObsEnabled,
  withSpan,
} from "@griha/observability";

import { telegramEvolutionSink as evolutionSink } from "./telegram-evolution.js";

/**
 * Inline extension for isolated Telegram sub-sessions: registers the provider
 * (with its API key) and activates the configured model from
 * `~/.grish-ai/config.json`. Runs on the sub-session's own `session_start`.
 */
function providerBootstrap(pi: ExtensionAPI): void {
  pi.on("session_start", async (_event, ctx) => {
    const cfg = loadEffectiveConfig();
    if (!cfg) {
      console.warn("[telegram-bot] sub-session: no config found — model not configured");
      return;
    }
    try {
      const ok = await applyConfig(pi, ctx, cfg);
      console.log(`[telegram-bot] sub-session model bootstrap: ${ok ? "ok" : "FAILED"}`);
    } catch (err) {
      console.error("[telegram-bot] sub-session model bootstrap error:", err);
    }
  });
}

/**
 * Extensions re-injected into each isolated sub-session. Everything Grisha
 * needs to behave like Grisha, except the telegram bot itself (would recurse)
 * and first-run-setup (wizard is not needed — providerBootstrap handles auth).
 */
const SUB_SESSION_EXTENSIONS: ExtensionFactory[] = [
  coreAgent,
  appSecrets,
  httpClient,
  multiAgent,
  modelRouter,
  userRules,
  gateway,
  reportGenerator,
  approvalGate,
  commitmentTracking,
  voiceIntake,
  proactiveAssistant,
  financeExtension,
  crmExtension,
  travelExtension,
  connector,
  coffeeTimesheet,
  tgcli,
  ops,
  telegramFileSend,
  telegramWidgetSend,
  telegramMiniAppTool,
  telegramMiniWidgets,
  excelExport,
  documents,
  cleaning,
  groupMemory,
  governance,
  moderation,
  insights,
  handoff,
  obsTools,
  systemUpdate,
  evolutionExtension,
  providerBootstrap,
];

/** Creates an isolated AgentSession for a Telegram session key (D2). */
export type TelegramSessionFactory = (
  sessionKey: string,
  userId: number,
  meta: TelegramSessionMeta,
) => Promise<AgentSession>;

/** Контекст сессии: чат + тема форума (+ rulesContext хода для агента). */
export interface TelegramSessionMeta {
  chatId?: string;
  threadId?: string;
  /** Streaming/progress callback for the Telegram UI (throttled by caller). */
  onProgress?: (text: string) => void;
  /** P4: update_id входящего сообщения (для correlation id). */
  updateId?: number;
  /** Telegram message_id входящего сообщения (для provenance памяти). */
  messageId?: number;
  /** R-GR-3: контекст правил чата, передаётся в prompt на КАЖДЫЙ ход. */
  rulesContext?: string;
  /** Phase 2.1: маршрутизация (hasImage/hasVoice/chatType для RoutingContext). */
  hasImage?: boolean;
  hasVoice?: boolean;
  chatType?: string;
}

export interface TelegramSessionPoolOptions {
  /** Working directory for the sub-sessions. Defaults to process.cwd(). */
  cwd?: string;
  /** Injectable factory for tests. Defaults to the real SDK-backed factory. */
  sessionFactory?: TelegramSessionFactory;
  /**
   * PROMPT 2: watchdog одного агентского хода (мс). Ход = LLM-цикл + tool-calls,
   * поэтому дефолт больше воркерных таймаутов проекта (delegation 120s, MCP 30s).
   */
  promptTimeoutMs?: number;
  /** Durable queue store (production: enabled with orchestration flag). */
  queueStore?: TurnQueueStore;
  /** Create the default SQLite queue store when true. */
  durableQueue?: boolean;
}

/** PROMPT 2: watchdog хода агента (5 минут). Больше воркерных таймаутов проекта. */
export const DEFAULT_PROMPT_TIMEOUT_MS = 300_000;

/** PROMPT 2: ответ при срабатывании watchdog (не раскрывает причину пользователю). */
export const PROMPT_TIMEOUT_MESSAGE =
  "Гриша слишком долго отвечал. Попробуйте отправить сообщение ещё раз.";

function previewText(message: string): string {
  const compact = message.replace(/\s+/g, " ").trim();
  return compact.length > 60 ? `${compact.slice(0, 57)}…` : compact;
}

function persistableMeta(meta: TelegramSessionMeta): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (meta.chatId !== undefined) out.chatId = meta.chatId;
  if (meta.threadId !== undefined) out.threadId = meta.threadId;
  if (meta.updateId !== undefined) out.updateId = meta.updateId;
  if (meta.rulesContext !== undefined) out.rulesContext = meta.rulesContext;
  if (meta.hasImage !== undefined) out.hasImage = meta.hasImage;
  if (meta.hasVoice !== undefined) out.hasVoice = meta.hasVoice;
  if (meta.chatType !== undefined) out.chatType = meta.chatType;
  return out;
}

interface QueuedTurn {
  id: string;
  message: string;
  status: "queued" | "running";
  run: () => Promise<TelegramReply>;
  resolve: (value: TelegramReply) => void;
  reject: (reason: unknown) => void;
  promise: Promise<TelegramReply>;
}

interface SessionEntry {
  sessionPromise: Promise<AgentSession>;
  pending: QueuedTurn[];
  running: QueuedTurn | null;
  idleResolvers: Array<{ resolve: () => void; reject: (reason: unknown) => void }>;
  /** First rejected turn (e.g. session factory failure) surfaced to reset(). */
  idleError?: unknown;
}

/** Agent reply: text plus an optional generated file and inline keyboard. */
export interface TelegramReply {
  text: string;
  filePath?: string;
  /** Telegram caption for the generated document. */
  documentCaption?: string;
  /** Inline keyboard rows (e.g. approval buttons queued by tools this turn). */
  inlineButtons?: InlineButton[][];
}

/**
 * Одна изолированная AgentSession (свой sessionId + история) на session key:
 * `tg:{userId}:{chatId}[:t:{threadId}]` — DM/группы/темы не смешиваются (D2).
 * Сериализация сообщений — по ключу.
 */
export class TelegramSessionPool {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly sessionFactory: TelegramSessionFactory;
  private readonly cwd: string;
  private readonly promptTimeoutMs: number;
  private readonly queueStore?: TurnQueueStore;
  /** P4: fallback-последовательность correlation id (когда нет update_id). */
  private turnCounter = 0;
  private queueSeq = 0;
  private orchestrationRecovered = false;

  constructor(options: TelegramSessionPoolOptions = {}) {
    this.cwd = options.cwd ?? process.cwd();
    this.promptTimeoutMs = options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS;
    this.queueStore =
      options.queueStore ?? (options.durableQueue ? new TurnQueueStore() : undefined);
    this.sessionFactory =
      options.sessionFactory ??
      ((sessionKey, userId, meta) => this.createSession(sessionKey, userId, meta));
  }

  private async createSession(
    sessionKey: string,
    userId: number,
    meta: TelegramSessionMeta,
  ): Promise<AgentSession> {
    // D2: сессии на диске разведены по чатам/темам.
    const sessionsDir = path.join(
      getConfigDir(),
      "telegram",
      String(userId),
      "chats",
      sanitizeDirSegment(meta.chatId ?? "dm"),
      meta.threadId ? `t-${sanitizeDirSegment(meta.threadId)}` : "main",
      "sessions",
    );
    const toolBridge = createPiToolBridge(SUB_SESSION_EXTENSIONS);
    const resourceLoader = new DefaultResourceLoader({
      cwd: this.cwd,
      agentDir: getAgentDir(),
      noExtensions: true,
      extensionFactories: toolBridge.extensions,
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: this.cwd,
      agentDir: getAgentDir(),
      resourceLoader,
      sessionManager: SessionManager.create(this.cwd, sessionsDir),
      sessionStartEvent: { type: "session_start", reason: "startup" },
    });
    await session.bindExtensions({ mode: "json" });
    registerPiToolRegistry(session.sessionId, toolBridge.registry);
    // P1: Telegram-сессии — untrusted (gateway режет shell/execute_code/file mutation).
    setSessionTrust(session.sessionId, "untrusted");
    return session;
  }

  private getOrCreate(
    sessionKey: string,
    userId: number,
    meta: TelegramSessionMeta,
  ): SessionEntry {
    let entry = this.sessions.get(sessionKey);
    if (!entry) {
      entry = {
        sessionPromise: this.sessionFactory(sessionKey, userId, meta),
        pending: [],
        running: null,
        idleResolvers: [],
      };
      this.sessions.set(sessionKey, entry);
    }
    return entry;
  }

  /** Number of currently pooled sessions. */
  activeCount(): number {
    return this.sessions.size;
  }

  /** Session keys с активной сессией (для admin status). */
  listActiveSessionKeys(): string[] {
    return [...this.sessions.keys()];
  }

  /** Cancel the active turn for a session key (`/cancel`). Best-effort abort. */
  async cancel(sessionKey: string): Promise<boolean> {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return false;
    this.sessions.delete(sessionKey);
    // Pending turns are accepted work; settle them explicitly so callers
    // (and /cancel) never hang.
    for (const pending of entry.pending.splice(0)) {
      this.queueStore?.remove(pending.id);
      pending.resolve({ text: "Ход отменён." });
    }
    const session = await entry.sessionPromise.catch(() => null);
    if (!session) return false;
    clearSessionTrust(session.sessionId);
    clearSessionScopes(session.sessionId);
    clearSessionContext(session.sessionId);
    clearPiToolRegistry(session.sessionId);
    try {
      session.dispose();
    } catch {
      // already disposed
    }
    return true;
  }

  /** Snapshot of the per-session queue for `/queue` and operators. */
  getQueueSnapshot(sessionKey: string): {
    running?: { id: string; preview: string };
    pending: Array<{ index: number; id: string; preview: string }>;
  } {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return { pending: [] };
    return {
      running: entry.running
        ? { id: entry.running.id, preview: previewText(entry.running.message) }
        : undefined,
      pending: entry.pending.map((turn, i) => ({
        index: i + 1,
        id: turn.id,
        preview: previewText(turn.message),
      })),
    };
  }

  /** Reorder a pending turn (1-based indices among queued, not running). */
  moveQueued(sessionKey: string, fromIndex: number, toIndex: number): boolean {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return false;
    const from = fromIndex - 1;
    const to = toIndex - 1;
    if (from < 0 || to < 0 || from >= entry.pending.length || to >= entry.pending.length) {
      return false;
    }
    if (from === to) return true;
    const [item] = entry.pending.splice(from, 1);
    entry.pending.splice(to, 0, item);
    this.queueStore?.reorder(
      sessionKey,
      entry.pending.map((turn) => turn.id),
    );
    return true;
  }

  /** Cancel one pending turn by its 1-based queue index. */
  cancelQueued(sessionKey: string, index: number): boolean {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return false;
    const idx = index - 1;
    if (idx < 0 || idx >= entry.pending.length) return false;
    const [item] = entry.pending.splice(idx, 1);
    this.queueStore?.remove(item.id);
    item.resolve({ text: "Ход отменён." });
    return true;
  }

  /**
   * Reset сессии по ключу (`/new` в конкретном чате/теме).
   *
   * PROMPT 3: lifecycle protocol без гонок (drain-then-dispose):
   *   1. Entry отцепляется от пула СИНХРОННО (до первого await): новые
   *      операции для старой entry больше не принимаются — следующее
   *      сообщение создаст НОВУЮ entry/сессию.
   *   2. Ждём terminal state ВСЕХ принятых операций (`entry.queue`): начатая
   *      работа завершается, queued-ходы выполняются на ещё живой сессии.
   *      Watchdog (PROMPT 2) гарантирует settle каждого хода — зависания нет.
   *   3. Только после этого — dispose: старый run больше не обращается к
   *      runtime. НЕ глобальный лок: queue персональная у sessionKey, другие
   *      чаты/темы не затрагиваются (D2).
   *
   * Файлы сессии остаются на диске; новый AgentSession создаётся лениво.
   */
  async reset(sessionKey: string): Promise<void> {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return;
    // 1) Отцепляем entry от пула до любого await (4: новая session независимо).
    this.sessions.delete(sessionKey);
    // 2) Terminal state всех принятых операций (2, 7).
    await this.waitForIdle(entry).catch((err: unknown) => {
      // PROMPT 4: rejection очереди (сбой factory/хода) не теряется.
      logTelegramError({
        operation: "reset",
        stage: "drain",
        error: err,
        detail: sessionKey,
      });
    });
    // 3) Dispose только после полного drain (3, 5).
    const session = await entry.sessionPromise.catch((err: unknown) => {
      logTelegramError({
        operation: "reset",
        stage: "session_create",
        error: err,
        detail: sessionKey,
      });
      return null;
    });
    if (session) {
      clearSessionTrust(session.sessionId);
      clearPiToolRegistry(session.sessionId);
      session.dispose();
    }
  }

  /** Send a message into a session key and return Grisha's reply. */
  handleMessage(
    sessionKey: string,
    userId: number,
    message: string,
    meta: TelegramSessionMeta = {},
  ): Promise<TelegramReply> {
    return this.enqueueTurn(sessionKey, userId, message, meta, `q-${++this.queueSeq}`, true);
  }

  private enqueueTurn(
    sessionKey: string,
    userId: number,
    message: string,
    meta: TelegramSessionMeta,
    id: string,
    persist: boolean,
  ): Promise<TelegramReply> {
    const entry = this.getOrCreate(sessionKey, userId, meta);
    let resolveTurn!: (value: TelegramReply) => void;
    let rejectTurn!: (reason: unknown) => void;
    const promise = new Promise<TelegramReply>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });
    const turn: QueuedTurn = {
      id,
      message,
      status: "queued",
      run: async (): Promise<TelegramReply> => {
        // PROMPT 7: re-resolve live entry на момент выполнения. Если предыдущий
        // ход завис и watchdog recycle'нул entry (dispose + удаление из пула),
        // следующий queued-ход не должен трогать disposed-сессию.
        const live = this.sessions.get(sessionKey) ?? entry;
        const session = await live.sessionPromise;
        return this.runPrompt(
          sessionKey,
          session,
          meta.chatId,
          String(userId),
          message,
          meta.threadId,
          meta.updateId,
          meta.messageId,
          meta.rulesContext,
          meta.hasImage,
          meta.hasVoice,
          meta.chatType,
          meta.onProgress,
        );
      },
      resolve: resolveTurn,
      reject: rejectTurn,
      promise,
    };
    if (persist) {
      try {
        this.queueStore?.enqueue({
          id,
          sessionKey,
          userId,
          message,
          meta: persistableMeta(meta),
          status: "queued",
        });
      } catch {
        // queue persistence is best-effort; in-memory processing continues
      }
    }
    entry.pending.push(turn);
    this.pumpQueue(sessionKey, entry);
    return turn.promise;
  }

  /**
   * Replay queued turns persisted before a restart. Interrupted running rows
   * are discarded (the orchestration turn recovery marks them failed); queued
   * rows are re-enqueued in their saved order. `onReply` delivers the result
   * to Telegram because the original HTTP caller no longer exists.
   */
  async restoreDurableQueue(
    onReply: (row: DurableQueueRow, reply: TelegramReply) => Promise<void> | void,
  ): Promise<number> {
    if (!this.queueStore) return 0;
    const rows = this.queueStore.recoverInterrupted();
    for (const row of rows) {
      const numeric = Number(row.id.replace(/^q-/, ""));
      if (Number.isInteger(numeric) && numeric > this.queueSeq) this.queueSeq = numeric;
      const meta: TelegramSessionMeta = {
        chatId: typeof row.meta.chatId === "string" ? row.meta.chatId : undefined,
        threadId: typeof row.meta.threadId === "string" ? row.meta.threadId : undefined,
        updateId: typeof row.meta.updateId === "number" ? row.meta.updateId : undefined,
        rulesContext: typeof row.meta.rulesContext === "string" ? row.meta.rulesContext : undefined,
        hasImage: row.meta.hasImage === true,
        hasVoice: row.meta.hasVoice === true,
        chatType: typeof row.meta.chatType === "string" ? row.meta.chatType : undefined,
      };
      const promise = this.enqueueTurn(row.sessionKey, row.userId, row.message, meta, row.id, false);
      void promise
        .then((reply) => onReply(row, reply))
        .catch(() => {
          // recovered turn failure is already logged by runPrompt
        });
    }
    return rows.length;
  }

  /** Serialize one pending turn at a time; reordering only affects pending. */
  private pumpQueue(sessionKey: string, entry: SessionEntry): void {
    if (entry.running) return;
    const next = entry.pending.shift();
    if (!next) {
      const error = entry.idleError;
      for (const waiter of entry.idleResolvers.splice(0)) {
        if (error !== undefined) waiter.reject(error);
        else waiter.resolve();
      }
      return;
    }
    entry.running = next;
    next.status = "running";
    try {
      this.queueStore?.updateStatus(next.id, "running");
    } catch {
      // best-effort persistence
    }
    void (async () => {
      try {
        next.resolve(await next.run());
      } catch (err) {
        entry.idleError = entry.idleError ?? err;
        next.reject(err);
      } finally {
        try {
          this.queueStore?.remove(next.id);
        } catch {
          // best-effort persistence
        }
        entry.running = null;
        this.pumpQueue(sessionKey, entry);
      }
    })();
  }

  private waitForIdle(entry: SessionEntry): Promise<void> {
    if (!entry.running && entry.pending.length === 0) {
      return entry.idleError !== undefined
        ? Promise.reject(entry.idleError)
        : Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      entry.idleResolvers.push({ resolve, reject });
    });
  }

  /**
   * PROMPT 7: recycle сессии после watchdog TIMEOUT.
   *
   * В отличие от reset() (drain-then-dispose), здесь зависший prompt не может
   * быть дождан — поэтому отцепляем entry от пула СИНХРОННО (до первого await)
   * и dispose'им сессию немедленно. Следующий handleMessage создаст СВЕЖУЮ
   * сессию (best-effort abort: отдельного session.abort() в SDK нет).
   */
  private recycleSession(sessionKey: string, session: AgentSession): void {
    const entry = this.sessions.get(sessionKey);
    if (entry) {
      // Отцепляем entry от пула синхронно — новые операции пойдут в новую entry.
      this.sessions.delete(sessionKey);
    }
    clearSessionTrust(session.sessionId);
    clearPiToolRegistry(session.sessionId);
    try {
      session.dispose();
    } catch (err: unknown) {
      logTelegramError({
        operation: "recycle",
        stage: "dispose",
        error: err,
        detail: sessionKey,
      });
    }
  }

  /**
   * PROMPT 2: terminal state machine хода.
   *
   *   START → RUNNING
   *     ├── agent_end      → SUCCESS
   *     ├── prompt error   → ERROR
   *     └── watchdog       → TIMEOUT
   *
   * Каждый terminal state выполняет cleanup ровно один раз (settled-guard):
   * unsubscribe от событий, сброс таймера, очистка session context, finish
   * ровно один раз — очередь при этом всегда освобождается.
   */
  private async runPrompt(
    sessionKey: string,
    session: AgentSession,
    chatId: string | undefined,
    userId: string,
    message: string,
    threadId?: string,
    updateId?: number,
    messageId?: number,
    rulesContext?: string,
    hasImage?: boolean,
    hasVoice?: boolean,
    chatType?: string,
    onProgress?: (text: string) => void,
  ): Promise<TelegramReply> {
    let settled = false;
    let resolveReply!: (value: TelegramReply) => void;
    const reply = new Promise<TelegramReply>((resolve) => {
      resolveReply = resolve;
    });

    // Phase 2.3: модель для восстановления после apply budget (STRATEGY B).
    let modelToRestore: Parameters<AgentSession["setModel"]>[0] | undefined;
    let budgetApplyStrategy: "set_model" | "none" = "none";
    // Obs v2: terminal status хода (для turn.end / generation.finish).
    let turnOk = true;
    let turnCode = "ok";
    // P0: какой путь прошёл ход (fast_report_pdf | full_agent | …).
    let pathTaken = "full_agent";

    // Объявлены до finish, чтобы cleanup не падал по TDZ.
    let unsubscribe: () => void = () => {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sessionId = session.sessionId;
    // P4: correlation id хода (та же формула, что в outcome-трассе бриджа).
    const correlationId = buildTelegramCorrelationId(
      chatId ?? "unknown",
      updateId,
      ++this.turnCounter,
    );
    // Durable turn projection (GRIHA_ORCHESTRATION=1). Fail-safe: orchestration
    // must never break the user reply; disabled flag keeps legacy behavior 1:1.
    let orchestrator: OrchestrationService | null = null;
    if (isOrchestrationEnabled()) {
      try {
        orchestrator = getOrchestrationService();
        if (!this.orchestrationRecovered) {
          this.orchestrationRecovered = true;
          orchestrator.createEffectWorker().recover();
        }
        orchestrator.enqueueTurn(
          correlationId,
          {
            sessionKey,
            chatId,
            userId,
            threadId,
            updateId,
            message,
          },
          `enqueue:${correlationId}`,
        );
        orchestrator.startTurn(correlationId, `start:${correlationId}`);
        // provider.prompt executes inline inside this pool; mark its outbox
        // effect done so a worker never replays the prompt.
        orchestrator.completeInlineEffects(correlationId, "provider.prompt");
      } catch {
        orchestrator = null;
      }
    }
    const startedAt = Date.now();
    const baseEvent = { correlationId, chatId, threadId, updateId, userId, sessionId } as const;
    // P5: per-tool duration_ms (toolCallId → время старта).
    const toolStartedAt = new Map<string, number>();
    // Prompt 05: per-tool argumentsHash (не сырые args).
    const toolArgsHash = new Map<string, string>();

    // Prompt 02: Core AgentTrace — один trace на ход (id = correlationId).
    const trace = new TraceManager();
    trace.start({
      traceId: correlationId,
      sessionId,
      agentVersion: getAgentVersion(),
      userId,
      chatId: chatId ?? undefined,
      threadId,
      taskType: hasImage ? "image" : hasVoice ? "voice" : "text",
    });
    trace.addStep({ type: "input", status: "success", metadata: { textLen: message.length } });
    // Prompt 03: реестр активного trace по sessionId — Context Builder (core-agent
    // before_agent_start) добавит «context» step в этот же trace.
    registerTrace(sessionId, trace);

    const finish = (value: TelegramReply): void => {
      if (settled) return;
      settled = true;
      if (value.text) {
        evolutionSink?.emit({
          event_type: "message_sent",
          severity: turnOk ? "INFO" : "ERROR",
          conversation_id: `tg:${chatId ?? "unknown"}`,
          turn_id: correlationId,
          message_id: `${correlationId}:assistant`,
          channel: "telegram",
          message_role: "assistant",
          message_text: value.text,
          error_message: turnOk ? undefined : turnCode,
        });
      }
      evolutionSink?.emit({
        event_type: "turn_finished",
        severity: turnOk ? "INFO" : "ERROR",
        conversation_id: `tg:${chatId ?? "unknown"}`,
        turn_id: correlationId,
        channel: "telegram",
        duration_ms: Date.now() - startedAt,
        error_message: turnOk ? undefined : turnCode,
        metadata: { had_reply: Boolean(value.text?.trim()), had_file: Boolean(value.filePath), path_taken: pathTaken },
      });
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const usedSkills = getSessionUsedSkills(sessionId);
      unsubscribe();
      clearSessionScopes(sessionId);
      clearSessionContext(sessionId);
      clearRequestedFormat(sessionId);
      if (orchestrator) {
        try {
          if (turnCode === "timeout") {
            orchestrator.timeoutTurn(correlationId, `timeout:${correlationId}`);
          } else {
            orchestrator.completeTurn(correlationId, {
              ok: turnOk,
              reply: value,
              errorCode: turnOk ? undefined : turnCode,
            });
          }
          orchestrator.completeInlineEffects(correlationId, "turn.finalize");
          orchestrator.completeInlineEffects(correlationId, "provider.prompt");
        } catch {
          // orchestration is best-effort until fully adopted
        }
      }
      // Phase 2.3: восстановить модель после prompt (fire-and-forget).
      if (modelToRestore) {
        const restore = modelToRestore;
        modelToRestore = undefined;
        session.setModel(restore).catch(() => {});
      }
      // Obs v2: terminal state — один turn.end + generation.finish.
      emitTurnEnd({
        correlationId,
        chatId,
        threadId,
        userId,
        updateId,
        sessionKey: sessionId,
        ok: turnOk,
        code: turnCode,
        durationMs: Date.now() - startedAt,
        data: {
          hadReply: !!(value.text && value.text.trim()),
          hadFile: !!value.filePath,
          pathTaken,
          replyLen: value.text ? value.text.length : 0,
        },
      });
      emitGenerationFinish({
        correlationId,
        chatId,
        sessionKey: sessionId,
        ok: turnOk,
        code: turnOk ? "unknown" : "error",
        data: { usageAvailable: false },
      });
      // L1: запись experience на завершении хода (идемпотентно по correlationId).
      try {
        recordTurnExperience(getTurnExperienceStore(), {
          turnId: correlationId,
          task: message.slice(0, 2000),
          assistantResponse: (value.text || "").slice(0, 4000),
          success: turnOk,
          error: turnCode === "timeout" || turnCode === "prompt_error" ? turnCode : undefined,
          userId,
          sessionKey: sessionId,
          skillId: usedSkills[0],
        });
        // L2: skill quality outcomes — реально использованные skills хода.
        recordTurnSkillOutcomes(usedSkills, turnOk);
      } catch {
        // learning никогда не ломает ход.
      }
      // Prompt 02: завершаем trace + persist (никогда не ломает ход).
      try {
        const finalStatus: AgentTraceStatus =
          turnOk ? "success" : turnCode === "timeout" ? "timeout" : "failed";
        trace.addStep({
          type: "final",
          status: turnOk ? "success" : "failed",
          metadata: { responseLength: (value.text || "").length },
        });
        // Prompt 06: при провале — primaryFailure + failureChain.
        if (!turnOk) {
          const code = codeFromTurnCode(turnCode);
          const chain: FailureChainEntry[] = (trace.current?.steps ?? [])
            .filter((s) => s.status === "failed")
            .map((s) => ({ stepId: s.stepId, stepType: s.type }));
          trace.setFailure(
            { category: categoryForCode(code), code, explanation: turnCode },
            chain,
          );
        }
        const finished = trace.finish(finalStatus, {
          success: turnOk,
          responseLength: (value.text || "").length,
          errorCode: turnOk ? undefined : turnCode,
          // Prompt 07: реальный исход задачи (не только «модель не упала»).
          taskOutcome: computeTaskOutcome({
            ok: turnOk,
            hadReply: !!(value.text && value.text.trim()),
            needsUserInput: !!(value.inlineButtons && value.inlineButtons.length > 0),
          }),
        });
        if (isObsEnabled()) {
          getTraceStore().save(finished);
        }
      } catch {
        // trace никогда не ломает ход.
      } finally {
        unregisterTrace(sessionId);
      }
      resolveReply(value);
    };

    setSessionContext(
      sessionId,
      chatId
        ? {
            chatId,
            userId,
            threadId,
            updateId,
            ...(messageId !== undefined ? { messageId: String(messageId) } : {}),
            correlationId,
          }
        : undefined,
    );
    // Capability-scoped session: standard Telegram capabilities only; tools
    // outside the grant are blocked in the gateway executor.
    setSessionScopes(sessionId, scopesForMode("standard"));
    onProgress?.("⏳ Обрабатываю запрос…");

    logTelegramEvent({ event: "session.prompt.started", ...baseEvent });
    evolutionSink?.emit({
      event_type: "message_received",
      severity: "INFO",
      conversation_id: `tg:${chatId ?? "unknown"}`,
      turn_id: correlationId,
      message_id: messageId !== undefined ? String(messageId) : `${correlationId}:user`,
      channel: "telegram",
      message_role: "user",
      message_text: message,
    });
    evolutionSink?.emit({
      event_type: "turn_started",
      severity: "INFO",
      conversation_id: `tg:${chatId ?? "unknown"}`,
      turn_id: correlationId,
      channel: "telegram",
      metadata: { has_image: Boolean(hasImage), has_voice: Boolean(hasVoice), chat_type: chatType },
    });

    // Obs v2: turn.start (тот же correlationId до turn.end).
    // P0: textHash — короткий отпечаток входящего текста (сам текст НЕ логируется).
    const textHash = message
      ? createHash("sha256").update(message).digest("hex").slice(0, 12)
      : undefined;
    emitTurnStart({
      correlationId,
      chatId,
      threadId,
      userId,
      updateId,
      sessionKey: sessionId,
      data: {
        chatType,
        hasImage: !!hasImage,
        hasVoice: !!hasVoice,
        textLen: message.length,
        ...(textHash ? { textHash } : {}),
      },
    });

    const evolutionClient = createEvolutionClientFromEnv();
    if (evolutionClient?.configured && userId && isOwnerUserId(userId)) {
      const parsed = parseEvolutionCommand({
        text: message,
        conversationId: chatId ? `tg:${chatId}` : undefined,
        turnId: correlationId,
        messageIds: messageId !== undefined ? [String(messageId)] : undefined,
        channel: "telegram",
      });
      if (parsed) {
        try {
          const result = await evolutionClient.startInvestigation(parsed);
          const id = typeof result.investigation_id === "string" ? result.investigation_id : "unknown";
          const text = parsed.trigger === "user_feedback"
            ? `Передал разбор ошибки в контур исследования: ${id}. Статус и отчёт: evolution_get_investigation / evolution_get_report.`
            : `Запустил расследование в контуре исследования: ${id}. Статус и отчёт: evolution_get_investigation / evolution_get_report.`;
          finish({ text });
        } catch (err) {
          turnOk = false;
          turnCode = "evolution_request_failed";
          finish({ text: `Не удалось запустить контур исследования: ${err instanceof Error ? err.message : "evolution_request_failed"}` });
        }
        return reply;
      }
    }

    let streamedText = "";
    let usageRecorded = false;
    unsubscribe = session.subscribe((event) => {
      // R-08: record usage for every assistant message reported by the pi session.
      if (event.type === "message_end") {
        const msg = (event as { message?: { role?: string; model?: string; provider?: string; usage?: { input?: number; output?: number; cacheRead?: number } } }).message;
        if (recordAssistantMessageUsage(msg, { ...(userId ? { telegramId: userId } : {}), ...(userId ? { userId } : {}) })) {
          usageRecorded = true;
        }
        return;
      }
      if (event.type === "message_update") {
        const assistantEvent = (event as {
          assistantMessageEvent?: { type?: string; delta?: string };
        }).assistantMessageEvent;
        if (
          assistantEvent?.type === "text_delta" &&
          typeof assistantEvent.delta === "string" &&
          assistantEvent.delta.length > 0
        ) {
          streamedText += assistantEvent.delta;
          onProgress?.(`💬 ${streamedText.slice(-3800)}`);
        }
        return;
      }
      // P5: per-tool duration_ms. args/result НЕ логируются (содержимое).
      if (event.type === "tool_execution_start") {
        toolStartedAt.set(event.toolCallId, Date.now());
        toolArgsHash.set(event.toolCallId, hashToolArgs(event.args));
        onProgress?.(`🛠 ${event.toolName}…`);
        // P0: tool.start — только имена ключей аргументов, не значения.
        emit({
          component: "tool",
          event: "tool.start",
          correlationId,
          chatId,
          sessionKey: sessionId,
          data: {
            toolName: event.toolName,
            argsKeys:
              event.args && typeof event.args === "object"
                ? Object.keys(event.args as Record<string, unknown>)
                : [],
          },
        });
        return;
      }
      if (event.type === "tool_execution_end") {
        const toolStart = toolStartedAt.get(event.toolCallId);
        const argsHash = toolArgsHash.get(event.toolCallId);
        toolStartedAt.delete(event.toolCallId);
        toolArgsHash.delete(event.toolCallId);
        const toolDuration = toolStart !== undefined ? Date.now() - toolStart : undefined;
        onProgress?.(event.isError ? `⚠️ ${event.toolName}` : `✅ ${event.toolName}`);
        logTelegramEvent({
          event: "tool.execution.completed",
          ...baseEvent,
          toolName: event.toolName,
          durationMs: toolDuration,
          status: event.isError ? "failed" : "ok",
        });
        // P0: tool.end — только безопасная сводка (без содержимого результата).
        emit({
          component: "tool",
          event: "tool.end",
          correlationId,
          chatId,
          sessionKey: sessionId,
          ok: !event.isError,
          durationMs: toolDuration,
          code: event.isError ? "tool_error" : undefined,
          data: {
            toolName: event.toolName,
            argsHash,
            resultSummary: { ok: !event.isError },
          },
        });
        // Prompt 05: ToolTrace step (имя тула + argsHash + тайминг; без args/result).
        trace.addStep({
          type: event.isError ? "tool_result" : "tool_call",
          status: event.isError ? "failed" : "success",
          durationMs: toolDuration,
          metadata: {
            tool: buildToolTrace({
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              startedAt: toolStart !== undefined ? new Date(toolStart).toISOString() : new Date().toISOString(),
              durationMs: toolDuration,
              status: event.isError ? "failed" : "success",
              argumentsHash: argsHash,
              errorCode: event.isError ? "tool_error" : undefined,
            }),
          },
        });
        // Prompt 05: валидация результата — при invalid → validation step.
        const validation = validateToolResult(event.result);
        if (!validation.valid) {
          trace.addStep({
            type: "validation",
            status: "failed",
            metadata: { toolName: event.toolName, reason: validation.reason },
          });
        }
        return;
      }
      if (event.type !== "agent_end") return;
      const text = session.getLastAssistantText();
      // R-08: if the provider gave no usage events, record a length-based estimate.
      if (!usageRecorded && text && text.trim()) {
        usageRecorded = recordEstimatedTurnUsage({
          prompt: message,
          reply: text,
          model: loadEffectiveConfig()?.models?.main?.model,
          attribution: { ...(userId ? { telegramId: userId } : {}), ...(userId ? { userId } : {}) },
        });
      }
      // Pick up any file a tool registered for this session (report-generator)
      // plus inline buttons (approval-gate) queued during the turn.
      const file = takeSessionFileRecord(sessionId);
      const inlineButtons = takeSessionInlineButtons(sessionId);
      // Format contract (последняя линия защиты): не прикрепляем файл, если
      // пользователь просил ответ в чате или другой формат.
      let deliverFile = file;
      let formatNote = "";
      if (file) {
        const guard = checkFileDelivery(sessionId, formatFromPath(file.filePath));
        if (!guard.allowed) {
          deliverFile = undefined;
          formatNote = formatGuardUserNote(sessionId) ?? "";
        }
      }
      logTelegramEvent({
        event: "session.prompt.completed",
        ...baseEvent,
        durationMs: Date.now() - startedAt,
        status: "ok",
        artifactId: deliverFile?.dedupeKey,
      });
      const baseText = text && text.trim() ? text : emptyResponseText("empty_model_response");
      finish({
        text: formatNote ? `${baseText}\n\n${formatNote}` : baseText,
        filePath: deliverFile?.filePath,
        documentCaption: deliverFile?.caption,
        inlineButtons,
      });
    });

    // PROMPT 2: watchdog — agent runtime не завершил lifecycle вовремя.
    timer = setTimeout(() => {
      // PROMPT 4: аномалия lifecycle фиксируется диагностикой.
      logTelegramError({
        operation: "agent_prompt",
        stage: "watchdog",
        sessionId,
        chatId,
        userId,
        threadId,
      });
      logTelegramEvent({
        event: "session.prompt.timeout",
        ...baseEvent,
        durationMs: Date.now() - startedAt,
        status: "timeout",
      });
      turnOk = false;
      turnCode = "timeout";
      finish({ text: PROMPT_TIMEOUT_MESSAGE });
      // PROMPT 7: зависший prompt остаётся фоновым — recycle сессии, чтобы
      // следующий ход не ушёл в ту же (висящую) сессию и не раскачивал tools/history.
      this.recycleSession(sessionKey, session);
    }, this.promptTimeoutMs);

    // Phase 2.1/2.2/2.3: маршрутизация + budget + apply на модель (fail-safe; флаги off → ноль накладных).
    let routed: PoolRoutingResult = { decision: null, budget: null };
    let flashModelId: string | undefined;
    try {
      const cfg = loadEffectiveConfig();
      const flashDeps = cfg ? flashDepsFromConfig(cfg) : undefined;
      flashModelId = flashDeps?.model ?? undefined;
      routed = await preparePoolRouting(
        { text: message, hasImage, hasVoice, chatType },
        {
          env: process.env,
          flash: flashDeps,
        },
      );
    } catch {
      // fail-safe: routing никогда не роняет ход
    }

    // Output-format contract: фиксируем формат запроса на весь ход, чтобы
    // инструменты (generate_report / send_file) не могли подменить его PDF-ом.
    setRequestedFormat(sessionId, detectFormatIntent(message));

    // Stage 3 unified core rollout: shadow DecisionPlan without provider/tool calls.
    // Opt-in only (GRIHA_TG_CORE=shadow); failures never affect the real turn.
    if (isCoreShadowEnabled() && (!chatType || chatType === "private")) {
      try {
        const shadow = buildCoreShadowRecord(
          {
            sessionId,
            ...(chatId ? { chatId } : {}),
            ...(threadId !== undefined ? { threadId: String(threadId) } : {}),
            ...(userId ? { userId: String(userId) } : {}),
            text: message,
            isGroupChat: chatType === "group" || chatType === "supergroup",
          },
          {
            ...(routed.decision?.role ? { role: routed.decision.role } : {}),
            ...(routed.decision?.complexity ? { complexity: routed.decision.complexity } : {}),
            ...(routed.decision?.kind ? { kind: routed.decision.kind } : {}),
            ...(routed.budget?.initialMaxTokens !== undefined ? { initialMaxTokens: routed.budget.initialMaxTokens } : {}),
          },
        );
        logTelegramEvent({
          event: "core.shadow",
          ...baseEvent,
          status: shadow.domain,
          reason: shadow.action,
          role: shadow.legacy.role,
          complexity: shadow.legacy.complexity,
          kind: shadow.legacy.kind,
          initialMaxTokens: shadow.legacy.initialMaxTokens,
        });
        emit({
          level: "info",
          component: "runtime.routing",
          event: "core.shadow",
          correlationId,
          chatId,
          threadId,
          userId,
          sessionKey: sessionId,
          data: { ...shadow },
        });
      } catch (err) {
        logTelegramEvent({
          event: "core.shadow.failed",
          ...baseEvent,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Phase 2.3 (STRATEGY B): применить budget + flash-модель к session (setModel → restore в finish).
    const previousModel = session.model;
    if (routed.budget && previousModel) {
      modelToRestore = previousModel;
      try {
        // A) role=flash → deepseek-v4-flash; main/vision → текущая модель (не переключаем вслепую).
        const baseModel =
          routed.decision?.role === "flash" && flashModelId
            ? { ...previousModel, id: flashModelId, name: flashModelId }
            : previousModel;
        await session.setModel(applyBudgetToModel(baseModel, routed.budget));
        budgetApplyStrategy = "set_model";
      } catch {
        budgetApplyStrategy = "none";
      }
    }

    if (routed.decision) {
      logTelegramEvent({
        event: "routing.decision",
        ...baseEvent,
        role: routed.decision.role,
        complexity: routed.decision.complexity,
        kind: routed.decision.kind,
        confidence: routed.decision.confidence,
        source: routed.decision.source,
        reason: routed.decision.reason,
        flashCalled: routed.decision.source === "flash_llm",
        flashErrorCode: routed.decision.flashErrorCode,
        flashErrorMessage: routed.decision.flashErrorMessage,
        budgetApplied: budgetApplyStrategy === "set_model",
        budgetApplyStrategy,
        initialMaxTokens: routed.budget?.initialMaxTokens,
        policyVersion: routed.budget?.policyVersion,
      });
    }

    // Obs v2: routing.decision (emit) + generation.budget.
    if (routed.decision) {
      emit({
        level: "info",
        component: "runtime.routing",
        event: "routing.decision",
        correlationId,
        chatId,
        threadId,
        userId,
        sessionKey: sessionId,
        data: {
          role: routed.decision.role,
          complexity: routed.decision.complexity,
          kind: routed.decision.kind,
          confidence: routed.decision.confidence,
          source: routed.decision.source,
          reason: routed.decision.reason,
          flashCalled: routed.decision.source === "flash_llm",
          flashErrorCode: routed.decision.flashErrorCode,
          flashErrorMessage: routed.decision.flashErrorMessage,
        },
      });
    }
    if (routed.budget) {
      emitGenerationBudget({
        correlationId,
        chatId,
        sessionKey: sessionId,
        data: {
          policyVersion: routed.budget.policyVersion,
          complexity: routed.budget.complexity,
          kind: routed.budget.kind,
          initialMaxTokens: routed.budget.initialMaxTokens,
          softMaxTokens: routed.budget.softMaxTokens,
          hardMaxTokens: routed.budget.hardMaxTokens,
          temperature: routed.budget.temperature,
          budgetApplied: budgetApplyStrategy === "set_model",
          budgetApplyStrategy,
        },
      });
    }

    // report_dispatch fast-path: детерминированный PDF без свободного LLM-цикла
    // (фикс 300s hang + «только текст вместо PDF»). Один orchestrator, один send.
    // Guard: PDF допустим только при явном запросе PDF/документа. Excel/CSV/DOCX,
    // «ответь в чате» и generic data-вопросы сюда не попадают.
    if (routed.decision?.kind === "report_dispatch" && chatId) {
      if (!shouldRunReportPdfFastPath(routed.decision, message)) {
        pathTaken = "format_guard_no_pdf";
        emit({
          level: "info",
          component: "runtime.routing",
          event: "routing.format_guard",
          correlationId,
          chatId,
          threadId,
          userId,
          sessionKey: sessionId,
          data: { kind: routed.decision.kind, blocked: "pdf_not_requested" },
        });
      } else {
        pathTaken = "fast_report_pdf";
        const mode = detectReportMode(message);
        const itemQuery = detectItemQuery(message);
        let dispatchResult: ReportDispatchResult;
        if (isOrchestrationEnabled()) {
          try {
            const orch = getOrchestrationService();
            const result = await orch.runEffect(
              "report.render",
              `turn:${correlationId}`,
              { chatId, threadId, userId, mode, itemQuery },
              undefined,
              `report.render:${correlationId}`,
            );
            dispatchResult = result as unknown as ReportDispatchResult;
          } catch {
            dispatchResult = await runExpenseReportDispatch(
              { chatId, threadId, userId, mode, itemQuery },
              { repo: getDocumentsRepository() },
            );
          }
        } else {
          dispatchResult = await runExpenseReportDispatch(
            { chatId, threadId, userId, mode, itemQuery },
            { repo: getDocumentsRepository() },
          );
        }
        if (dispatchResult.ok) {
          finish({
            text: `Отчёт по расходам во вложении (${dispatchResult.periodLabel}, итого ${dispatchResult.totalAmount.toLocaleString("ru-RU")}).`,
            filePath: dispatchResult.filePath,
            documentCaption: `Отчёт по расходам за ${dispatchResult.periodLabel}`,
          });
        } else {
          finish({ text: dispatchResult.message });
        }
        return reply;
      }
    }

    try {
      // R-08: daily token budget for the Telegram runtime (accounting is always on;
      // the limit activates when GRIHA_TELEGRAM_DAILY_TOKEN_BUDGET > 0).
      const providerLimit = checkCanonicalProviderLimits(userId);
      if (providerLimit) {
        logTelegramEvent({
          event: "session.prompt.provider_limit_exceeded",
          ...baseEvent,
          status: "blocked",
          reason: providerLimit,
        });
        turnOk = false;
        turnCode = providerLimit;
        finish({ text: `Лимит провайдера исчерпан (${providerLimit}). Попробуйте позже.` });
        return reply;
      }
      const usageLedger = getTelegramUsageLedger();
      if (usageLedger?.isBudgetExceededFor(userId)) {
        logTelegramEvent({
          event: "session.prompt.budget_exceeded",
          ...baseEvent,
          durationMs: Date.now() - startedAt,
          status: "blocked",
          reason: "daily_budget_exceeded",
        });
        turnOk = false;
        turnCode = "daily_budget_exceeded";
        finish({ text: usageLedger.budgetExceededMessage(userId) });
        return reply;
      }
      // R-GR-3: rulesContext — явный per-turn префикс (не только первый ход).
      const fullMessage = rulesContext ? `${rulesContext}\n\n${message}` : message;
      // Flash contract: report_dispatch → guidance брать данные из tools/БД.
      // Format contract: явный формат / «ответь в чате» — жёсткое ограничение.
      const promptMessage = applyOutputFormatGuidance(
        applyRouteGuidance(fullMessage, routed.decision),
      );
      // Prompt 02: model step — вызов модели (без текста/токенов).
      trace.addStep({
        type: "model",
        status: "started",
        metadata: { role: routed.decision?.role, complexity: routed.decision?.complexity },
      });
      // ВАЖНО: не await зависшего prompt напрямую — иначе runPrompt (и очередь)
      // останутся pending после finish. Terminal state решает результат;
      // висящий prompt остаётся фоновым, его ошибка глушится settled-guard'ом.
      const promptPromise = withSpan(
        { correlationId, span: "agent.prompt", chatId, sessionKey: sessionId },
        () =>
          session.prompt(promptMessage, {
            source: "extension",
            ...(session.isStreaming ? { streamingBehavior: "followUp" as const } : {}),
          }),
      );
      promptPromise.catch((err: unknown) => {
        // PROMPT 4: ошибка хода — структурированная диагностика, без
        // пользовательского текста; пользователю — безопасное сообщение.
        logTelegramError({
          operation: "agent_prompt",
          stage: "prompt",
          sessionId,
          chatId,
          userId,
          threadId,
          error: err,
        });
        logTelegramEvent({
          event: "session.prompt.failed",
          ...baseEvent,
          durationMs: Date.now() - startedAt,
          status: "failed",
          reason: "prompt-error",
        });
        turnOk = false;
        turnCode = "prompt_error";
        finish({ text: "Не удалось получить ответ от Гриши." });
      });
    } catch (err) {
      // Синхронный throw session.prompt.
      logTelegramError({
        operation: "agent_prompt",
        stage: "prompt_sync",
        sessionId,
        chatId,
        userId,
        threadId,
        error: err,
      });
      logTelegramEvent({
        event: "session.prompt.failed",
        ...baseEvent,
        durationMs: Date.now() - startedAt,
        status: "failed",
        reason: "prompt-sync-error",
      });
      turnOk = false;
      turnCode = "prompt_error";
      finish({ text: "Не удалось получить ответ от Гриши." });
    }

    return reply;
  }

  async disposeAll(): Promise<void> {
    const entries = [...this.sessions.values()];
    this.sessions.clear();
    for (const entry of entries) {
      const session = await entry.sessionPromise.catch((err: unknown) => {
        // PROMPT 4: сбой создания сессии при shutdown не теряется.
        logTelegramError({
          operation: "dispose_all",
          stage: "session_create",
          error: err,
        });
        return null;
      });
      if (session) {
        clearSessionTrust(session.sessionId);
        clearPiToolRegistry(session.sessionId);
        session.dispose();
      }
    }
  }
}
