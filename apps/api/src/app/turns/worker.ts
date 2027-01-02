import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { getConfigDir } from "@griha/config";
import { BoundaryGuard } from "@griha/core";
import { recordBoundaryAudit } from "./boundary-audit.js";
import { actionHash, addTimeInTimeZone, assignmentAppliesToConversation, localYMD, nextOccurrence, parseIsoDurationMs, quietDeferUntil, capToolResultContent, detectGrishaAddress, extractMemoryCandidates, hasCapability, isToolAllowedForUser, looksLikeSecretText, prepareToolMessagesForCall, resolveToolOutputPolicy, resolveToolSwitches, toolApprovalDecision, type BackgroundJob, type Conversation, type PermissionMode, type NotificationRecord, type ReminderRecord, type Turn, type User } from "@griha/secretary-core";
import { AppSecretError, AppSecretVault, SqliteSecretaryMemoryPort, buildFeedbackCandidates, type SecretaryStore, type TurnFeedbackCandidateRecord } from "@griha/secretary-data";
import {
  ProviderError,
  type ChatImage,
  type ChatMessage,
  type ToolDefinition,
} from "@griha/providers";
import type { ProviderRuntimeConfig, ProviderService } from "../providers/service.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import { buildApprovalNotification } from "../notifications/approval-push.js";
import { cleanupOrphanVoiceFiles } from "../voice/cleanup.js";
import { notifyRoomMessage } from "../rooms/notifications.js";
import { getSecretaryRoomContextPayload, listSecretaryRoomsPayload, searchSecretaryRoomsPayload } from "../rooms/secretary-context.js";
import { dispatchRoomTelegramOutbox } from "../rooms/telegram-bridge.js";
import { TraceWriter, type TraceWriteStep, type TraceWriteStatus, type TraceWriteTrace } from "../observability/trace-writer.js";
import type { ConnectorService } from "../connectors/service.js";
import { cancelRegistry } from "./cancellation.js";
import { createEvolutionClientFromEnv, createPwaToolRegistry, DEFAULT_DELEGATION_LIMITS, DEFAULT_SUBAGENT_LIMITS, emptyResponseText, evaluateToolPolicy, EvolutionTelemetry, MAX_DELEGATION_PROMPT_CHARS, parseEvolutionCommand, requiredHostScope, resolveHostPath as resolvePolicyHostPath, sanitizeHostEnv, scopeAllowsHostTool, runTurnLoop, SubagentLimitManager, type EvolutionClient, type EvolutionSink, type SubagentLimits, type TelemetryCorrelation } from "@griha/core";
import { enforceDecisionRouter, isForbiddenModelTool, toolManifestFor } from "@griha/decision-core";
import { TOOL_CATALOG } from "@griha/tool-catalog";
import { HttpToolError, SERVER_TRUSTED_SECRET_REF, createHttpToolClientFromEnv, type HttpRequestInput, type HttpSecretResolver } from "@griha/http-client";
import { createWebFetchService, createWebSearchService, loadWebToolsConfig } from "@griha/web-tools";
import { createTgCliService, createTgCliVaultStore } from "@griha/tgcli";
import { validateUiSpec } from "@griha/generative-ui";
import { getWorkflowDefinition, isSafeWorkflowTool, resolveWorkflowSteps, WORKFLOW_DEFINITIONS } from "@griha/workflows";

import { buildDialogueContext, type DialogueContext } from "./context-builder.js";
import { reviewApprovalWithGuardian, type GuardianReviewer } from "../guardian/service.js";

let autoReviewReviewerOverride: GuardianReviewer | undefined;

export function setAutoReviewReviewerForTests(reviewer?: GuardianReviewer): void {
  autoReviewReviewerOverride = reviewer;
}
import { resolveCoffeeToken } from "./coffee-token.js";
import { TOOL_PACKS } from "./tool-packs.js";
import { compactConversation } from "./compaction.js";
import { TOKEN_EFFICIENCY_FLAGS, resolveProviderRoleForTurn, tokenEfficiencyFlag } from "./token-efficiency.js";
import { estimateInputTokens, runProviderCall, ProviderLimitError, type ProviderCallResult } from "./provider-call.js";
import { escapeExternalTags, sanitizeForAgent, scanForInjection } from "../security/prompt-guard.js";
import { executeWebFetch, executeWebSearch } from "../tools/web-tools.js";
import { discoverSkillsSync, filterSkillsForCapabilities, isSkillEnabledForTurn, readSkillBody, readSkillResource, sanitizeCapturedCall, type CapturedApiCall, type SkillOperationV2 } from "@griha/skills";
import { CliSkillManager } from "../cli-skills/manager.js";
import { evaluateExecPolicy, parsePolicyDocument, type ExecPolicyDocument } from "@griha/policy";
import { defaultSandboxPolicy, normalizeSandboxPolicy, RuntimeManager, type SandboxPolicy } from "@griha/runtime";
import { runEditVerification } from "../workspace/verify.js";
import { buildRepoMap, createShadowCheckpoint } from "@griha/workspace";
import { isPlanSafe, isToolAllowedByPolicy, type EffectiveToolPolicy } from "./tool-policy.js";
import { evaluateHooksWithPlugins } from "../hooks/service.js";
import { finalizeAutomationRuns, processDueAutomations, refreshAutomationRuns, updateAutomation } from "../automations/service.js";
import type { CliToolDescriptor, CliPrepareCommand } from "@griha/cli-tools";
import { createCliToolService, dynamicManifestEntries, loadCliToolDescriptors, mergedPwaToolCatalog } from "../tools/cli-tools.js";
import { getToolCatalogEntry, sideEffectForEntry } from "@griha/tool-catalog";
import { ensureApiKernel, actorFromTurn, actorFromUser, buildKernelRegistry, type ApiKernel } from "../kernel.js";
import { createBrowserTools } from "../browser/browser-tools.js";
import { RunExecutor, RunRecovery, type ToolResult } from "@griha/agent-kernel";
import { resolveSecretaryConfig } from "../config.js";
import { cachedSandboxMeta } from "../cli-skills/sandbox-probe.js";
import { COFFEE_AGENT_SECRET_NAME } from "./coffee-secret.js";

const execFileAsync = promisify(execFile);
// COF-02: один auto-seed coffee67 на арендатора одновременно внутри процесса.
const coffeeSeedInFlight = new Map<string, Promise<void>>();
// V4-26: отрицательный кэш неудачного авто-сида (tenant:user → until ms), чтобы
// повторные кофейные запросы не запускали sandbox-тест/активацию на каждый вызов.
const coffeeSeedNegativeUntil = new Map<string, number>();
const COFFEE_SEED_NEGATIVE_TTL_MS = 5 * 60_000;

function storeAuditHost(store: SecretaryStore, turn: Turn, action: string, targetId: string): void {
  store.appendAudit({
    tenantId: turn.tenantId,
    userId: turn.userId,
    action,
    targetType: "host",
    targetId,
  });
}

function normalizeCoffeeStores(payload: unknown): Array<{ uuid: string; name: string }> {
  const root = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  const nested = root?.data && typeof root.data === "object" && !Array.isArray(root.data) ? (root.data as Record<string, unknown>) : null;
  const candidates: unknown[] = Array.isArray(payload)
    ? payload
    : root && Array.isArray(root.stores)
      ? root.stores
      : root && Array.isArray(root.items)
        ? root.items
        : root && Array.isArray(root.data)
          ? root.data
          : nested && Array.isArray(nested.stores)
            ? nested.stores
            : nested && Array.isArray(nested.items)
              ? nested.items
              : [];
  const stores: Array<{ uuid: string; name: string }> = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const record = candidate as Record<string, unknown>;
    const uuidRaw = record.uuid ?? record.storeUuid ?? record.store_uuid ?? record.id;
    const uuid = typeof uuidRaw === "string" ? uuidRaw.trim() : "";
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    const nameRaw = record.name ?? record.label ?? record.title ?? uuid;
    stores.push({ uuid, name: typeof nameRaw === "string" && nameRaw.trim() ? nameRaw.trim() : uuid });
  }
  return stores;
}

function normalizeKernelToolResult(raw: unknown): ToolResult {
  if (raw && typeof raw === "object") {
    if ("ok" in raw && typeof raw.ok === "boolean") return raw as ToolResult;
    if ("error" in raw && typeof raw.error === "string") {
      return { ok: false, error: { code: raw.error, message: raw.error } };
    }
  }
  return { ok: true, value: raw };
}

function parseToolArgs(raw: string): { args: Record<string, unknown>; error?: "invalid_json" | "not_object" } {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { args: {}, error: "not_object" };
    return { args: parsed as Record<string, unknown> };
  } catch {
    return { args: {}, error: "invalid_json" };
  }
}

function parseCapturedCallJson(raw: unknown): CapturedApiCall | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (!("method" in parsed) || typeof parsed.method !== "string") return null;
    if (!("url" in parsed) || typeof parsed.url !== "string") return null;
    if (!("status" in parsed) || typeof parsed.status !== "number") return null;
    const call: CapturedApiCall = {
      method: parsed.method.toUpperCase(),
      url: parsed.url,
      status: parsed.status,
      ...("requestBody" in parsed ? { requestBody: parsed.requestBody } : {}),
      ...("responseBody" in parsed ? { responseBody: parsed.responseBody } : {}),
      ...("responseContentType" in parsed && typeof parsed.responseContentType === "string" ? { responseContentType: parsed.responseContentType } : {}),
      ...("capturedAt" in parsed && typeof parsed.capturedAt === "string" ? { capturedAt: parsed.capturedAt } : {}),
    };
    return call;
  } catch {
    return null;
  }
}

function readSkillOperations(value: unknown): Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }> {
  if (!Array.isArray(value)) return [];
  const operations: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }> = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    if (!("id" in raw) || typeof raw.id !== "string") continue;
    if (!("method" in raw) || typeof raw.method !== "string") continue;
    if (!("path" in raw) || typeof raw.path !== "string") continue;
    const method = raw.method.toUpperCase();
    if (method !== "GET" && method !== "POST" && method !== "PUT" && method !== "PATCH" && method !== "DELETE" && method !== "HEAD") continue;
    const write = method !== "GET" && method !== "HEAD";
    const inputSchema = "input_schema" in raw && raw.input_schema && typeof raw.input_schema === "object" && !Array.isArray(raw.input_schema) ? raw.input_schema as Record<string, unknown> : undefined;
    const outputSchema = "output_schema" in raw && raw.output_schema && typeof raw.output_schema === "object" && !Array.isArray(raw.output_schema) ? raw.output_schema as Record<string, unknown> : undefined;
    const revertRef = "revert_ref" in raw && typeof raw.revert_ref === "string" && raw.revert_ref.trim() ? raw.revert_ref.trim() : undefined;
    operations.push({
      id: raw.id,
      method: method as SkillOperationV2["method"],
      path: raw.path,
      ...("summary" in raw && typeof raw.summary === "string" ? { summary: raw.summary } : {}),
      ...(inputSchema ? { input_schema: inputSchema } : {}),
      ...(outputSchema ? { output_schema: outputSchema } : {}),
      risk: "risk" in raw && raw.risk === "write" ? "write" : write ? "write" : "read_only",
      ...(write || ("risk" in raw && raw.risk === "write") ? { requires_approval: true } : {}),
      ...("replay_policy" in raw && (raw.replay_policy === "replay" || raw.replay_policy === "reexecute") ? { replay_policy: raw.replay_policy } : {}),
      ...(write ? { idempotency_key: "required" as const } : {}),
      ...(revertRef ? { revert_ref: revertRef } : {}),
      ...("cache_ttl_sec" in raw && typeof raw.cache_ttl_sec === "number" ? { cache_ttl_sec: raw.cache_ttl_sec } : {}),
    });
  }
  return operations;
}

const PROMISE_ACTION_RE =
  /(?:сейчас|уже)\s+(?:проверю|запрошу|отправлю|сохраню|выполню|вызову|найду|сделаю)|(?:отправляю|запрашиваю|сохраняю|проверяю|вызываю\s+инструмент)|запрос\s+(?:отправлен|ушёл|выполняется)/i;
const NEGATION_RE = /не\s+(?:могу|буду|отправляю|проверяю|сохраняю)|нет\s+доступного\s+инструмента/i;

function summarizeToolArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  if (typeof args.method === "string") summary.method = args.method.toUpperCase();
  if (typeof args.url === "string") {
    try {
      const parsed = new URL(args.url);
      summary.url = `${parsed.origin}${parsed.pathname}`;
      if (parsed.search) summary.queryKeys = [...parsed.searchParams.keys()].slice(0, 10);
    } catch {
      summary.url = args.url.slice(0, 120);
    }
  }
  if (typeof args.query === "string") summary.query = args.query.slice(0, 120);
  if (typeof args.storeUuid === "string") summary.storeUuid = args.storeUuid;
  if (typeof args.month === "string") summary.month = args.month;
  if (typeof args.day === "string") summary.day = args.day;
  if (typeof args.status === "string") summary.status = args.status;
  if (typeof args.auth === "object" && args.auth && !Array.isArray(args.auth) && "secretRef" in args.auth) {
    summary.secretRef = String(args.auth.secretRef);
  }
  if (name === "coffee_sales_sellers" || name.startsWith("coffee_")) summary.tool = name;
  return summary;
}

function numberEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name] ?? "");
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

function redactToolArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/key|token|password|secret|hash/i.test(key)) out[key] = "[redacted]";
    else if (typeof value === "string") out[key] = value.length > 200 ? `${value.slice(0, 200)}…` : value;
    else if (typeof value === "number" || typeof value === "boolean" || value === null) out[key] = value;
  }
  return out;
}

/**
 * Next recurrence in the user's timezone (R-28): DAILY/WEEKLY/MONTHLY, DST-safe,
 * MONTHLY clamps the day (31 Jan + 1 month → 28/29 Feb).
 */
export function nextRecurrence(schedule: ReminderRecord["schedule"], fromIso: string, timeZone?: string): string | undefined {
  if (schedule.kind !== "rrule") return undefined;
  const parts = Object.fromEntries(schedule.rrule.split(";").map((part) => part.split("=", 2) as [string, string]));
  const freq = (parts.FREQ ?? "").toUpperCase();
  const interval = Math.max(1, Number(parts.INTERVAL ?? "1") || 1);
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY") return undefined;
  const base = new Date(fromIso);
  if (!Number.isFinite(base.getTime())) return undefined;
  if (freq === "DAILY") return addTimeInTimeZone(fromIso, { days: interval }, timeZone);
  if (freq === "WEEKLY") return addTimeInTimeZone(fromIso, { days: 7 * interval }, timeZone);
  return addTimeInTimeZone(fromIso, { months: interval }, timeZone);
}

export interface CoffeeSecretRefInput {
  explicitAgentRef?: string;
  hasAgentSecret: boolean;
  hasEnvToken: boolean;
}

/**
 * COF-04/D13(в): приоритет источника токена 6.7 Coffee.
 * Явный `GRIHA_COFFEE_AGENT_SECRET_REF` → env (через `resolveCoffeeToken` из
 * `./coffee-token.js`, W1-01) → сохранённый в чате секрет.
 * Env-ветка возвращает `SERVER_TRUSTED_SECRET_REF` (значение едет отдельной
 * серверной опцией `resolvedSecret`, см. W1-01) — `env:`-ref из модели запрещён.
 */
export function resolveCoffeeSecretRef(input: CoffeeSecretRefInput): string | undefined {
  const explicit = input.explicitAgentRef?.trim();
  if (explicit) return explicit;
  if (input.hasEnvToken) return SERVER_TRUSTED_SECRET_REF;
  if (input.hasAgentSecret) return `secret:${COFFEE_AGENT_SECRET_NAME}`;
  return undefined;
}

/** Коды сбоя `coffee67`-скилла, при которых имеет смысл откатиться на legacy-обработчик (COF-05). */
export const COFFEE_SKILL_FALLBACK_CODES: readonly string[] = [
  "skill-secret-missing",
  "validation-error",
  "skill-not-found",
  "skill-operation-not-found",
];

/** Достаёт код сбоя из ответа `CliSkillManager.run`. */
export function coffeeSkillFailureCode(skillResult: Record<string, unknown>): string | undefined {
  if (typeof skillResult.errorCode === "string") return skillResult.errorCode;
  if (typeof skillResult.error === "string") return skillResult.error;
  return undefined;
}

export function shouldFallbackToLegacyCoffee(errorCode: string | undefined): boolean {
  return typeof errorCode === "string" && COFFEE_SKILL_FALLBACK_CODES.includes(errorCode);
}

export class TurnWorker {
  private timer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private running = false;
  private lastHeartbeatAtMs: number | null = null;
  private lastTickStartedAtMs: number | null = null;
  private lastTickFinishedAtMs: number | null = null;
  private lastTickError: string | null = null;
  private tickCount = 0;
  private readonly workerId = `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  private readonly httpClient = createHttpToolClientFromEnv();
  private readonly webConfig = loadWebToolsConfig();
  private readonly webFetchService = createWebFetchService({ httpClient: this.httpClient, config: this.webConfig });
  private readonly webSearchService = createWebSearchService(this.webConfig);
  private readonly evolutionClient: EvolutionClient | undefined = createEvolutionClientFromEnv();
  private lastCleanupAt = 0;
  private lastReminderSweepAt = 0;
  private lastFeedbackCandidatesAt = 0;
  private readonly secretVault: AppSecretVault;
  private readonly cliSkills: CliSkillManager;
  private readonly kernel: ApiKernel;
  private readonly pendingUi = new Map<string, unknown>();
  private readonly liveTurnTools = new Map<string, { tools: ToolDefinition[]; names: Set<string>; advertised: string[]; gate: Set<string>; toolPolicy?: EffectiveToolPolicy }>();
  private readonly traceWriter = new TraceWriter();
  private readonly telemetry?: EvolutionTelemetry;
  private readonly telemetryCorrelations = new Map<string, TelemetryCorrelation>();
  private readonly turnSessionStates = new Map<string, { sessionId: string; incarnation: number }>();
  private kernelExecutor: RunExecutor | null = null;
  private kernelRecovery: RunRecovery | null = null;

  constructor(
    private readonly store: SecretaryStore,
    private readonly providers: ProviderService,
    private readonly now: () => Date = () => new Date(),
    private readonly notifications?: NotificationDispatcher,
    private readonly connectors?: ConnectorService,
    secretVault?: AppSecretVault,
    private readonly evolution?: EvolutionSink,
    private readonly cliFetchImpl?: typeof fetch,
    private readonly voiceDir?: string,
    private readonly roomBridgeFetchImpl?: typeof fetch,
    kernel?: ApiKernel,
  ) {
    this.secretVault = secretVault ?? new AppSecretVault(store);
    this.cliSkills = new CliSkillManager(this.store, this.secretVault);
    this.kernel = kernel ?? ensureApiKernel(store, resolveSecretaryConfig());
    this.telemetry = this.evolution?.isEnabled
      ? new EvolutionTelemetry({ sink: this.evolution, service: "api", environment: process.env.NODE_ENV ?? "production" })
      : undefined;
  }

  private correlationForTurn(turn: Pick<Turn, "id" | "conversationId">): TelemetryCorrelation {
    const existing = this.telemetryCorrelations.get(turn.id);
    if (existing) return existing;
    const correlation: TelemetryCorrelation = { turn_id: turn.id, conversation_id: turn.conversationId, task_id: turn.id };
    this.telemetryCorrelations.set(turn.id, correlation);
    return correlation;
  }

  private beginSessionState(turn: Turn): void {
    try {
      const sessionId = turn.sessionId ?? `pwa:${turn.conversationId}`;
      const existing = this.store.getSessionState(sessionId, turn.tenantId);
      const sameWorker = existing && String(existing.worker_id ?? "") === this.workerId;
      const incarnation = existing
        ? sameWorker
          ? Number(existing.incarnation ?? 1)
          : Number(existing.incarnation ?? 0) + 1
        : 1;
      this.store.upsertSessionState({
        sessionId,
        tenantId: turn.tenantId,
        userId: turn.userId,
        conversationId: turn.conversationId,
        ...(existing ? {} : { desired: { mode: turn.mode ?? "auto", stop: false } }),
        status: "running",
        workerId: this.workerId,
        incarnation,
      });
      this.turnSessionStates.set(turn.id, { sessionId, incarnation });
    } catch {
      // Session tracking is observational and must not block a turn.
    }
  }

  private finishSessionState(turn: Turn): void {
    try {
      const tracked = this.turnSessionStates.get(turn.id);
      if (!tracked) return;
      const current = this.store.getSessionState(tracked.sessionId, turn.tenantId);
      if (!current) return;
      const fresh = this.store.getTurn(turn.id);
      const status = String(fresh?.status ?? "completed");
      this.store.recordSessionObservation({
        sessionId: tracked.sessionId,
        tenantId: turn.tenantId,
        workerId: this.workerId,
        incarnation: tracked.incarnation,
        seq: Number(current.report_seq ?? 0) + 1,
        observed: {
          lastTurnId: turn.id,
          turnStatus: status,
          finishedAt: fresh?.finishedAt ?? null,
        },
        status: status === "cancelled" ? "cancelled" : status === "waiting_approval" ? "waiting_approval" : "idle",
      });
    } catch {
      // Session tracking is observational.
    }
  }

  start(intervalMs = 200): void {
    if (this.timer) return;
    this.lastHeartbeatAtMs = Date.now();
    const heartbeatMs = Math.max(1_000, Number(process.env.GRIHA_WORKER_HEARTBEAT_MS ?? 5_000) || 5_000);
    this.heartbeatTimer = setInterval(() => {
      this.lastHeartbeatAtMs = Date.now();
    }, heartbeatMs);
    this.heartbeatTimer.unref?.();
    this.timer = setInterval(() => {
      // Фоновый тик (каждые 200 мс) уважает троттлинг sweep'а напоминаний; ручной/тестовый tick() — без него.
      void this.tick(false).catch((err: unknown) => console.error("[app-worker]", err instanceof Error ? err.message : String(err)));
    }, intervalMs);
    this.timer.unref?.();
  }

  isStarted(): boolean {
    return this.timer !== null;
  }

  /** Process-liveness snapshot for /ready and /metrics. */
  liveness(nowMs = Date.now()): {
    started: boolean;
    running: boolean;
    lastHeartbeatAt: string | null;
    lastHeartbeatAgeMs: number | null;
    lastTickAt: string | null;
    lastTickError: string | null;
    tickCount: number;
  } {
    const started = this.timer !== null;
    const lastTickMs = this.lastTickFinishedAtMs ?? this.lastTickStartedAtMs;
    return {
      started,
      running: this.running,
      lastHeartbeatAt: this.lastHeartbeatAtMs === null ? null : new Date(this.lastHeartbeatAtMs).toISOString(),
      lastHeartbeatAgeMs: this.lastHeartbeatAtMs === null ? null : Math.max(0, nowMs - this.lastHeartbeatAtMs),
      lastTickAt: lastTickMs === null ? null : new Date(lastTickMs).toISOString(),
      lastTickError: this.lastTickError,
      tickCount: this.tickCount,
    };
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.lastHeartbeatAtMs = null;
  }

  private concurrency(): number {
    const raw = Number(process.env.GRIHA_WORKER_CONCURRENCY ?? "");
    if (!Number.isFinite(raw) || raw <= 0) return 2;
    return Math.min(8, Math.max(1, Math.floor(raw)));
  }

  /**
   * R-10: expire stale approvals (TTL 10 min) and finish the waiting turn so it
   * never stays in waiting_approval forever.
   */
  private expireApprovalsInTick(): void {
    this.store.expireApprovals({
      onExpired: ({ approvalId, turnId }) => {
        if (!turnId) return;
        const turn = this.store.getTurn(turnId);
        if (!turn || turn.status !== "waiting_approval") return;
        const message = "Подтверждение истекло (10 минут). Повторите запрос.";
        this.store.appendEvent(turnId, "approval.expired", { approvalId });
        this.store.appendEvent(turnId, "message.delta", { text: message });
        const saved = this.store.appendMessage({ conversationId: turn.conversationId, turnId, role: "assistant", content: message });
        this.store.appendEvent(turnId, "message.completed", { messageId: saved.id, content: message });
        this.store.appendEvent(turnId, "turn.failed", { error: "approval_expired" });
        this.store.appendEvent(turnId, "done", { status: "failed", error: "approval_expired" });
        this.store.finishTurn(turnId, "failed", "approval_expired");
        this.recordAssignmentProgress(turnId, "failed");
      },
    });
  }

  async tick(forceReminderSweep = true): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    this.lastTickStartedAtMs = Date.now();
    try {
      this.store.requeueStaleTurns();
      this.store.requeueStaleJobs();
      this.expireApprovalsInTick();
      const scheduledWorkflows = this.store.dispatchDueWorkflowSchedules();
      const automationsTriggered = processDueAutomations(this.store, this.now());
      const subagentsProcessed = await this.processSubagentRuns();
      const workflowProcessed = await this.processWorkflowRuns();
      await this.processKernelRuns();
      // R-15: claim first, run up to K turn slots concurrently, then do housekeeping.
      const concurrency = this.concurrency();
      const work: Array<Promise<unknown>> = [];
      while (work.length < concurrency) {
        const turn = this.store.claimNextTurn(this.workerId);
        if (!turn) break;
        work.push(this.executeTurnWithTrace(turn));
      }
      if (work.length === 0) {
        while (work.length < concurrency) {
          const job = this.store.claimNextJob(this.workerId, this.jobLeaseMs());
          if (!job) break;
          work.push(this.executeJob(job));
        }
      }
      const nowMs = this.now().getTime();
      if (nowMs - this.lastCleanupAt > 60 * 60_000) {
        this.lastCleanupAt = nowMs;
        this.store.cleanupRetention({ now: this.now() });
        this.store.cleanupPendingAttachments(this.now().toISOString(), 24 * 60 * 60_000);
        this.store.purgeExpiredEphemeralConversations(this.now().toISOString());
        if (this.voiceDir) cleanupOrphanVoiceFiles({ voiceDir: this.voiceDir, store: this.store });
      const retentionRaw = Number(process.env.GRIHA_LIVE_SESSION_RETENTION_MS ?? "");
      const retentionMs = Number.isFinite(retentionRaw) && retentionRaw > 0 ? retentionRaw : 24 * 60 * 60_000;
      this.store.deleteExpiredLiveSessions(new Date(nowMs - retentionMs).toISOString());
      this.store.deleteExpiredApiSkillCaptures(new Date(nowMs - 24 * 60 * 60_000).toISOString());
        this.store.checkpointWal();
      }
      this.maybeExportFeedbackCandidates(nowMs);
      this.dispatchDueReminders();
      const notificationResult = this.notifications ? await this.notifications.dispatchDue(20) : undefined;
      const roomTelegramResult = await dispatchRoomTelegramOutbox({
        store: this.store,
        now: this.now,
        ...(this.roomBridgeFetchImpl ? { fetchImpl: this.roomBridgeFetchImpl } : {}),
      });
      if (work.length > 0) {
        await Promise.allSettled(work);
        finalizeAutomationRuns(this.store);
        this.lastTickError = null;
        this.tickCount += 1;
        return true;
      }
      const didWork = Boolean(
        workflowProcessed ||
        scheduledWorkflows > 0 ||
        automationsTriggered > 0 ||
        subagentsProcessed > 0 ||
        notificationResult &&
          (notificationResult.delivered > 0 ||
            notificationResult.partial > 0 ||
            notificationResult.failed > 0 ||
            notificationResult.retried > 0) ||
        roomTelegramResult.processed > 0
      );
      this.lastTickError = null;
      this.tickCount += 1;
      return didWork;
    } catch (error) {
      this.lastTickError = error instanceof Error ? error.message : "tick_error";
      throw error;
    } finally {
      this.lastTickFinishedAtMs = Date.now();
      this.running = false;
    }
  }

  private writeFeedbackCandidatesSnapshot(outPath: string, items: readonly TurnFeedbackCandidateRecord[], generatedAt: string, tenantId?: string): void {
    const payload = buildFeedbackCandidates(items, generatedAt, tenantId);
    fs.mkdirSync(path.dirname(outPath), { recursive: true, mode: 0o700 });
    const tempPath = `${outPath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tempPath, outPath);
  }

  private maybeExportFeedbackCandidates(nowMs: number): void {
    if (process.env.GRIHA_FEEDBACK_CANDIDATES !== "1") return;
    const intervalRaw = Number(process.env.GRIHA_FEEDBACK_CANDIDATES_INTERVAL_MS ?? 24 * 60 * 60_000);
    const intervalMs = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : 24 * 60 * 60_000;
    if (nowMs - this.lastFeedbackCandidatesAt < intervalMs) return;
    this.lastFeedbackCandidatesAt = nowMs;
    const configuredPath = process.env.GRIHA_FEEDBACK_CANDIDATES_PATH?.trim();
    const requestedTenant = process.env.GRIHA_FEEDBACK_CANDIDATES_TENANT_ID?.trim();
    const generatedAt = this.now().toISOString();
    const safeTenantId = (tenantId: string): string => tenantId.replace(/[^A-Za-z0-9._-]/g, "_");
    try {
      if (requestedTenant) {
        const items = this.store.listTurnFeedbackCandidates({ tenantId: requestedTenant, limit: 200 });
        const outPath = configuredPath || path.join(getConfigDir(), "evals", "feedback-candidates", `${safeTenantId(requestedTenant)}.json`);
        this.writeFeedbackCandidatesSnapshot(outPath, items, generatedAt, requestedTenant);
        return;
      }
      const tenants = this.store.listTenantsWithTurnFeedback();
      if (tenants.length === 0) {
        if (configuredPath) this.writeFeedbackCandidatesSnapshot(configuredPath, [], generatedAt);
        return;
      }
      if (configuredPath) {
        if (tenants.length === 1) {
          const tenantId = tenants[0]!;
          const items = this.store.listTurnFeedbackCandidates({ tenantId, limit: 200 });
          this.writeFeedbackCandidatesSnapshot(configuredPath, items, generatedAt, tenantId);
          return;
        }
        console.warn("[app-worker] GRIHA_FEEDBACK_CANDIDATES_PATH ignored for multi-tenant export; writing per-tenant files");
      }
      const dir = path.join(getConfigDir(), "evals", "feedback-candidates");
      for (const tenantId of tenants) {
        const items = this.store.listTurnFeedbackCandidates({ tenantId, limit: 200 });
        this.writeFeedbackCandidatesSnapshot(path.join(dir, `${safeTenantId(tenantId)}.json`), items, generatedAt, tenantId);
      }
    } catch (error) {
      console.warn("[app-worker] feedback candidates export failed:", error instanceof Error ? error.message : String(error));
    }
  }

  private parseWorkflowJson(value: unknown): Record<string, unknown> {
    if (typeof value !== "string" || !value) return {};
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  private workflowView(row: Record<string, unknown>): Record<string, unknown> {
    return {
      id: String(row.id),
      name: String(row.name),
      status: String(row.status),
      input: this.parseWorkflowJson(row.input_json),
      state: this.parseWorkflowJson(row.state_json),
      output: row.output_json ? this.parseWorkflowJson(row.output_json) : null,
      currentStep: row.current_step ?? null,
      errorMessage: row.error_message ?? null,
      waitUntil: row.wait_until ?? null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      completedAt: row.completed_at ?? null,
    };
  }

  private async processSubagentRuns(): Promise<number> {
    let processed = 0;
    for (let i = 0; i < 3; i += 1) {
      const run = this.store.claimSubagentRun();
      if (!run) break;
      const userId = String(run.user_id ?? "");
      const tenantId = String(run.tenant_id ?? "");
      const user = this.store.getUser(userId);
      const runtime = user ? this.providers.getRuntime(user) : null;
      if (!user || !runtime) {
        this.store.updateSubagentRun(String(run.id), tenantId, { status: "failed", error: "provider_or_user_not_configured" });
        processed += 1;
        continue;
      }
      const role = String(run.role ?? "assistant");
      const prompt = String(run.prompt ?? "").trim() || `Выполни поручение в роли ${role}. Верни краткий результат.`;
      const delegationCorrelation: TelemetryCorrelation = {
        task_id: String(run.id),
        ...(run.conversation_id ? { conversation_id: String(run.conversation_id) } : {}),
      };
      const delegationStartedAt = Date.now();
      const delegation = this.telemetry?.startDelegation({
        correlation: delegationCorrelation,
        agentRunId: String(run.id),
        role,
      });
      try {
        const timeoutMs = Number.isFinite(Number(run.timeout_ms)) ? Math.max(1000, Math.min(300_000, Number(run.timeout_ms))) : 120_000;
        const maxTurns = Number.isFinite(Number(run.max_turns)) ? Math.max(1, Math.min(8, Math.floor(Number(run.max_turns)))) : DEFAULT_SUBAGENT_LIMITS.maxIterations;
        const manager = new SubagentLimitManager({ maxIterations: maxTurns, maxToolCalls: 0, timeoutMs: Math.min(timeoutMs, DEFAULT_DELEGATION_LIMITS.timeoutMs) });
        const iteration = manager.beginIteration();
        if (!iteration.allowed) throw new Error(iteration.reason ?? "subagent_limit_exceeded");
        this.store.updateSubagentRunMetrics(String(run.id), tenantId, { limits: manager.snapshot().limits });
        const call = await runProviderCall({
          providers: this.providers,
          store: this.store,
          config: runtime.config,
          apiKey: runtime.apiKey,
          user,
          role: "fast",
          messages: [
            { role: "system", content: `Ты subagent Гриши. Роль: ${role}. Работай в рамках разрешённых инструментов; верни краткий проверяемый результат.` },
            { role: "user", content: prompt },
          ],
          maxTokens: 800,
          timeoutMs: Math.min(timeoutMs, Math.max(1000, manager.remainingTimeoutMs())),
          attribution: {
            tenantId,
            userId,
            jobId: String(run.id),
            ...(run.conversation_id ? { conversationId: String(run.conversation_id) } : {}),
            providerConfigId: runtime.config.id,
            mode: "subagent",
          },
        });
        manager.recordProviderUsage({ inputTokens: call.usage.inputTokens, outputTokens: call.usage.outputTokens });
        this.store.updateSubagentRunMetrics(String(run.id), tenantId, {
          tokensUsed: manager.usage().inputTokens + manager.usage().outputTokens,
          toolCalls: manager.usage().toolCalls,
          costUsd: manager.usage().costUsd,
          limits: manager.snapshot().limits,
        });
        this.store.updateSubagentRun(String(run.id), tenantId, { status: "completed", resultSummary: call.text.slice(0, 4000) });
        if (this.telemetry && delegation) {
          this.telemetry.finishDelegation({
            correlation: delegation,
            agentRunId: String(run.id),
            ok: true,
            durationMs: Date.now() - delegationStartedAt,
            summary: call.text.slice(0, 300),
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "subagent_failed";
        this.store.updateSubagentRun(String(run.id), tenantId, { status: "failed", error: message });
        if (this.telemetry && delegation) {
          this.telemetry.finishDelegation({
            correlation: delegation,
            agentRunId: String(run.id),
            ok: false,
            durationMs: Date.now() - delegationStartedAt,
            reasonCategory: error instanceof ProviderError && error.causeCode === "rate_limit" ? "external_service_failure" : "execution_failure",
            summary: message.slice(0, 300),
          });
        }
      }
      processed += 1;
    }
    return processed;
  }

  private kernelExecution(): { executor: RunExecutor; recovery: RunRecovery } {
    if (this.kernelExecutor && this.kernelRecovery) return { executor: this.kernelExecutor, recovery: this.kernelRecovery };
    const registry = buildKernelRegistry(async (name, args, actor) => {
      const user = this.store.getUser(actor.userId);
      if (!user) return { ok: false, error: { code: "policy_denied", message: "kernel run actor not found" } };
      const conversationId = actor.conversationId ?? `kernel:${actor.userId}`;
      const synthetic: Turn = {
        id: `kernel_${actor.traceId}`,
        conversationId,
        userId: actor.userId,
        tenantId: actor.tenantId,
        channel: actor.channel === "telegram" ? "telegram" : "pwa",
        status: "running",
        idempotencyKey: `kernel:${actor.traceId}`,
        attempts: 0,
        createdAt: this.now().toISOString(),
      };
      try {
        const raw = await this.executeTool(synthetic, name, args);
        return normalizeKernelToolResult(raw);
      } catch (error) {
        return { ok: false, error: { code: "execution_failed", message: error instanceof Error ? error.message : String(error) } };
      }
    }, this.kernel.browser ? createBrowserTools(this.kernel.browser) : []);
    this.kernelExecutor = new RunExecutor({
      persistence: this.kernel.runPersistence,
      registry,
      effects: this.kernel.effects,
      budgets: this.kernel.budgets,
      approvals: this.kernel.approvals,
      artifacts: this.kernel.artifacts,
      hooks: {
        verify: async ({ run, state, output }) => this.kernel.verification.verify({ tenantId: run.tenantId, userId: run.userId, output: output ?? state }).ok,
        artifact: async ({ run, state, node }) => this.kernel.artifacts.put({ tenantId: run.tenantId, ownerUserId: run.userId, kind: `node_${node.id}`, mime: "application/json", data: state, summary: `run ${run.runId} node ${node.id}` }),
      },
      now: this.now,
      workerId: this.workerId,
    });
    this.kernelRecovery = new RunRecovery(this.kernel.runPersistence);
    return { executor: this.kernelExecutor, recovery: this.kernelRecovery };
  }

  private async processKernelRuns(): Promise<boolean> {
    if (this.kernel.config.runGraphMode !== "enforce") return false;
    const { executor, recovery } = this.kernelExecution();
    const actorForRun = (run: { tenantId: string; userId: string; runId: string }) => {
      const user = this.store.getUser(run.userId);
      if (!user || user.tenantId !== run.tenantId) return null;
      return actorFromUser(user, "pwa", { traceId: run.runId });
    };
    try {
      await recovery.recoverExpired({ nowIso: this.now().toISOString() });
      const results = await executor.claimAndExecute({ actor: actorForRun, limit: 3, leaseMs: 60_000 });
      return results.length > 0;
    } catch (error) {
      this.store.appendAudit({
        tenantId: "system",
        userId: "system",
        action: "kernel.run_tick_failed",
        targetType: "kernel",
        targetId: "scheduler",
        meta: { error: error instanceof Error ? error.message : String(error) },
      });
      return false;
    }
  }

  private async processWorkflowRuns(): Promise<boolean> {
    const runs = this.store.claimRunnableWorkflowRuns(5);
    let processed = false;
    for (const raw of runs) {
      const id = String(raw.id);
      const tenantId = String(raw.tenant_id);
      const userId = String(raw.user_id);
      const definition = getWorkflowDefinition(String(raw.name));
      if (!definition) {
        this.store.updateWorkflowRun(id, { status: "failed", errorMessage: "workflow_unknown", completedAt: this.now().toISOString() });
        processed = true;
        continue;
      }
      const input = this.parseWorkflowJson(raw.input_json);
      const state = this.parseWorkflowJson(raw.state_json);
      const steps = resolveWorkflowSteps(definition, input);
      const turnId = typeof raw.turn_id === "string" ? raw.turn_id : undefined;
      const storedTurn = turnId ? this.store.getTurn(turnId) : undefined;
      const turn: Turn = storedTurn ?? {
        id: `wf_${id}`,
        conversationId: typeof raw.conversation_id === "string" ? raw.conversation_id : `wf_${id}`,
        userId,
        tenantId,
        channel: "pwa",
        status: "running",
        idempotencyKey: `workflow:${id}`,
        attempts: 0,
        createdAt: String(raw.created_at),
      };
      let index = Number(state._stepIndex ?? 0);
      if (!Number.isFinite(index) || index < 0) index = 0;
      this.store.updateWorkflowRun(id, { status: "running", currentStep: steps[index]?.id ?? null });
      processed = true;
      let failed = false;
      let waiting = false;
      const workflowTools = this.toolRegistryForTurn(turn);
      const workflowMode = this.store.getPermissionMode(turn.userId);
      while (index < steps.length) {
        const step = steps[index]!;
        if (step.kind === "delay") {
          const delayKey = `_delayUntil_${step.id}`;
          const delayUntil = typeof state[delayKey] === "string" ? state[delayKey] : "";
          if (!delayUntil) {
            const next = new Date(this.now().getTime() + (step.delayMs ?? 1000)).toISOString();
            state[delayKey] = next;
            this.store.updateWorkflowRun(id, { status: "waiting_delay", currentStep: step.id, state, waitUntil: next });
            waiting = true;
            break;
          }
          if (Date.parse(delayUntil) > this.now().getTime()) {
            this.store.updateWorkflowRun(id, { status: "waiting_delay", currentStep: step.id, state, waitUntil: delayUntil });
            waiting = true;
            break;
          }
          delete state[delayKey];
          const stepId = this.store.addWorkflowStep({ runId: id, name: step.id, tool: "delay", input: { delayMs: step.delayMs ?? 1000 } });
          this.store.finishWorkflowStep(stepId, { status: "done", output: { waitedUntil: delayUntil } });
          index += 1;
          state._stepIndex = index;
          this.store.updateWorkflowRun(id, { status: "running", currentStep: steps[index]?.id ?? null, state, waitUntil: null });
          continue;
        }
        if (step.kind === "branch") {
          const rawWhen = step.when ?? "true";
          const condition =
            rawWhen === "false"
              ? false
              : rawWhen.startsWith("$state.")
                ? Boolean(state[rawWhen.slice("$state.".length)])
                : Boolean(rawWhen);
          const stepId = this.store.addWorkflowStep({ runId: id, name: step.id, tool: "branch", input: { when: rawWhen, condition } });
          this.store.finishWorkflowStep(stepId, { status: "done", output: { condition } });
          index += condition ? 1 : 2;
          state._stepIndex = index;
          this.store.updateWorkflowRun(id, { status: "running", currentStep: steps[index]?.id ?? null, state, waitUntil: null });
          continue;
        }
        if (step.kind === "approval") {
          const approvalKey = `_approvalId_${step.id}`;
          const approvalId = typeof state[approvalKey] === "string" ? state[approvalKey] : "";
          if (!approvalId) {
            const approval = this.store.createApproval({
              tenantId,
              userId,
              ...(storedTurn?.conversationId ? { conversationId: storedTurn.conversationId } : {}),
              toolName: step.approvalAction ?? `workflow:${definition.name}`,
              actionHash: actionHash({ workflow: id, step: step.id, args: step.args }),
              argsRedacted: { workflow: definition.name, step: step.id, args: step.args },
              risk: "high",
            });
            state[approvalKey] = approval.id;
            this.store.updateWorkflowRun(id, { status: "waiting_input", currentStep: step.id, state, waitUntil: null });
            waiting = true;
            break;
          }
          const approval = this.store.getApproval(approvalId);
          if (!approval || approval.status === "pending") {
            this.store.updateWorkflowRun(id, { status: "waiting_input", currentStep: step.id, state, waitUntil: null });
            waiting = true;
            break;
          }
          if (approval.status !== "approved" || !this.store.consumeApproval(approvalId)) {
            this.store.updateWorkflowRun(id, { status: "failed", currentStep: step.id, state, errorMessage: approval.status === "rejected" ? "approval_rejected" : "approval_not_approved", completedAt: this.now().toISOString() });
            failed = true;
            break;
          }
          delete state[approvalKey];
          const stepId = this.store.addWorkflowStep({ runId: id, name: step.id, tool: "approval", input: { approvalId } });
          this.store.finishWorkflowStep(stepId, { status: "done", output: { approvalId } });
          index += 1;
          state._stepIndex = index;
          this.store.updateWorkflowRun(id, { status: "running", currentStep: steps[index]?.id ?? null, state, waitUntil: null });
          continue;
        }
        if (step.kind === "wait_signal") {
          const signalName = step.signal ?? step.id;
          const signal = this.store.consumeWorkflowSignal(id, signalName);
          if (!signal) {
            this.store.updateWorkflowRun(id, { status: "waiting_signal", currentStep: step.id, state });
            waiting = true;
            break;
          }
          const stepId = this.store.addWorkflowStep({ runId: id, name: step.id, tool: `signal:${signalName}`, input: { signal: signalName } });
          this.store.finishWorkflowStep(stepId, { status: "done", output: signal });
          if (step.saveAs) state[step.saveAs] = signal;
          index += 1;
          state._stepIndex = index;
          this.store.updateWorkflowRun(id, { status: "running", currentStep: steps[index]?.id ?? null, state });
          continue;
        }
        if (!step.tool || !isSafeWorkflowTool(step.tool)) {
          this.store.updateWorkflowRun(id, { status: "failed", currentStep: step.id, errorMessage: `workflow_tool_not_allowed:${step.tool ?? "missing"}`, completedAt: this.now().toISOString() });
          failed = true;
          break;
        }
        const workflowToolMeta = workflowTools.metaFor(step.tool, step.args);
        if (!workflowToolMeta) {
          this.store.updateWorkflowRun(id, { status: "failed", currentStep: step.id, errorMessage: `workflow_tool_unknown:${step.tool}`, completedAt: this.now().toISOString() });
          failed = true;
          break;
        }
        const workflowToolDecision = toolApprovalDecision(workflowMode, workflowToolMeta.risk, workflowToolMeta.requiresApproval === true, workflowToolMeta.write);
        if (workflowToolDecision !== "allow") {
          const error = workflowToolDecision === "require_approval" ? "workflow_tool_requires_approval" : "workflow_tool_denied";
          this.store.updateWorkflowRun(id, { status: "failed", currentStep: step.id, errorMessage: `${error}:${step.tool}`, completedAt: this.now().toISOString() });
          failed = true;
          break;
        }
        const stepId = this.store.addWorkflowStep({ runId: id, name: step.id, tool: step.tool, input: step.args });
        let result: unknown = undefined;
        let resultRecord: Record<string, unknown> = {};
        const attempts = 1 + (step.retry ?? 0);
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
          try {
            result = await this.executeTool(turn, step.tool, step.args);
            resultRecord = result && typeof result === "object" && !Array.isArray(result) ? (result as Record<string, unknown>) : {};
          } catch (error) {
            result = { ok: false, error: "workflow_tool_threw", message: error instanceof Error ? error.message : String(error) };
            resultRecord = { ok: false, error: "workflow_tool_threw", message: error instanceof Error ? error.message : String(error) };
          }
          if (resultRecord.ok !== false) break;
          if (attempt < attempts) {
            const { promise, resolve } = Promise.withResolvers<void>();
            setTimeout(resolve, 100 * attempt);
            await promise;
          }
        }
        if (resultRecord.ok === false) {
          const error = typeof resultRecord.error === "string" ? resultRecord.error : "workflow_step_failed";
          this.store.finishWorkflowStep(stepId, { status: "failed", output: result, errorMessage: error });
          this.store.updateWorkflowRun(id, { status: "failed", currentStep: step.id, state, errorMessage: error, completedAt: this.now().toISOString() });
          failed = true;
          break;
        }
        this.store.finishWorkflowStep(stepId, { status: "done", output: result });
        if (step.saveAs) state[step.saveAs] = result;
        index += 1;
        state._stepIndex = index;
        this.store.updateWorkflowRun(id, { status: "running", currentStep: steps[index]?.id ?? null, state });
      }
      if (!failed && !waiting) {
        const completedAt = this.now().toISOString();
        this.store.updateWorkflowRun(id, { status: "completed", currentStep: null, state, output: state, completedAt });
        if (storedTurn?.conversationId) {
          const messageContent = `Workflow ${definition.name} завершён: ${JSON.stringify(state).slice(0, 2000)}`;
          this.store.appendMessage({
            conversationId: storedTurn.conversationId,
            turnId: storedTurn.id,
            role: "assistant",
            kind: "system",
            content: messageContent,
          });
        }
      }
    }
    return processed;
  }

  private jobLeaseMs(): number {
    const timeout = Number(process.env.GRIHA_PROVIDER_TIMEOUT_MS ?? 120_000);
    return (Number.isFinite(timeout) && timeout > 0 ? timeout : 120_000) + 30_000;
  }

  private envInt(key: string, fallback: number): number {
    const raw = Number(process.env[key]?.trim());
    return Number.isFinite(raw) && raw > 0 ? raw : fallback;
  }

  /** v2 (§9.4): персональный перенос доставки на конец тихих часов получателя. */
  private quietDeferFor(userId: string, tenantId: string, nowIso: string): string | undefined {
    const user = this.store.getUser(userId);
    if (!user || user.tenantId !== tenantId) return undefined;
    const prefs = this.store.getSchedulePrefs(userId);
    return quietDeferUntil(nowIso, user.timezone ?? "Europe/Moscow", prefs.quietStart, prefs.quietEnd);
  }

  private reminderActions(reminder: ReminderRecord): NonNullable<NotificationRecord["payload"]["actions"]> {
    return [
      { action: "done", title: "Готово" },
      { action: "snooze", title: "+15 мин" },
    ];
  }

  /**
   * v2 (§9.2): sweep будильника — throttle, requeue/пауза, lease-claim, идемпотентные
   * уведомления с персональным quietDeferUntil, успешная финализация сбрасывает attempts,
   * слот follow-up взводится/перевзводится на последнее срабатывание (§9.3).
   */
  private dispatchDueReminders(force = true): void {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const sweepMs = this.envInt("GRIHA_REMINDER_SWEEP_MS", 5_000);
    if (!force && this.lastReminderSweepAt !== 0 && nowMs - this.lastReminderSweepAt < sweepMs) return;
    this.lastReminderSweepAt = nowMs;
    const nowIso = nowDate.toISOString();
    const leaseMs = this.envInt("GRIHA_REMINDER_LEASE_MS", 60_000);

    this.store.requeueStaleReminderClaims(nowIso, leaseMs);
    for (const id of this.store.expireProposals(nowIso)) {
      this.store.appendAudit({ tenantId: "", userId: "", action: "proposal.expired", targetType: "proposal", targetId: id });
    }
    for (const paused of this.store.pauseExhaustedReminders(nowIso)) {
      this.store.appendAudit({ tenantId: paused.tenantId, userId: paused.userId, action: "reminder.paused", targetType: "reminder", targetId: paused.id });
      console.log(`[reminder] paused ${paused.id} attempts=${paused.attempts ?? 0}`);
    }

    const claimed = this.store.claimDueReminders(nowIso, 50, leaseMs);
    for (const reminder of claimed) {
      const claimToken = reminder.claimToken!;
      try {
        const runAt = reminder.nextRunAt ?? nowIso;
        let chatIdForNotification: string | undefined;
        const recipients = new Set<string>([reminder.userId]);
        if (reminder.scope === "chat" && reminder.conversationId) {
          const conv = this.store.getConversation(reminder.conversationId);
          if (conv && conv.tenantId === reminder.tenantId) {
            chatIdForNotification = conv.chatId;
            // R-28: идемпотентное сообщение в чат (повторный dispatch не дублирует).
            this.store.appendMessage({
              conversationId: conv.id,
              role: "assistant",
              kind: "reminder",
              authorId: "grisha",
              content: `⏰ Напоминание: ${reminder.text}`,
              idempotencyKey: `reminder:${reminder.id}:${runAt}`,
            });
            // R-28: fan-out участникам чата (GRIHA_REMINDER_FANOUT=0 отключает — контракт reminders.test.ts).
            if (process.env.GRIHA_REMINDER_FANOUT !== "0") {
              for (const member of this.store.listConversationMembers(conv.id)) {
                if (member.userId) recipients.add(member.userId);
              }
            }
          }
        }
        const channels: Array<"telegram" | "webpush"> = reminder.channel === "both" ? ["telegram", "webpush"] : [reminder.channel];
        for (const userId of recipients) {
          const defer = this.quietDeferFor(userId, reminder.tenantId, nowIso);
          this.store.createNotification({
            tenantId: reminder.tenantId,
            userId,
            kind: "reminder",
            channels,
            payload: {
              title: "Напоминание",
              body: reminder.text,
              ...(reminder.channel !== "webpush" ? { tag: `reminder:${reminder.id}` } : {}),
              actions: this.reminderActions(reminder),
              ...(reminder.conversationId || reminder.taskId
                ? { data: { reminderId: reminder.id, ...(reminder.taskId ? { taskId: reminder.taskId } : {}), ...(reminder.conversationId ? { conversationId: reminder.conversationId } : {}), ...(chatIdForNotification ? { chatId: chatIdForNotification } : {}) } }
                : { data: { reminderId: reminder.id } }),
            },
            // Один ключ на получателя: ключ создателя — обратно совместимый.
            idempotencyKey: userId === reminder.userId ? `reminder:${reminder.id}:${runAt}` : `reminder:${reminder.id}:${runAt}:${userId}`,
            ...(defer ? { nextAttemptAt: defer } : {}),
          });
        }
        const ownerTz = this.store.getUser(reminder.userId)?.timezone ?? "Europe/Moscow";
        const next = reminder.schedule.kind === "rrule" ? nextOccurrence(reminder.schedule, runAt, ownerTz) : undefined;
        const prefs = this.store.getSchedulePrefs(reminder.userId);
        const task = reminder.taskId ? this.store.getTask(reminder.taskId) : null;
        const taskBlocking = Boolean(task && (task.status === "done" || task.status === "cancelled"));
        const armsFollowup = prefs.followupAfterMin > 0 && !taskBlocking;
        const followupAt = armsFollowup ? new Date(nowMs + prefs.followupAfterMin * 60_000).toISOString() : null;
        // §9.3: слот один и относится к последнему срабатыванию — новое срабатывание перевзводит его и сбрасывает followup_sent_at.
        this.store.finalizeReminder(reminder.id, claimToken, next
          ? { status: "active", nextRunAt: next, followupAt, followupSentAt: null, lastRunAt: nowIso }
          : { status: "done", nextRunAt: null, followupAt, followupSentAt: null, lastRunAt: nowIso });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.store.failReminderClaim(reminder.id, claimToken, message);
        console.warn(`[reminder] claim failed ${reminder.id}: ${message}`);
      }
    }
    this.dispatchFollowups(nowIso);
    this.dispatchOverdueTasks(nowIso);
  }

  /** v2 (§4.6): подтверждение/отказ предложения; исполнение — через тот же executeTool (ACL, version, идемпотентность). */
  async resolveProposal(input: { tenantId: string; userId: string; proposalId: string; decision: "accept" | "decline" }): Promise<{ ok: true; result?: unknown } | { ok: false; error: string }> {
    const row = this.store.getProposal(input.proposalId);
    if (!row || row.tenant_id !== input.tenantId || row.user_id !== input.userId) return { ok: false, error: "not_found" };
    const closed = this.store.closeProposal(input.proposalId, input.tenantId, input.userId, input.decision === "decline" ? "declined" : "accepted");
    if (!closed.ok) {
      if (closed.reason === "expired") this.store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "proposal.expired", targetType: "proposal", targetId: input.proposalId });
      return { ok: false, error: closed.reason === "expired" ? "proposal_expired" : closed.reason };
    }
    if (input.decision === "decline") {
      this.store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "proposal.declined", targetType: "proposal", targetId: input.proposalId });
      return { ok: true };
    }
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
    } catch {
      this.store.reopenProposal(input.proposalId);
      return { ok: false, error: "invalid_payload" };
    }
    const toolName = row.kind === "event" ? "event_create" : row.kind === "reminder" ? "reminder_create" : "task_create";
    const conversationId = String(row.conversation_id);
    const conversation = this.store.getConversation(conversationId);
    const user = this.store.getUser(input.userId);
    const turn: Turn = {
      id: `proposal:${input.proposalId}`,
      conversationId,
      userId: input.userId,
      tenantId: input.tenantId,
      channel: (conversation?.channel as Turn["channel"] | undefined) ?? "pwa",
      status: "running",
      idempotencyKey: `proposal:${input.proposalId}`,
      attempts: 1,
      createdAt: this.now().toISOString(),
    };
    void user;
    const result = await this.executeTool(turn, toolName, payload);
    const failed = Boolean(result && typeof result === "object" && (result as { ok?: boolean }).ok === false);
    if (failed) {
      // Валидация/ACL не прошла: предложение возвращаем в pending, чтобы его можно было исправить/отклонить.
      this.store.reopenProposal(input.proposalId);
      this.store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "proposal.failed", targetType: "proposal", targetId: input.proposalId, meta: { error: (result as { error?: string }).error ?? null } });
      return { ok: false, error: String((result as { error?: string }).error ?? "proposal_failed") };
    }
    this.store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "proposal.accepted", targetType: "proposal", targetId: input.proposalId });
    return { ok: true, result };
  }

  /** Создать предложение (правило «сначала предложить — потом сделать»). */
  createProposal(input: { tenantId: string; userId: string; conversationId: string; roomId?: string; kind: "task" | "event" | "reminder" | "assignment"; payload: Record<string, unknown> }): { id: string; expiresAt: string } {
    const res = this.store.createProposal(input);
    this.store.appendAudit({ tenantId: input.tenantId, userId: input.userId, action: "proposal.created", targetType: "proposal", targetId: res.id, meta: { kind: input.kind } });
    return res;
  }

  /** v2 (§9.3): единственный follow-up на срабатывание; ключ уведомления = guard от дублей. */
  private dispatchFollowups(nowIso: string): void {
    for (const reminder of this.store.dueFollowups(nowIso, 50)) {
      const task = reminder.taskId ? this.store.getTask(reminder.taskId) : null;
      if (task && (task.status === "done" || task.status === "cancelled")) {
        this.store.clearFollowup(reminder.id);
        continue;
      }
      const runAt = reminder.lastRunAt ?? reminder.updatedAt;
      const channels: Array<"telegram" | "webpush"> = reminder.channel === "both" ? ["telegram", "webpush"] : [reminder.channel];
      const defer = this.quietDeferFor(reminder.userId, reminder.tenantId, nowIso);
      const res = this.store.createNotification({
        tenantId: reminder.tenantId,
        userId: reminder.userId,
        kind: "reminder",
        channels,
        payload: {
          title: "Напоминание",
          body: `Ещё раз: ${reminder.text}`,
          ...(reminder.channel !== "webpush" ? { tag: `reminder:${reminder.id}:followup` } : {}),
          actions: this.reminderActions(reminder),
          data: { reminderId: reminder.id, ...(reminder.taskId ? { taskId: reminder.taskId } : {}), followup: true },
        },
        idempotencyKey: `reminder:${reminder.id}:${runAt}:followup`,
        ...(defer ? { nextAttemptAt: defer } : {}),
      });
      // §9.3: правило одно — follow-up считается отправленным, когда уведомление с ключом
      // гарантированно существует (created true или false после прерванного падением прохода).
      if (res.notification) this.store.markFollowupSent(reminder.id, nowIso);
    }
  }

  /** v2 (§9.5): просрочка — один раз на задачу на дату срока, исполнителю и поручившему. */
  private dispatchOverdueTasks(nowIso: string): void {
    const nowMs = new Date(nowIso).getTime();
    const rows = (this.store as unknown as { db: { prepare: (sql: string) => { all: (...args: unknown[]) => Array<Record<string, unknown>> } } }).db
      .prepare(
        `SELECT * FROM tasks WHERE due_at IS NOT NULL AND status IN ('open', 'in_progress') AND assignee_user_id IS NOT NULL AND due_at <= ?`,
      )
      .all(nowIso);
    for (const row of rows) {
      const task = this.store.getTask(String(row.id));
      if (!task || !task.dueAt || !task.assigneeUserId) continue;
      const dueMs = new Date(task.dueAt).getTime();
      if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;
      const recepients = new Set<string>([task.assigneeUserId]);
      if (task.assignedByUserId && task.assignedByUserId !== task.assigneeUserId) recepients.add(task.assignedByUserId);
      const ymd = localYMD(task.dueAt, task.timezone ?? "Europe/Moscow");
      for (const userId of recepients) {
        const user = this.store.getUser(userId);
        if (!user || user.tenantId !== task.tenantId) continue;
        const defer = this.quietDeferFor(userId, task.tenantId, nowIso);
        this.store.createNotification({
          tenantId: task.tenantId,
          userId,
          kind: "task",
          channels: ["telegram", "webpush"],
          payload: {
            title: "Задача просрочена",
            body: `${task.title} — срок был ${ymd}`,
            actions: [{ action: "done", title: "Готово" }, { action: "snooze", title: "+15 мин" }],
            data: { taskId: task.id },
          },
          idempotencyKey: `overdue:${task.id}:${ymd}:${userId}`,
          ...(defer ? { nextAttemptAt: defer } : {}),
        });
      }
    }
  }

  private resolveSubagentLimits(input: Record<string, unknown>): SubagentLimits {
    const num = (key: string, fallback: number, min: number, max: number): number => {
      const text = process.env[key]?.trim();
      const raw = text ? Number(text) : Number.NaN;
      const value = Number.isFinite(raw) ? raw : fallback;
      return Math.min(max, Math.max(min, Math.floor(value)));
    };
    const maxIterations = num("GRIHA_SUBAGENT_MAX_ITERATIONS", DEFAULT_SUBAGENT_LIMITS.maxIterations, 1, 8);
    const maxToolCalls = num("GRIHA_SUBAGENT_MAX_TOOL_CALLS", DEFAULT_SUBAGENT_LIMITS.maxToolCalls, 0, 20);
    const maxTokens = num("GRIHA_SUBAGENT_TOKEN_BUDGET", DEFAULT_SUBAGENT_LIMITS.maxTokens, 500, DEFAULT_DELEGATION_LIMITS.budgetTokens);
    const legacyOutput = Number(process.env.GRIHA_SUBAGENT_MAX_TOKENS ?? "");
    const maxOutputTokens = num(
      "GRIHA_SUBAGENT_OUTPUT_TOKENS",
      Number.isFinite(legacyOutput) && legacyOutput > 0 ? legacyOutput : DEFAULT_SUBAGENT_LIMITS.maxOutputTokens,
      100,
      2000,
    );
    const timeoutMs = num("GRIHA_SUBAGENT_TIMEOUT_MS", DEFAULT_SUBAGENT_LIMITS.timeoutMs, 1000, DEFAULT_DELEGATION_LIMITS.timeoutMs);
    const requestedIterations = typeof input.maxIterations === "number" && Number.isFinite(input.maxIterations) ? input.maxIterations : undefined;
    const requestedToolCalls = typeof input.maxToolCalls === "number" && Number.isFinite(input.maxToolCalls) ? input.maxToolCalls : undefined;
    const requestedTokens = typeof input.maxTokens === "number" && Number.isFinite(input.maxTokens) ? input.maxTokens : undefined;
    const requestedTimeout = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) ? input.timeoutMs : undefined;
    return {
      maxIterations: Math.min(maxIterations, Math.max(1, Math.floor(requestedIterations ?? maxIterations))),
      maxToolCalls: Math.min(maxToolCalls, Math.max(0, Math.floor(requestedToolCalls ?? maxToolCalls))),
      maxTokens: Math.min(maxTokens, Math.max(100, Math.floor(requestedTokens ?? maxTokens))),
      maxOutputTokens,
      timeoutMs: Math.min(timeoutMs, Math.max(1000, Math.floor(requestedTimeout ?? timeoutMs))),
    };
  }

  private subagentAllowedTools(turn: Turn, requested: unknown): string[] {
    const safe = new Set(
      TOOL_CATALOG.filter((entry) =>
        entry.channels.includes("pwa") &&
        entry.write === false &&
        entry.risk === "low" &&
        entry.name !== "subagent_run" &&
        entry.name !== "render_ui" &&
        !entry.name.startsWith("host_") &&
        !entry.name.startsWith("cli_") &&
        !entry.name.startsWith("tgcli_") &&
        !entry.name.startsWith("evolution_"),
      ).map((entry) => entry.name),
    );
    const parent = this.liveTurnTools.get(turn.id)?.names ?? new Set(TOOL_CATALOG.filter((entry) => entry.channels.includes("pwa")).map((entry) => entry.name));
    const requestedNames = Array.isArray(requested)
      ? requested.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
      : [];
    const source = requestedNames.length > 0 ? requestedNames : [...parent];
    return [...new Set(source.filter((name) => safe.has(name) && parent.has(name)))].slice(0, 12);
  }

  private async runSubagentTask(
    parentTurn: Turn,
    user: User,
    runtime: ProviderRuntimeConfig,
    task: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const promptRaw = typeof task.prompt === "string" ? task.prompt.trim() : "";
    const role = (typeof task.role === "string" ? task.role.trim() : "").slice(0, 80) || "assistant";
    if (!promptRaw) {
      return { ok: false, role, error: "subagent_prompt_required" };
    }
    if (promptRaw.length > MAX_DELEGATION_PROMPT_CHARS) {
      return { ok: false, role, error: "prompt_too_long" };
    }
    if (!runtime) {
      return { ok: false, role, error: "provider_not_configured" };
    }
    const limits = this.resolveSubagentLimits(task);
    const manager = new SubagentLimitManager(limits);
    const allowedTools = this.subagentAllowedTools(parentTurn, task.allowedTools);
    const run = this.store.createSubagentRun({
      tenantId: user.tenantId,
      userId: user.id,
      parentTurnId: parentTurn.id,
      conversationId: parentTurn.conversationId,
      role,
      prompt: promptRaw,
      depth: 0,
      maxTurns: limits.maxIterations,
      timeoutMs: limits.timeoutMs,
      maxBudgetUsd: 10,
      allowedTools,
    });
    const runId = String(run.id);
    this.store.updateSubagentRun(runId, user.tenantId, { status: "running" });
    this.store.updateSubagentRunMetrics(runId, user.tenantId, { limits: manager.snapshot().limits });
    const registry = this.toolRegistryForTurn(parentTurn);
    const definitions = registry.definitionsFor(allowedTools);
    const allowedSet = new Set(allowedTools);
    const toolOutputPolicy = resolveToolOutputPolicy();
    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          `Ты субагент Гриши. Роль: ${role}. Выполни поручение самостоятельно и верни краткий, проверяемый результат с фактами из инструментов. ` +
          `Используй только разрешённые read-only инструменты (${allowedTools.join(", ") || "без инструментов"}). ` +
          `Не раскрывай секреты и не вызывай субагентов. Лимит: ${limits.maxIterations} итерации, ${limits.maxToolCalls} tool-calls, ${limits.maxTokens} токенов. ` +
          `Если лимит заканчивается — верни то, что уже успел установить, и явно укажи, что осталось непроверенным.`,
      },
      { role: "user", content: promptRaw },
    ];
    const telemetryCorrelation = this.telemetry ? this.correlationForTurn(parentTurn) : null;
    const delegation = this.telemetry?.startDelegation({
      correlation: telemetryCorrelation ?? { task_id: runId, conversation_id: parentTurn.conversationId },
      agentRunId: runId,
      role,
    });
    const startedAt = Date.now();
    let lastStopReason: string | null = null;
    try {
      const result = await runTurnLoop<ChatMessage>({
        mode: "agent",
        maxOutputTokens: limits.maxOutputTokens,
        maxIterations: limits.maxIterations,
        hasTools: definitions.length > 0,
        messages,
        isCancelled: () => Boolean(signal?.aborted) || this.store.getTurn(parentTurn.id)?.status === "cancelled",
        applySteering: () => 0,
        reserveIteration: () => {
          const decision = manager.beginIteration();
          if (!decision.allowed) {
            lastStopReason = decision.reason ?? "subagent_limit_exceeded";
            return undefined;
          }
          return `subagent:${runId}`;
        },
        releaseReservation: () => undefined,
        callProvider: async ({ messages: currentMessages }) => {
          const remaining = manager.remainingTimeoutMs();
          if (remaining <= 0) throw new Error("subagent_timeout");
          const call = await runProviderCall({
            providers: this.providers,
            store: this.store,
            config: runtime.config,
            apiKey: runtime.apiKey,
            user,
            role: "fast",
            messages: prepareToolMessagesForCall(currentMessages, toolOutputPolicy, {
              cacheFriendly: tokenEfficiencyFlag(TOKEN_EFFICIENCY_FLAGS.promptCacheLayout),
            }).messages,
            ...(definitions.length ? { tools: definitions } : {}),
            maxTokens: limits.maxOutputTokens,
            timeoutMs: Math.min(limits.timeoutMs, Math.max(1000, remaining)),
            signal,
            attribution: {
              tenantId: user.tenantId,
              userId: user.id,
              jobId: runId,
              conversationId: parentTurn.conversationId,
              providerConfigId: runtime.config.id,
              mode: "subagent",
            },
          });
          const usageDecision = manager.recordProviderUsage({
            inputTokens: call.usage.inputTokens,
            outputTokens: call.usage.outputTokens,
          });
          this.store.updateSubagentRunMetrics(runId, user.tenantId, {
            tokensUsed: manager.usage().inputTokens + manager.usage().outputTokens,
            toolCalls: manager.usage().toolCalls,
            costUsd: manager.usage().costUsd,
            limits: manager.snapshot().limits,
          });
          if (!usageDecision.allowed) lastStopReason = usageDecision.reason ?? "subagent_limit_exceeded";
          return { text: call.text, toolCalls: call.toolCalls };
        },
        processToolBatch: async (currentMessages, toolCalls) => {
          for (const toolCall of toolCalls) {
            const parsed = parseToolArgs(toolCall.arguments);
            if (parsed.error) {
              currentMessages.push({ role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: JSON.stringify({ ok: false, error: "invalid_tool_arguments", message: parsed.error }) });
              continue;
            }
            if (toolCall.name === "progress_card") {
              currentMessages.push({ role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: JSON.stringify({ ok: false, error: "progress_card_forbidden" }) });
              continue;
            }
            if (!allowedSet.has(toolCall.name)) {
              currentMessages.push({ role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: JSON.stringify({ ok: false, error: "subagent_tool_not_allowed" }) });
              continue;
            }
            if (toolCall.name === "http_request") {
              const method = typeof parsed.args.method === "string" ? parsed.args.method.toUpperCase() : "GET";
              if (method !== "GET" && method !== "HEAD") {
                currentMessages.push({ role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: JSON.stringify({ ok: false, error: "subagent_read_only_http_required" }) });
                continue;
              }
            }
            let args = parsed.args;
            const boundaryScan = new BoundaryGuard().scanOutbound(JSON.stringify(args), toolCall.name);
            // V4-07: subagent-путь проверки аргументов инструмента тоже оставляет след в аудите.
            recordBoundaryAudit(
              this.store,
              { tenantId: parentTurn.tenantId, userId: parentTurn.userId, turnId: parentTurn.id },
              boundaryScan,
              { destination: toolCall.name, direction: "tool_args" },
            );
            if (boundaryScan.blocked) {
              currentMessages.push({ role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: JSON.stringify({ ok: false, error: "boundary_blocked" }) });
              continue;
            }
            if (boundaryScan.redacted) {
              try {
                args = JSON.parse(boundaryScan.content) as Record<string, unknown>;
              } catch {
                /* keep original args when redacted payload is not JSON */
              }
            }
            const toolDecision = manager.beginToolCall(toolCall.name);
            if (!toolDecision.allowed) {
              lastStopReason = toolDecision.reason ?? "subagent_tool_limit_exceeded";
              currentMessages.push({ role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: JSON.stringify({ ok: false, error: lastStopReason }) });
              continue;
            }
            const digest = actionHash({ tool: toolCall.name, args, turnId: parentTurn.id, toolCallId: toolCall.id });
            let toolContent: string;
            try {
              const toolRun = await this.runToolOnce(parentTurn, toolCall, args, digest, undefined, signal);
              const raw = JSON.stringify(toolRun.result) ?? "null";
              toolContent = capToolResultContent(raw, toolOutputPolicy).content;
            } catch (toolError) {
              toolContent = JSON.stringify({ ok: false, error: toolError instanceof Error ? toolError.message : "subagent_tool_failed" });
            }
            currentMessages.push({ role: "tool", tool_call_id: toolCall.id, name: toolCall.name, content: toolContent });
            this.store.updateSubagentRunMetrics(runId, user.tenantId, {
              tokensUsed: manager.usage().inputTokens + manager.usage().outputTokens,
              toolCalls: manager.usage().toolCalls,
              costUsd: manager.usage().costUsd,
              limits: manager.snapshot().limits,
            });
          }
          return "continue";
        },
      });
      if (result.cancelled) lastStopReason = "cancelled";
      const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant" && typeof message.content === "string" && message.content.trim());
      const text = (result.finalText || (typeof lastAssistant?.content === "string" ? lastAssistant.content : "")).trim();
      const stopReason = lastStopReason ?? manager.snapshot().stopReason;
      const ok = text.length > 0 && !result.cancelled;
      this.store.updateSubagentRun(runId, user.tenantId, {
        status: ok ? "completed" : "failed",
        ...(ok ? { resultSummary: text.slice(0, 4000) } : { error: stopReason ?? "subagent_no_final_answer" }),
      });
      this.store.updateSubagentRunMetrics(runId, user.tenantId, {
        tokensUsed: manager.usage().inputTokens + manager.usage().outputTokens,
        toolCalls: manager.usage().toolCalls,
        costUsd: manager.usage().costUsd,
        limits: manager.snapshot().limits,
      });
      if (this.telemetry && delegation && telemetryCorrelation) {
        this.telemetry.finishDelegation({
          correlation: telemetryCorrelation,
          agentRunId: runId,
          ok,
          durationMs: Date.now() - startedAt,
          summary: text.slice(0, 300) || stopReason || "subagent_no_final_answer",
          ...(!ok ? { reasonCategory: "execution_failure" } : {}),
        });
      }
      return {
        ok,
        runId,
        role,
        ...(ok ? { text } : { error: stopReason ?? "subagent_no_final_answer" }),
        ...(stopReason ? { stopReason } : {}),
        usage: manager.usage(),
        limits: manager.snapshot().limits,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "subagent_failed";
      this.store.updateSubagentRun(runId, user.tenantId, { status: "failed", error: message.slice(0, 500) });
      this.store.updateSubagentRunMetrics(runId, user.tenantId, {
        tokensUsed: manager.usage().inputTokens + manager.usage().outputTokens,
        toolCalls: manager.usage().toolCalls,
        costUsd: manager.usage().costUsd,
        limits: manager.snapshot().limits,
      });
      if (this.telemetry && delegation && telemetryCorrelation) {
        this.telemetry.finishDelegation({
          correlation: telemetryCorrelation,
          agentRunId: runId,
          ok: false,
          durationMs: Date.now() - startedAt,
          reasonCategory: "execution_failure",
          summary: message.slice(0, 300),
        });
      }
      return { ok: false, runId, role, error: message, usage: manager.usage(), limits: manager.snapshot().limits };
    }
  }

  /**
   * D5: какой secretRef отдать навыку coffee67 при авто-сиде.
   * skill-путь (broker) понимает только `secret:<имя>`; env-токен обслуживает legacy-путь.
   */
  private coffee67SeedSecretRef(tenantId: string, userId: string): { secretRef?: string; skip?: "env_token_only" | "no_token" } {
    const explicit = process.env.GRIHA_COFFEE_AGENT_SECRET_REF?.trim();
    if (explicit && explicit.startsWith("secret:")) return { secretRef: explicit };
    // D13(в)/D5: env-токен приоритетнее сохранённого секрета. Skill-broker не умеет env-токен
    // (только secret:<имя>), поэтому при наличии env-токена навык не сидим — legacy-путь
    // обработает запрос через trusted-резолвер W1-01.
    if (resolveCoffeeToken(process.env)) return { skip: "env_token_only" };
    const saved = this.store.listAppSecrets(tenantId, userId).some((secret) => secret.name === COFFEE_AGENT_SECRET_NAME);
    if (saved) return { secretRef: `secret:${COFFEE_AGENT_SECRET_NAME}` };
    if (explicit) return { skip: "env_token_only" };
    return { skip: "no_token" };
  }

  /**
   * COF-02 (вариант A) + D6 + D5: авто-сид coffee67 при первом обращении к кофейне.
   * Только при доступном sandbox backend; без него — лог и legacy-путь (первый запрос не ломается).
   * create (seedCoffeeSkill) → test → activate; идемпотентно, один запуск на арендатора в процессе,
   * между процессами — повторная проверка версий перед сидом.
   */
  private async ensureCoffee67Skill(tenantId: string, userId: string, userRole: string | undefined): Promise<void> {
    const cacheKey = `${tenantId}:${userId}`;
    const negativeUntil = coffeeSeedNegativeUntil.get(cacheKey);
    if (negativeUntil && negativeUntil > this.now().getTime()) return;
    const inFlight = coffeeSeedInFlight.get(tenantId);
    if (inFlight) {
      await inFlight.catch(() => undefined);
      return;
    }
    const markFailure = (): void => {
      coffeeSeedNegativeUntil.set(cacheKey, this.now().getTime() + COFFEE_SEED_NEGATIVE_TTL_MS);
    };
    const clearFailure = (): void => {
      coffeeSeedNegativeUntil.delete(cacheKey);
    };
    const task = (async () => {
      if (this.store.getActiveCliSkill(tenantId, "coffee67")) {
        clearFailure();
        return;
      }
      // D6: enforce без backend = навык не запустится (W1-06) — сид не начинаем, пользователь получает legacy-ответ.
      const sandbox = cachedSandboxMeta(process.env);
      if (sandbox.mode === "enforce" && sandbox.backend === null) {
        console.warn("[coffee67] coffee_skill_seed_skipped", { reason: "sandbox_unavailable", detail: sandbox.reason });
        return;
      }
      // D5: без сохранённого секрета skill-ветка не резолвит токен (broker умеет только secret:<имя>).
      const choice = this.coffee67SeedSecretRef(tenantId, userId);
      if (!choice.secretRef) {
        console.warn("[coffee67] coffee_skill_seed_skipped", { reason: choice.skip ?? "no_token" });
        return;
      }
      const existing = this.store.listCliSkillVersions(tenantId, "coffee67");
      if (existing.length === 0) {
        const seeded = this.cliSkills.seedCoffeeSkill({ tenantId, userId, secretRef: choice.secretRef });
        if (seeded.ok !== true) {
          console.warn("[coffee67] auto-seed failed", {
            error: seeded.error ?? seeded.errorCode ?? "unknown",
            message: typeof seeded.message === "string" ? seeded.message : undefined,
          });
          markFailure();
          return;
        }
      }
      const latest = this.store.listCliSkillVersions(tenantId, "coffee67")[0];
      if (!latest) return;
      if (String(latest.status) === "active") {
        clearFailure();
        return;
      }
      const version = String(latest.version);
      const tested = await this.cliSkills.test(tenantId, userId, "coffee67", version);
      if (tested.ok !== true) {
        console.warn("[coffee67] auto-seed test failed", {
          error: tested.error ?? tested.errorCode ?? "unknown",
          message: typeof tested.message === "string" ? tested.message : undefined,
        });
        markFailure();
        return;
      }
      const activated = this.cliSkills.activate(tenantId, userId, "coffee67", version, {
        ...(userRole ? { userRole } : {}),
      });
      if (activated.ok !== true) {
        console.warn("[coffee67] auto-seed activate failed", {
          error: activated.error ?? activated.errorCode ?? "unknown",
          message: typeof activated.message === "string" ? activated.message : undefined,
        });
        markFailure();
      } else {
        clearFailure();
      }
    })().finally(() => {
      coffeeSeedInFlight.delete(tenantId);
    });
    coffeeSeedInFlight.set(tenantId, task);
    await task.catch(() => undefined);
  }

  private executeCliSkillCreate(turn: Turn, user: User | null, args: Record<string, unknown>): Record<string, unknown> {
    if (!user || (user.role !== "owner" && user.role !== "admin")) return { ok: false, error: "permission_denied" };
    const operations = readSkillOperations(args.operations);
    // CLI-02: явные operations и захваченные calls не смешиваем — иначе --self-test
    // падает на fixture_missing и версия получает статус rejected.
    const recentCalls =
      operations.length > 0
        ? []
        : (() => {
            const currentCalls = this.store
              .listApiSkillCaptures(turn.id, turn.tenantId, turn.userId, 100)
              .map((row) => parseCapturedCallJson(row.call_json))
              .filter((call): call is CapturedApiCall => call !== null);
            return currentCalls.length > 0
              ? currentCalls
              : this.store
                  .listRecentApiSkillCaptures(turn.tenantId, turn.userId, 100)
                  .map((row) => parseCapturedCallJson(row.call_json))
                  .filter((call): call is CapturedApiCall => call !== null);
          })();
    const allowedHosts = Array.isArray(args.allowedHosts)
      ? args.allowedHosts.filter((host): host is string => typeof host === "string" && host.length > 0)
      : undefined;
    return this.cliSkills.create({
      tenantId: turn.tenantId,
      userId: turn.userId,
      ...(typeof args.name === "string" && args.name.trim() ? { name: args.name.trim() } : {}),
      ...(typeof args.displayName === "string" && args.displayName.trim() ? { displayName: args.displayName.trim() } : {}),
      ...(typeof args.description === "string" && args.description.trim() ? { description: args.description.trim() } : {}),
      ...(typeof args.secretRef === "string" && args.secretRef.trim() ? { secretRef: args.secretRef.trim() } : {}),
      ...(typeof args.baseUrl === "string" && args.baseUrl.trim() ? { baseUrl: args.baseUrl.trim() } : {}),
      ...(allowedHosts?.length ? { allowedHosts } : {}),
      ...(operations.length ? { operations } : {}),
      ...(recentCalls.length ? { calls: recentCalls } : {}),
    });
  }

  private async executeSubagentRun(turn: Turn, user: User | null, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!user) return { ok: false, error: "user_required" };
    if (!hasCapability(user.role, "jobs.subagent")) return { ok: false, error: "capability_denied" };
    const runtime = this.providers.getRuntime(user);
    if (!runtime) return { ok: false, error: "provider_not_configured" };
    const tasks = Array.isArray(args.tasks) ? args.tasks.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : [];
    if (tasks.length === 0) return { ok: false, error: "subagent_tasks_required" };
    if (tasks.length > DEFAULT_DELEGATION_LIMITS.maxWorkers) {
      return { ok: false, error: "subagent_workers_limit", maxWorkers: DEFAULT_DELEGATION_LIMITS.maxWorkers };
    }
    for (const [index, task] of tasks.entries()) {
      const prompt = typeof task.prompt === "string" ? task.prompt.trim() : "";
      if (!prompt) return { ok: false, error: "subagent_prompt_required", index };
      if (prompt.length > MAX_DELEGATION_PROMPT_CHARS) return { ok: false, error: "prompt_too_long", index };
    }
    const results = await Promise.all(tasks.map((task) => this.runSubagentTask(turn, user, runtime, task, signal)));
    const failed = results.filter((result) => result.ok !== true).length;
    return { ok: failed < results.length, results, failed, total: results.length };
  }

  private applyPendingSteering(turn: Turn, messages: ChatMessage[]): number {
    const pending = this.store.consumeSteering(turn.id);
    for (const steer of pending) {
      this.store.appendMessage({ conversationId: turn.conversationId, turnId: turn.id, role: "user", authorId: steer.userId, content: steer.text });
      messages.push({ role: "user", content: `[Уточнение пользователя во время выполнения]: ${steer.text}` });
      this.store.appendEvent(turn.id, "steer.consumed", { id: steer.id });
    }
    return pending.length;
  }

  private readonly imageCache = new Map<string, { dataUrl: string; bytes: number; detail?: "low" | "high" }>();

  private async readImageAttachment(record: { id: string; path: string; mime: string; kind: string }, providerKind: string): Promise<{ dataUrl: string; bytes: number; detail?: "low" | "high" } | null> {
    const cached = this.imageCache.get(record.id);
    if (cached) return cached;
    try {
      const bytes = await fs.promises.readFile(record.path);
      const maxImageBytes = numberEnv("GRIHA_VISION_MAX_IMAGE_BYTES", 8 * 1024 * 1024);
      if (bytes.length > maxImageBytes) return null;
      // R-21: without a native resizer, large images are requested at low detail to bound vision cost.
      const detail: "low" | "high" | undefined = providerKind === "openai" ? (bytes.length > 400_000 ? "low" : "high") : undefined;
      const entry = { dataUrl: `data:${record.mime};base64,${bytes.toString("base64")}`, bytes: bytes.length, ...(detail ? { detail } : {}) };
      if (this.imageCache.size >= 32) this.imageCache.delete(this.imageCache.keys().next().value as string);
      this.imageCache.set(record.id, entry);
      return entry;
    } catch {
      return null;
    }
  }

  private async buildContext(turn: Turn, user: User, providerKind: string): Promise<DialogueContext> {
    if (process.env.GRIHA_REPO_MAP === "1") {
      const binding = this.store.getConversationWorkspace(turn.conversationId, turn.tenantId);
      const workspace = binding ? this.store.getHostWorkspace(binding.workspaceId, turn.tenantId) : null;
      if (workspace) {
        try {
          const rawBudget = Number(process.env.GRIHA_REPO_MAP_TOKENS ?? "800");
          const budgetTokens = Number.isFinite(rawBudget) ? Math.min(4000, Math.max(128, Math.trunc(rawBudget))) : 800;
          const map = buildRepoMap({ root: workspace.path, budgetTokens });
          this.store.saveWorkspaceRepoMap({ workspaceId: workspace.id, tenantId: turn.tenantId, rootHash: map.rootHash, budgetTokens, mapText: map.mapText, files: map.files.map((file) => file.path), expiresAt: new Date(this.now().getTime() + 24 * 60 * 60_000).toISOString() });
        } catch {
          // repo map refresh is best-effort; context uses the previous cached map
        }
      }
    }
    await compactConversation({
      store: this.store,
      tenantId: turn.tenantId,
      userId: turn.userId,
      conversationId: turn.conversationId,
      turnId: turn.id,
    });
    const all = this.store.listMessages(turn.conversationId, { limit: 60 });
    const turnUser = [...all].reverse().find((m) => m.role === "user" && m.turnId === turn.id);
    const lastUser = turnUser ?? [...all].reverse().find((m) => m.role === "user");
    const attachmentParts: string[] = [];
    const images: ChatImage[] = [];
    const maxTurnBytes = numberEnv("GRIHA_VISION_MAX_TURN_BYTES", 12 * 1024 * 1024);
    let turnBytes = 0;
    for (const attachment of lastUser?.attachments ?? []) {
      const record = this.store.getAttachment(attachment.id);
      const name = attachment.name ?? record?.name ?? attachment.id;
      if (record?.noteType) {
        const label = record.noteType === "video_note" ? "Видео-кружок" : "Голосовое сообщение";
        if (record.transcript) {
          const safe = sanitizeForAgent(record.transcript.slice(0, 2000), "document");
          attachmentParts.push(`[${label} (id: ${attachment.id})]\n${safe.text}`);
        } else {
          attachmentParts.push(`[${label}: транскрипт недоступен]`);
        }
        continue;
      }
      if (record?.textContent) {
        // R-30: attachment text is untrusted data — scanned and wrapped in an external_content boundary.
        const safe = sanitizeForAgent(record.textContent.slice(0, 2000), "document");
        attachmentParts.push(`[Вложение ${escapeExternalTags(name)} (id: ${attachment.id})]\n${safe.text}`);
        continue;
      }
      if (record && (record.kind === "image" || record.mime.startsWith("image/"))) {
        const image = await this.readImageAttachment(record, providerKind);
        if (image && turnBytes + image.bytes <= maxTurnBytes) {
          turnBytes += image.bytes;
          images.push({ dataUrl: image.dataUrl, ...(image.detail ? { detail: image.detail } : {}) });
          attachmentParts.push(`[Изображение: ${name}]`);
          continue;
        }
      }
      attachmentParts.push(`[Вложение: ${name}${attachment.mime ? ` (${attachment.mime})` : ""}]`);
    }
    const lastContent = detectGrishaAddress(lastUser?.content ?? "").cleaned;
    const userMessage = [lastContent, ...attachmentParts].filter(Boolean).join("\n\n");
    const context = buildDialogueContext({
      store: this.store,
      turn,
      user,
      userMessage,
      ...(images.length ? { images } : {}),
      requestedMode: turn.mode ?? "auto",
      kernel: this.kernel,
    });
    if (!this.store.getHttpSkillEnabled(turn.userId)) {
      const blockedHttp = (name: string): boolean => name === "http_request" || name === "web_fetch" || name === "web_search";
      context.selectedToolNames = context.selectedToolNames.filter((name) => !blockedHttp(name));
      context.advertisedToolNames = context.advertisedToolNames.filter((name) => !blockedHttp(name));
    }
    const switched = new Set(this.applyWorkspaceToolSwitches(turn, [...new Set([...context.selectedToolNames, ...context.advertisedToolNames])]));
    context.selectedToolNames = context.selectedToolNames.filter((name) => switched.has(name));
    context.advertisedToolNames = context.advertisedToolNames.filter((name) => switched.has(name));
    return context;
  }

  private currentUserMessage(turn: Turn) {
    return [...this.store.listMessages(turn.conversationId, { limit: 20 })]
      .reverse()
      .find((message) => message.role === "user" && message.turnId === turn.id);
  }

  private async captureMemoryFromTurn(turn: Turn, userText: string, assistantText: string): Promise<void> {
    const mode = (process.env.GRIHA_MEMORY_AUTOCAPTURE ?? "off").trim().toLowerCase();
    if (!userText.trim() || (mode !== "shadow" && mode !== "enforce")) return;
    const conversation = this.store.getConversation(turn.conversationId);
    const isGroup = conversation?.kind === "group";
    const sourceMessageId = this.currentUserMessage(turn)?.id;
    const candidates = extractMemoryCandidates({ userText, assistantText, isGroupChat: isGroup });
    if (candidates.length === 0) return;
    if (mode === "shadow") {
      this.store.appendAudit({
        tenantId: turn.tenantId,
        userId: turn.userId,
        action: "memory.autocapture.shadow",
        targetType: "turn",
        targetId: turn.id,
        meta: { count: candidates.length, kinds: candidates.map((item) => item.kind) },
      });
      return;
    }
    const port = new SqliteSecretaryMemoryPort(this.store);
    for (const candidate of candidates) {
      try {
        const item = await port.remember({
          scope: {
            tenantId: turn.tenantId,
            userId: turn.userId,
            ...(candidate.scope === "group" || !isGroup ? { conversationId: turn.conversationId } : {}),
            scope: candidate.scope,
          },
          kind: candidate.kind,
          text: candidate.text,
          confidence: candidate.confidence,
          sourceChannel: turn.channel,
          ...(candidate.scope === "group" || !isGroup ? { sourceConversationId: turn.conversationId } : {}),
          ...(sourceMessageId ? { sourceMessageId } : {}),
        });
        this.store.appendAudit({
          tenantId: turn.tenantId,
          userId: turn.userId,
          action: "memory.autocapture",
          targetType: "memory",
          targetId: item.id,
          meta: { kind: candidate.kind, scope: candidate.scope, reason: candidate.reason },
        });
      } catch {
        // Auto-capture is best-effort and must never fail a completed turn.
      }
    }
  }

  private async executeJob(job: BackgroundJob): Promise<void> {
    try {
      if (this.store.getJob(job.id)?.status === "cancelled") return;
      if (job.kind === "noop") {
        this.store.finishJob(job.id, "completed", { result: { ok: true, echo: job.input } });
        return;
      }
      if (job.kind === "reminder_dispatch") {
        this.dispatchDueReminders();
        const delivery = this.notifications ? await this.notifications.dispatchDue(50) : null;
        this.store.finishJob(job.id, "completed", { result: { ok: true, dispatched: true, delivery } });
        return;
      }
      if (job.kind === "digest") {
        const tasks = this.store.listTasks(job.tenantId, job.userId, "open");
        const reminders = this.store.listReminders(job.tenantId, job.userId);
        const notifications = this.store.listNotifications(job.tenantId, job.userId);
        this.store.finishJob(job.id, "completed", {
          result: {
            ok: true,
            openTasks: tasks.length,
            upcomingReminders: reminders.filter((r) => r.status === "active").length,
            pendingNotifications: notifications.filter((n) => n.status === "pending").length,
          },
        });
        return;
      }
      if (job.kind === "subagent") {
        const user = this.store.getUser(job.userId);
        const prompt = typeof job.input.prompt === "string" ? job.input.prompt.trim() : "";
        if (!user || !prompt) {
          this.store.finishJob(job.id, "failed", { error: "prompt_and_user_required" });
          return;
        }
        if (!hasCapability(user.role, "jobs.subagent")) {
          this.store.finishJob(job.id, "failed", { error: "capability_denied" });
          return;
        }
        if (prompt.length > MAX_DELEGATION_PROMPT_CHARS) {
          this.store.finishJob(job.id, "failed", { error: "prompt_too_long" });
          return;
        }
        const depth = typeof job.input.depth === "number" && Number.isFinite(job.input.depth) ? Math.trunc(job.input.depth) : 0;
        if (depth > DEFAULT_DELEGATION_LIMITS.maxDepth) {
          this.store.finishJob(job.id, "failed", { error: "delegation_depth_exceeded" });
          return;
        }
        const conversationId = typeof job.input.conversationId === "string" ? job.input.conversationId : undefined;
        const jobConversation = conversationId ? this.store.getConversation(conversationId) : null;
        const linkedConversation = jobConversation && jobConversation.tenantId === job.tenantId ? jobConversation : null;
        const dailyBudget = this.store.getDailyTokenBudget(user.id);
        if (dailyBudget > 0 && this.store.getUsageSummary(job.tenantId, user.id).today.totalTokens >= dailyBudget) {
          this.store.finishJob(job.id, "failed", { error: "daily_budget_exceeded" });
          return;
        }
        if (linkedConversation?.kind === "group" && (linkedConversation.tokenBudgetDaily ?? 0) > 0
          && this.store.getConversationUsageToday(job.tenantId, linkedConversation.id) >= (linkedConversation.tokenBudgetDaily ?? 0)) {
          this.store.finishJob(job.id, "failed", { error: "conversation_budget_exceeded" });
          return;
        }
        const runtime = this.providers.getRuntime(user);
        if (!runtime) {
          this.store.finishJob(job.id, "failed", { error: "provider_not_configured" });
          return;
        }
        const controller = new AbortController();
        cancelRegistry.register(`job:${job.id}`, controller, "queued");
        const cancelWatch = setInterval(() => {
          if (this.store.getJob(job.id)?.status === "cancelled") controller.abort();
        }, 200);
        const leaseWatch = setInterval(() => {
          if (this.store.getJob(job.id)?.status === "running") this.store.heartbeatJob(job.id, this.workerId, this.jobLeaseMs());
        }, 10_000);
        let text = "";
        try {
          const manager = new SubagentLimitManager({
            maxIterations: 1,
            maxToolCalls: 0,
            timeoutMs: DEFAULT_DELEGATION_LIMITS.timeoutMs,
          });
          const iteration = manager.beginIteration();
          if (!iteration.allowed) {
            this.store.finishJob(job.id, "failed", { error: iteration.reason ?? "subagent_limit_exceeded" });
            return;
          }
          const subagentMaxTokensRaw = Number(process.env.GRIHA_SUBAGENT_MAX_TOKENS ?? "");
          const subagentMaxTokens = Number.isFinite(subagentMaxTokensRaw) && subagentMaxTokensRaw > 0
            ? Math.min(2000, Math.max(100, Math.floor(subagentMaxTokensRaw)))
            : 600;
          const call = await runProviderCall({
            providers: this.providers,
            store: this.store,
            config: runtime.config,
            apiKey: runtime.apiKey,
            user,
            role: "fast",
            messages: [
              { role: "system", content: "Ты вспомогательный subagent Гриши. Выполни поручение кратко и по делу." },
              { role: "user", content: prompt },
            ],
            maxTokens: Math.min(subagentMaxTokens, manager.config.maxOutputTokens),
            signal: controller.signal,
            timeoutMs: Math.min(DEFAULT_DELEGATION_LIMITS.timeoutMs, Math.max(1000, manager.remainingTimeoutMs())),
            attribution: {
              tenantId: job.tenantId,
              userId: job.userId,
              jobId: job.id,
              ...(linkedConversation ? { conversationId: linkedConversation.id } : {}),
              providerConfigId: runtime.config.id,
              mode: "subagent",
            },
            onText: (chunkText) => {
              text += chunkText;
              if (this.store.getJob(job.id)?.status === "cancelled") controller.abort();
            },
          });
          manager.recordProviderUsage({ inputTokens: call.usage.inputTokens, outputTokens: call.usage.outputTokens });
          text = call.text;
        } catch (error) {
          if (error instanceof ProviderLimitError) {
            this.store.finishJob(job.id, "failed", { error: error.limit });
            return;
          }
          throw error;
        } finally {
          clearInterval(cancelWatch);
          clearInterval(leaseWatch);
          cancelRegistry.unregister(`job:${job.id}`);
        }
        if (this.store.getJob(job.id)?.status === "cancelled") return;
        this.store.finishJob(job.id, "completed", { result: { ok: true, text } });
        return;
      }
      this.store.finishJob(job.id, "failed", { error: "unknown_job_kind" });
    } catch (error) {
      if (this.store.getJob(job.id)?.status === "cancelled") return;
      this.store.finishJob(job.id, "failed", { error: error instanceof Error ? error.message : "job_failed" });
    }
  }

  private recordAssignmentProgress(turnId: string, status: string): void {
    const turn = this.store.getTurn(turnId);
    if (!turn) return;
    const user = this.store.getUser(turn.userId);
    if (user?.role !== "employee") return;
    for (const assignment of this.store.listAssignmentsForUser(turn.tenantId, turn.userId, "active")) {
      this.store.appendAssignmentEvent(assignment.id, turn.userId, "turn.completed", { turnId, status });
    }
  }

  private async executeTool(turn: Turn, name: string, args: Record<string, unknown>, options: { approvalId?: string; signal?: AbortSignal } = {}): Promise<unknown> {
    const hookEvaluation = await evaluateHooksWithPlugins(this.store, { tenantId: turn.tenantId, userId: turn.userId, roomId: turn.conversationId, event: "PreToolUse", payload: { toolName: name, ...(typeof args.command === "string" ? { command: args.command } : {}) } });
    if (hookEvaluation.decision === "deny") return { ok: false, error: "hook_denied", reasons: hookEvaluation.reasons };
    if (hookEvaluation.decision === "prompt" && !options.approvalId) return { ok: false, error: "hook_requires_approval", reasons: hookEvaluation.reasons };
    const conversation = this.store.getConversation(turn.conversationId);
    const user = this.store.getUser(turn.userId);
    if (name === "room_list" || name === "room_history" || name === "room_search") {
      if (!user) return { ok: false, error: "permission_denied" };
      if (!conversation || conversation.tenantId !== turn.tenantId) return { ok: false, error: "conversation_not_found" };
      // Cross-room context is only surfaced in the owner's private chat with Griha.
      // In group/shared rooms the assistant's reply is visible to other participants,
      // so reading another room's history there would leak it to them.
      if (conversation.kind === "group" || conversation.visibility === "shared") {
        return { ok: false, error: "cross_room_tools_private_only" };
      }
      if (name === "room_list") {
        return listSecretaryRoomsPayload(this.store, user, { limit: args.limit, includeArchived: args.includeArchived }, { sanitize: true });
      }
      if (name === "room_history") {
        return getSecretaryRoomContextPayload(
          this.store,
          user,
          { roomId: args.roomId, from: args.from, to: args.to, before: args.before, beforeId: args.beforeId, limit: args.limit },
          { sanitize: true, defaultLimit: 30, maxLimit: 100 },
        );
      }
      return searchSecretaryRoomsPayload(
        this.store,
        user,
        { query: args.query, roomId: args.roomId, from: args.from, to: args.to, limit: args.limit },
        { sanitize: true, defaultLimit: 10, maxLimit: 30 },
      );
    }
    if (name === "subagent_run") {
      const subagentConversation = this.store.getConversation(turn.conversationId);
      if (subagentConversation?.ephemeral) return { ok: false, error: "ephemeral_conversation_forbidden" };
      return this.executeSubagentRun(turn, user, args, options.signal);
    }
    if (name === "skill_list") {
      const workspaceId = typeof args.workspaceId === "string" && args.workspaceId.trim() ? args.workspaceId.trim() : undefined;
      return this.cliSkills.list(turn.tenantId, {
        userId: turn.userId,
        ...(user?.role ? { userRole: user.role } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      });
    }
    if (name === "skill_show") {
      const workspaceId = typeof args.workspaceId === "string" && args.workspaceId.trim() ? args.workspaceId.trim() : undefined;
      return this.cliSkills.show(
        turn.tenantId,
        typeof args.name === "string" ? args.name : "",
        typeof args.version === "string" && args.version.trim() ? args.version.trim() : undefined,
        { userId: turn.userId, ...(user?.role ? { userRole: user.role } : {}), ...(workspaceId ? { workspaceId } : {}) },
      );
    }
    if (name === "skill_create") return this.executeCliSkillCreate(turn, user, args);
    if (name === "skill_delete") {
      if (!user || (user.role !== "owner" && user.role !== "admin")) return { ok: false, error: "permission_denied" };
      return this.cliSkills.delete(turn.tenantId, turn.userId, typeof args.name === "string" ? args.name : "", { userRole: user.role });
    }
    if (name === "skill_test") return this.cliSkills.test(turn.tenantId, turn.userId, typeof args.name === "string" ? args.name : "", typeof args.version === "string" && args.version.trim() ? args.version.trim() : undefined);
    if (name === "skill_activate") {
      if (!user) return { ok: false, error: "permission_denied" };
      return this.cliSkills.activate(turn.tenantId, turn.userId, typeof args.name === "string" ? args.name : "", typeof args.version === "string" && args.version.trim() ? args.version.trim() : undefined, { userRole: user.role });
    }
    if (name === "skill_rollback") {
      if (!user || (user.role !== "owner" && user.role !== "admin")) return { ok: false, error: "permission_denied" };
      return this.cliSkills.rollback(turn.tenantId, turn.userId, typeof args.name === "string" ? args.name : "", typeof args.version === "string" && args.version.trim() ? args.version.trim() : undefined, { userRole: user.role });
    }
    if (name === "skill_run") {
      if (!user) return { ok: false, error: "permission_denied" };
      const params: Record<string, unknown> = {};
      if (args.params && typeof args.params === "object" && !Array.isArray(args.params)) Object.assign(params, args.params);
      return this.cliSkills.run({
        tenantId: turn.tenantId,
        userId: turn.userId,
        userRole: user.role,
        ...(typeof args.workspaceId === "string" && args.workspaceId.trim() ? { workspaceId: args.workspaceId.trim() } : {}),
        name: typeof args.name === "string" ? args.name : "",
        operation: typeof args.operation === "string" ? args.operation : "",
        params,
        ...(typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) ? { timeoutMs: args.timeoutMs } : {}),
        ...(typeof args.idempotencyKey === "string" && args.idempotencyKey.trim() ? { idempotencyKey: args.idempotencyKey.trim() } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    }
    if (name === "skill_run_code") {
      if (!user) return { ok: false, error: "permission_denied" };
      const input: Record<string, unknown> = {};
      if (args.input && typeof args.input === "object" && !Array.isArray(args.input)) Object.assign(input, args.input);
      return this.cliSkills.runCode({
        tenantId: turn.tenantId,
        userId: turn.userId,
        userRole: user.role,
        ...(typeof args.workspaceId === "string" && args.workspaceId.trim() ? { workspaceId: args.workspaceId.trim() } : {}),
        code: typeof args.code === "string" ? args.code : "",
        input,
        ...(typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) ? { timeoutMs: args.timeoutMs } : {}),
        ...(typeof args.idempotencyKey === "string" && args.idempotencyKey.trim() ? { idempotencyKey: args.idempotencyKey.trim() } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    }
    if (name === "skill_save_snippet") {
      if (!user) return { ok: false, error: "permission_denied" };
      return this.cliSkills.saveSnippet({
        tenantId: turn.tenantId,
        userId: turn.userId,
        name: typeof args.name === "string" ? args.name : "",
        ...(typeof args.description === "string" ? { description: args.description } : {}),
        code: typeof args.code === "string" ? args.code : "",
        ...(args.connectors && Array.isArray(args.connectors) ? { connectors: args.connectors.filter((item): item is string => typeof item === "string") } : {}),
      });
    }
    if (name === "skill_list_snippets") return this.cliSkills.listSnippets(turn.tenantId);
    if (name.startsWith("browser_")) {
      if (!this.kernel.browser || !user) return { ok: false, error: "browser_worker_disabled" };
      const actor = actorFromUser(user, turn.channel === "telegram" ? "telegram" : "pwa", { conversationId: turn.conversationId, traceId: turn.id });
      try {
        if (name === "browser_read") {
          const url = typeof args.url === "string" ? args.url : "";
          if (!url) return { ok: false, error: "validation_failed", message: "url is required" };
          const result = await this.kernel.browser.read(actor, { url, ...(typeof args.sessionId === "string" ? { sessionId: args.sessionId } : {}) });
          return { ok: true, text: result.text, artifactId: result.artifactRef.id, pages: result.pages };
        }
        if (name === "browser_screenshot") {
          const result = await this.kernel.browser.screenshot(actor, {
            ...(typeof args.url === "string" ? { url: args.url } : {}),
            ...(typeof args.sessionId === "string" ? { sessionId: args.sessionId } : {}),
          });
          return { ok: true, artifactId: result.artifactRef.id, redacted: result.redacted };
        }
        if (name === "browser_mutate") {
          const kind = args.kind === "click" || args.kind === "fill" ? args.kind : null;
          const selector = typeof args.selector === "string" ? args.selector : "";
          if (!kind || !selector) return { ok: false, error: "validation_failed", message: "kind and selector are required" };
          const approvalId = options.approvalId ?? (typeof args.approvalId === "string" ? args.approvalId : undefined);
          const result = await this.kernel.browser.mutate(actor, {
            kind,
            selector,
            ...(typeof args.value === "string" ? { value: args.value } : {}),
            ...(typeof args.url === "string" ? { url: args.url } : {}),
            ...(typeof args.sessionId === "string" ? { sessionId: args.sessionId } : {}),
            ...(approvalId ? { approval: { approved: true, approvalId } } : {}),
          });
          return { ok: true, kind: result.kind };
        }
        return { ok: false, error: "unknown_tool" };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "browser_failed" };
      }
    }
    if (name.startsWith("cli_")) {
      if (user?.role !== "owner") return { ok: false, error: "owner_only" };
      const sessionScopes = turn.sessionId ? this.store.getSessionScopesById(turn.sessionId) : null;
      if (!scopeAllowsHostTool(sessionScopes ?? undefined, name)) {
        return { ok: false, error: "scope_denied", requiredScope: requiredHostScope(name), scopes: sessionScopes ?? [] };
      }
      return this.executeCliTool(turn, name, args, options);
    }
    if (name.startsWith("tgcli_")) {
      if (conversation?.kind === "group") {
        return { ok: false, error: "tgcli_private_chat_only", message: "Telegram CLI доступен только в личном чате" };
      }
      const tgcliStore = createTgCliVaultStore(this.secretVault, turn.tenantId, turn.userId);
      const tgcli = createTgCliService({ store: tgcliStore });
      if (name === "tgcli_status") return tgcli.status();
      if (name === "tgcli_logout") return tgcli.logout();
      if (name === "tgcli_auth_start") {
        const apiId = typeof args.apiId === "number" || typeof args.apiId === "string" ? args.apiId : 0;
        return tgcli.authStart({
          apiId,
          ...(typeof args.apiHash === "string" ? { apiHash: args.apiHash } : {}),
          ...(typeof args.apiHashSecretRef === "string" ? { apiHashSecretRef: args.apiHashSecretRef } : {}),
          phoneNumber: typeof args.phoneNumber === "string" ? args.phoneNumber : "",
        });
      }
      if (name === "tgcli_auth_code") return tgcli.authCode({ code: typeof args.code === "string" ? args.code : "" });
      if (name === "tgcli_auth_password") return tgcli.authPassword({ password: typeof args.password === "string" ? args.password : "" });
      if (name === "tgcli_chats") {
        return tgcli.chats({
          ...(typeof args.archived === "boolean" ? { archived: args.archived } : {}),
          ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        });
      }
      if (name === "tgcli_messages") {
        return tgcli.messages({
          chat: typeof args.chat === "string" ? args.chat : "",
          ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        });
      }
      if (name === "tgcli_search") {
        return tgcli.search({
          query: typeof args.query === "string" ? args.query : "",
          ...(typeof args.chat === "string" ? { chat: args.chat } : {}),
          ...(typeof args.global === "boolean" ? { global: args.global } : {}),
          ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        });
      }
      if (name === "tgcli_send") {
        return tgcli.send({
          chat: typeof args.chat === "string" ? args.chat : "",
          message: typeof args.message === "string" ? args.message : "",
        });
      }
      return { ok: false, error: "unknown_tool" };
    }
    if (name === "enable_tools") {
      const group = typeof args.group === "string" ? args.group.trim() : "";
      if (!group || !TOOL_PACKS[group]) return { ok: false, error: "unknown_tool_group", group };
      const enabledGroups = this.store.addConversationDeferredGroup(turn.conversationId, turn.tenantId, group);
      const live = this.liveTurnTools.get(turn.id);
      const registry = this.toolRegistryForTurn(turn);
      const added: string[] = [];
      for (const toolName of TOOL_PACKS[group] ?? []) {
        if (!getToolCatalogEntry(toolName)) continue;
        if (live?.toolPolicy && !isToolAllowedByPolicy(toolName, live.toolPolicy)) continue;
        const definitions = registry.definitionsFor([toolName]);
        if (definitions.length > 0 && live && !live.names.has(toolName)) {
          live.tools.push(...definitions);
          live.names.add(toolName);
          live.advertised.push(toolName);
          live.gate.add(toolName);
          added.push(toolName);
        }
      }
      this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "tools.deferred_group_enabled", targetType: "conversation", targetId: turn.conversationId, meta: { group, tools: added } });
      return { ok: true, group, enabledGroups, tools: added };
    }
    if (name === "plan_submit") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      const goal = typeof args.goal === "string" ? args.goal.trim() : "";
      const rawSteps = Array.isArray(args.steps) ? args.steps : [];
      const steps = rawSteps.slice(0, 50).map((step, index) => {
        const record = step && typeof step === "object" && !Array.isArray(step) ? (step as Record<string, unknown>) : {};
        return {
          id: typeof record.id === "string" && record.id.trim() ? record.id.trim().slice(0, 80) : `step_${index + 1}`,
          title: typeof record.title === "string" ? record.title.trim().slice(0, 300) : `Шаг ${index + 1}`,
          ...(typeof record.description === "string" ? { description: record.description.trim().slice(0, 2000) } : {}),
          status: record.status === "in_progress" || record.status === "done" || record.status === "blocked" ? record.status : "pending",
        };
      });
      if (!title || !goal || steps.length === 0) return { ok: false, error: "plan_fields_required" };
      const risks = Array.isArray(args.risks) ? args.risks.filter((risk): risk is string => typeof risk === "string").slice(0, 20).map((risk) => risk.slice(0, 500)) : [];
      const plan = this.store.createPlanArtifact({
        tenantId: turn.tenantId,
        userId: turn.userId,
        conversationId: turn.conversationId,
        turnId: turn.id,
        title: title.slice(0, 300),
        goal: goal.slice(0, 5000),
        steps,
        risks,
        status: "pending_approval",
      });
      this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "plan.created", targetType: "plan", targetId: String(plan.id), meta: { steps: steps.length, risks: risks.length } });
      return { ok: true, planId: plan.id, status: "pending_approval" };
    }
    if (name === "skill_read") {
      const skillName = typeof args.name === "string" ? args.name.trim() : "";
      if (!skillName) return { ok: false, error: "skill_name_required" };
      const allSkills = discoverSkillsSync();
      const skill = allSkills.find((item) => item.name === skillName);
      if (!skill) return { ok: false, error: "skill_not_found" };
      const enabled = isSkillEnabledForTurn({
        name: skill.name,
        ...(skill.trustTier ? { trustTier: skill.trustTier } : {}),
        userSettings: this.store.listSkillSettings(turn.userId),
        spaceSettings: conversation?.spaceId ? this.store.listSpaceSkillSettings(conversation.spaceId) : {},
        roomSettings: this.store.listRoomSkillSettings(turn.conversationId),
      });
      if (!enabled) return { ok: false, error: "skill_disabled" };
      const caps = user?.role === "owner" ? ["*"] : user?.role === "admin" ? ["chat:read", "chat:send", "tools:read", "mcp:call"] : ["chat:read", "chat:send", "tools:read"];
      if (filterSkillsForCapabilities([skill], caps).length === 0) return { ok: false, error: "skill_capability_denied" };
      try {
        const result = typeof args.resource === "string" && args.resource.trim()
          ? readSkillResource(skill, args.resource.trim())
          : readSkillBody(skill);
        const raw = "content" in result ? result.content : "";
        const scan = scanForInjection(raw, "document");
        if (scan.blocked) {
          this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "skill.body_blocked", targetType: "skill", targetId: skill.name, meta: { issues: scan.issues } });
          return { ok: false, error: "skill_body_blocked" };
        }
        const safe = sanitizeForAgent(raw, "document").text;
        this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "skill.read", targetType: "skill", targetId: skill.name, meta: { resource: typeof args.resource === "string" ? args.resource : null, truncated: "truncated" in result ? result.truncated : false } });
        return { ok: true, name: skill.name, description: skill.description, content: safe, ...(skill.resources ? { resources: skill.resources } : {}), truncated: "truncated" in result ? result.truncated : false };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "skill_read_failed" };
      }
    }
    if (name === "task_create") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (!title) return { ok: false, error: "title_required" };
      const roomIdRaw = typeof args.roomId === "string" ? args.roomId.trim() : "";
      const assigneeUserId = typeof args.assigneeUserId === "string" ? args.assigneeUserId.trim() : "";
      // v2: поручение — только в комнате, где пользователь editor/owner, и исполнитель — участник комнаты.
      if (roomIdRaw) {
        const role = this.store.getEffectiveConversationRole(roomIdRaw, turn.userId);
        if (role === null) return { ok: false, error: "forbidden" };
        if (role === "viewer") return { ok: false, error: "conversation_read_only" };
        if (assigneeUserId && this.store.getEffectiveConversationRole(roomIdRaw, assigneeUserId) === null) {
          return { ok: false, error: "assignee_not_room_member" };
        }
      } else if (assigneeUserId) {
        return { ok: false, error: "room_required_for_assignment" };
      }
      const task = this.store.createTask({
        tenantId: turn.tenantId,
        userId: turn.userId,
        title,
        ...(typeof args.details === "string" ? { details: args.details } : {}),
        ...(typeof args.dueAt === "string" ? { dueAt: args.dueAt } : {}),
        ...(typeof args.timezone === "string" ? { timezone: args.timezone } : {}),
        ...(args.priority === "low" || args.priority === "normal" || args.priority === "high" ? { priority: args.priority } : {}),
        source: "chat",
        conversationId: turn.conversationId,
        ...(roomIdRaw ? { roomId: roomIdRaw } : {}),
        ...(assigneeUserId ? { assigneeUserId, assignedByUserId: turn.userId } : {}),
        ...(typeof args.idempotencyKey === "string" && args.idempotencyKey.trim() ? { idempotencyKey: args.idempotencyKey.trim() } : {}),
      });
      return { ok: true, task };
    }
    if (name === "task_list") {
      const status = typeof args.status === "string" ? args.status : undefined;
      if (args.scope !== undefined || args.from !== undefined || args.to !== undefined) {
        const scopeRaw = args.scope === "mine" ? "mine" : args.scope === "rooms" || args.scope === "room" ? "rooms" : "all";
        const tasks = this.store.listTasksFiltered(turn.tenantId, turn.userId, {
          ...(status ? { status: [status] } : {}),
          scope: scopeRaw,
          ...(typeof args.from === "string" ? { from: args.from } : {}),
          ...(typeof args.to === "string" ? { to: args.to } : {}),
        });
        return { ok: true, tasks };
      }
      return { ok: true, tasks: this.store.listTasks(turn.tenantId, turn.userId, status) };
    }
    if (name === "task_update") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const cur = this.store.getTask(id);
      if (!cur || cur.tenantId !== turn.tenantId) return { ok: false, error: "task_not_found" };
      const assigneeUserId = typeof args.assigneeUserId === "string" ? args.assigneeUserId.trim() : undefined;
      if (assigneeUserId) {
        const convId = cur.roomId ?? cur.conversationId;
        if (!convId) return { ok: false, error: "room_required_for_assignment" };
        const editorRole = this.store.getEffectiveConversationRole(convId, turn.userId);
        if (editorRole !== "owner" && editorRole !== "editor") return { ok: false, error: "forbidden" };
        if (this.store.getEffectiveConversationRole(convId, assigneeUserId) === null) return { ok: false, error: "assignee_not_room_member" };
      }
      const res = this.store.updateTaskActor(id, turn.tenantId, turn.userId, {
        ...(typeof args.title === "string" ? { title: args.title } : {}),
        ...(typeof args.details === "string" ? { details: args.details } : {}),
        ...(typeof args.dueAt === "string" ? { dueAt: args.dueAt } : {}),
        ...(args.priority === "low" || args.priority === "normal" || args.priority === "high" ? { priority: args.priority } : {}),
        ...(typeof args.status === "string" && ["open", "in_progress", "done", "cancelled"].includes(args.status) ? { status: args.status as "open" | "in_progress" | "done" | "cancelled" } : {}),
        ...(assigneeUserId ? { assigneeUserId } : {}),
        ...(typeof args.version === "number" ? { version: args.version } : {}),
      });
      if (!res.ok) return { ok: false, error: res.reason, ...(res.reason === "version_conflict" ? { currentVersion: res.currentVersion } : {}) };
      return { ok: true, task: res.task };
    }
    if (name === "task_complete" || name === "task_accept" || name === "task_decline") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const action = name === "task_complete" ? "complete" : name === "task_accept" ? "accept" : "decline";
      const res = this.store.taskAction(id, turn.tenantId, turn.userId, action, {
        ...(typeof args.version === "number" ? { version: args.version } : {}),
        ...(typeof args.reason === "string" ? { reason: args.reason } : {}),
      });
      if (!res.ok) return { ok: false, error: res.reason };
      return { ok: true, task: res.task };
    }
    if (name === "event_create") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      const startsAt = typeof args.startsAt === "string" ? args.startsAt.trim() : "";
      const endsAt = typeof args.endsAt === "string" ? args.endsAt.trim() : "";
      if (!title || !Number.isFinite(Date.parse(startsAt)) || !Number.isFinite(Date.parse(endsAt))) return { ok: false, error: "title_starts_ends_required" };
      if (Date.parse(endsAt) < Date.parse(startsAt)) return { ok: false, error: "ends_before_starts" };
      const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : undefined;
      if (roomId) {
        const role = this.store.getEffectiveConversationRole(roomId, turn.userId);
        if (role === null) return { ok: false, error: "forbidden" };
        if (role === "viewer") return { ok: false, error: "conversation_read_only" };
      }
      const event = this.store.createCalendarEvent({
        tenantId: turn.tenantId,
        userId: turn.userId,
        title,
        startsAt,
        endsAt,
        ...(args.allDay === true ? { allDay: true } : {}),
        ...(typeof args.timezone === "string" ? { timezone: args.timezone } : {}),
        ...(typeof args.location === "string" ? { location: args.location } : {}),
        ...(typeof args.details === "string" ? { details: args.details } : {}),
        ...(roomId ? { roomId } : {}),
        conversationId: turn.conversationId,
        source: "chat",
        ...(typeof args.idempotencyKey === "string" && args.idempotencyKey.trim() ? { idempotencyKey: args.idempotencyKey.trim() } : {}),
      });
      return { ok: true, event };
    }
    if (name === "event_update") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const res = this.store.updateEventActor(id, turn.tenantId, turn.userId, {
        ...(typeof args.title === "string" ? { title: args.title } : {}),
        ...(typeof args.details === "string" ? { details: args.details } : {}),
        ...(typeof args.startsAt === "string" ? { startsAt: args.startsAt } : {}),
        ...(typeof args.endsAt === "string" ? { endsAt: args.endsAt } : {}),
        ...(args.allDay === true || args.allDay === false ? { allDay: args.allDay } : {}),
        ...(typeof args.location === "string" ? { location: args.location } : {}),
        ...(args.status === "scheduled" || args.status === "cancelled" ? { status: args.status } : {}),
        ...(typeof args.version === "number" ? { version: args.version } : {}),
      });
      if (!res.ok) return { ok: false, error: res.reason, ...(res.reason === "version_conflict" ? { currentVersion: res.currentVersion } : {}) };
      return { ok: true, event: res.event };
    }
    if (name === "agenda_list") {
      const from = typeof args.from === "string" ? args.from : "";
      const to = typeof args.to === "string" ? args.to : "";
      if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to))) return { ok: false, error: "from_to_required" };
      const tz = this.store.getUser(turn.userId)?.timezone ?? "Europe/Moscow";
      const events = this.store.listCalendarEvents(turn.tenantId, turn.userId, from, to).filter((e) => e.status !== "cancelled");
      const tasks = this.store.listTasksFiltered(turn.tenantId, turn.userId, { from, to }).filter((t) => t.status !== "cancelled");
      const reminders = this.store.listReminders(turn.tenantId, turn.userId).filter((r) => r.status === "active" && r.nextRunAt && r.nextRunAt >= from && r.nextRunAt <= to);
      return {
        ok: true,
        timezone: tz,
        from,
        to,
        events: events.map((e) => ({ id: e.id, title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, allDay: e.allDay, location: e.location ?? null, status: e.status })),
        tasks: tasks.map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt ?? null, status: t.status, priority: t.priority, assigneeUserId: t.assigneeUserId ?? null })),
        reminders: reminders.map((r) => ({ id: r.id, text: r.text, nextRunAt: r.nextRunAt ?? null, channel: r.channel })),
      };
    }
    if (name === "reminder_update") {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "id_required" };
      const cur = this.store.getReminder(id);
      if (!cur || cur.tenantId !== turn.tenantId || cur.userId !== turn.userId) return { ok: false, error: "reminder_not_found" };
      const schedRaw = args.schedule as Record<string, unknown> | undefined;
      let schedule = cur.schedule;
      let nextRunAt = cur.nextRunAt;
      if (schedRaw && typeof schedRaw.rrule === "string" && typeof schedRaw.dtstart === "string") {
        schedule = { kind: "rrule", rrule: schedRaw.rrule.trim(), dtstart: schedRaw.dtstart.trim() };
        const tz = typeof args.timezone === "string" ? args.timezone : cur.timezone ?? "Europe/Moscow";
        const next = nextOccurrence(schedule, this.now().toISOString(), tz);
        nextRunAt = next ?? undefined;
      } else if (typeof args.before === "string") {
        if (!cur.taskId) return { ok: false, error: "task_id_required_for_relative" };
        schedule = { kind: "relative", taskId: cur.taskId, before: args.before.trim(), ...(cur.timezone ? { timezone: cur.timezone } : {}) };
      }
      const channel = args.channel === "telegram" || args.channel === "webpush" || args.channel === "both" ? args.channel : undefined;
      const status = args.status === "active" || args.status === "paused" || args.status === "done" ? args.status : undefined;
      const updated = this.store.updateReminder(id, turn.tenantId, turn.userId, {
        ...(typeof args.text === "string" && args.text.trim() ? { text: args.text.trim() } : {}),
        ...(schedule !== cur.schedule ? { schedule } : {}),
        ...(channel ? { channel } : {}),
        ...(status ? { status } : {}),
        ...(nextRunAt !== cur.nextRunAt && nextRunAt ? { nextRunAt } : {}),
      });
      if (!updated) return { ok: false, error: "reminder_not_found" };
      return { ok: true, reminder: updated };
    }
    if (name === "automation_list") {
      if (!user || !hasCapability(user.role, "automation.manage")) return { ok: false, error: "capability_denied" };
      const automations = this.store
        .listAutomations(turn.tenantId)
        .filter((item) => user.role === "owner" || user.role === "admin" || String(item.user_id) === user.id)
        .map((item) => ({
          id: item.id,
          name: item.name,
          triggerType: item.trigger_type,
          nextRunAt: item.next_run_at ?? null,
          enabled: Number(item.enabled ?? 0) === 1,
        }));
      return { ok: true, automations };
    }
    if (name === "automation_update") {
      if (!user || !hasCapability(user.role, "automation.manage")) return { ok: false, error: "capability_denied" };
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "validation_error" };
      const existing = this.store.getAutomation(id, turn.tenantId);
      if (!existing) return { ok: false, error: "automation_not_found" };
      try {
        const automation = updateAutomation(this.store, {
          automationId: id,
          tenantId: turn.tenantId,
          userId: turn.userId,
          data: {
            ...(typeof args.name === "string" && args.name.trim() ? { name: args.name.trim() } : {}),
            ...(typeof args.cron === "string" && args.cron.trim() ? { cron: args.cron.trim() } : {}),
            ...(typeof args.timezone === "string" && args.timezone.trim() ? { timezone: args.timezone.trim() } : {}),
            ...(typeof args.prompt === "string" && args.prompt.trim() ? { prompt: args.prompt.trim() } : {}),
          },
        });
        return { ok: true, automation };
      } catch {
        return { ok: false, error: "validation_error" };
      }
    }
    if (name === "automation_set_enabled") {
      if (!user || !hasCapability(user.role, "automation.manage")) return { ok: false, error: "capability_denied" };
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id || typeof args.enabled !== "boolean") return { ok: false, error: "validation_error" };
      const existing = this.store.getAutomation(id, turn.tenantId);
      if (!existing) return { ok: false, error: "automation_not_found" };
      this.store.setAutomationEnabled(id, turn.tenantId, args.enabled);
      this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "automation.updated", targetType: "automation", targetId: id, meta: { enabled: args.enabled } });
      return { ok: true, enabled: args.enabled, automation: this.store.getAutomation(id, turn.tenantId) };
    }
    if (name === "automation_runs") {
      if (!user || !hasCapability(user.role, "automation.manage")) return { ok: false, error: "capability_denied" };
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) return { ok: false, error: "validation_error" };
      const existing = this.store.getAutomation(id, turn.tenantId);
      if (!existing) return { ok: false, error: "automation_not_found" };
      const rawLimit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.floor(args.limit) : 10;
      const limit = Math.min(20, Math.max(1, rawLimit));
      return { ok: true, runs: refreshAutomationRuns(this.store, id, turn.tenantId, limit) };
    }
    if (name === "progress_card") {
      const hasPlan = args.plan !== undefined;
      const hasMarkdown = args.markdown !== undefined;
      if (!hasPlan && !hasMarkdown) return { ok: false, error: "validation_error" };
      let plan: Array<{ step: string; status: "pending" | "in_progress" | "completed" }> = [];
      if (hasPlan) {
        if (!Array.isArray(args.plan) || args.plan.length > 20) return { ok: false, error: "validation_error" };
        for (const item of args.plan) {
          if (!item || typeof item !== "object") return { ok: false, error: "validation_error" };
          const raw = item as Record<string, unknown>;
          const step = typeof raw.step === "string" ? raw.step.trim() : "";
          const status = raw.status === "pending" || raw.status === "in_progress" || raw.status === "completed" ? raw.status : null;
          if (!step || step.length > 200 || !status) return { ok: false, error: "validation_error" };
          plan.push({ step, status });
        }
      }
      if (args.markdown !== undefined && (typeof args.markdown !== "string" || args.markdown.length > 4000)) return { ok: false, error: "validation_error" };
      const card = this.store.replaceProgressCard({
        tenantId: turn.tenantId,
        conversationId: turn.conversationId,
        turnId: turn.id,
        plan,
        ...(typeof args.markdown === "string" ? { markdown: args.markdown } : {}),
        updatedBy: turn.userId,
      });
      return {
        ok: true,
        card: {
          id: String(card.id),
          conversationId: String(card.conversation_id),
          turnId: String(card.turn_id),
          plan,
          ...(typeof args.markdown === "string" ? { markdown: args.markdown } : {}),
          updatedAt: String(card.updated_at),
        },
      };
    }
    if (name === "reminder_create") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      const at = typeof args.at === "string" ? args.at.trim() : "";
      const schedRaw = args.schedule as Record<string, unknown> | undefined;
      const hasRrule = Boolean(schedRaw && typeof schedRaw.rrule === "string" && typeof schedRaw.dtstart === "string");
      const taskId = typeof args.taskId === "string" && args.taskId.trim() ? args.taskId.trim() : "";
      const before = typeof args.before === "string" && args.before.trim() ? args.before.trim() : "";
      const hasRelative = Boolean(taskId && before);
      if (!text) return { ok: false, error: "text_required" };
      if (!hasRrule && !hasRelative && (!at || !Number.isFinite(Date.parse(at)))) return { ok: false, error: "text_and_iso_at_required" };
      const conversation = this.store.getConversation(turn.conversationId);
      const isChatRequest = conversation?.kind === "group" && /в этом чате|в чате|сюда/i.test(text);
      // R-28: a chat with proactiveReminders=false must not get chat reminders from the tool.
      if (isChatRequest && conversation?.proactiveReminders === false) {
        return { ok: false, error: "chat_reminders_disabled" };
      }
      const channel = args.channel === "telegram" || args.channel === "webpush" || args.channel === "both" ? args.channel : undefined;
      const timezone = typeof args.timezone === "string" ? args.timezone.trim() : this.store.getUser(turn.userId)?.timezone ?? "Europe/Moscow";
      let schedule: ReminderRecord["schedule"];
      let nextRunAt: string | undefined;
      if (hasRrule) {
        schedule = { kind: "rrule", rrule: String(schedRaw!.rrule).trim(), dtstart: String(schedRaw!.dtstart).trim(), ...(timezone ? { timezone } : {}) };
        nextRunAt = nextOccurrence(schedule, this.now().toISOString(), timezone) ?? undefined;
        if (!nextRunAt) return { ok: false, error: "invalid_rrule" };
      } else if (hasRelative) {
        const task = this.store.getTask(taskId);
        if (!task || task.tenantId !== turn.tenantId || !this.store.canSeeTask(task, turn.tenantId, turn.userId)) return { ok: false, error: "task_not_found" };
        if (!task.dueAt) return { ok: false, error: "task_without_due" };
        const dueMs = Date.parse(task.dueAt);
        const dur = parseIsoDurationMs(before);
        if (!Number.isFinite(dueMs) || dur === null) return { ok: false, error: "invalid_before_duration" };
        const fireAt = new Date(dueMs - dur).toISOString();
        schedule = { kind: "relative", taskId, before, timezone };
        nextRunAt = fireAt;
      } else {
        schedule = { kind: "once", at };
        nextRunAt = at;
      }
      const reminder = this.store.createReminder({
        tenantId: turn.tenantId,
        userId: turn.userId,
        createdBy: turn.userId,
        ...(isChatRequest ? { conversationId: turn.conversationId, scope: "chat" as const } : { scope: "personal" as const }),
        text,
        schedule,
        ...(taskId ? { taskId } : {}),
        ...(channel ? { channel } : {}),
        ...(timezone ? { timezone } : {}),
        ...(nextRunAt ? { nextRunAt } : {}),
      });
      return { ok: true, reminder };
    }
    if (name === "render_ui") {
      const rawSpec = args.spec ?? (args.root !== undefined && args.elements !== undefined ? args : undefined);
      const validation = validateUiSpec(rawSpec);
      if (!validation.ok) {
        return { ok: false, error: "ui_spec_invalid", errors: validation.errors };
      }
      this.pendingUi.set(turn.id, validation.spec);
      return { ok: true, rendered: true };
    }
    if (name === "memory_save") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (!text) return { ok: false, error: "text_required" };
      if (looksLikeSecretText(text)) return { ok: false, error: "secret_not_allowed" };
      const kind = args.kind === "preference" || args.kind === "decision" || args.kind === "task_context" || args.kind === "contact" || args.kind === "lesson" || args.kind === "fact" ? args.kind : "fact";
      const sourceMessageId = this.currentUserMessage(turn)?.id;
      const memoryConversation = this.store.getConversation(turn.conversationId);
      if (memoryConversation?.ephemeral) return { ok: false, error: "ephemeral_conversation_forbidden" };
      const autoCapturedGroup = memoryConversation?.kind === "group";
      const item = this.store.addMemory({
        tenantId: turn.tenantId,
        userId: turn.userId,
        kind,
        text,
        ...(autoCapturedGroup ? { status: "candidate" as const } : {}),
        trust: autoCapturedGroup ? "unverified" : "trusted",
        trustReason: autoCapturedGroup ? "auto_capture_group" : "direct",
        sourceChannel: turn.channel,
        sourceConversationId: turn.conversationId,
        ...(sourceMessageId ? { sourceMessageId } : {}),
      });
      if (this.kernel.config.memoryV2Mode !== "off") {
        try {
          const mappedKind = kind === "preference" || kind === "decision" ? kind : "fact";
          await this.kernel.memory.propose({
            tenantId: turn.tenantId,
            userId: turn.userId,
            conversationId: turn.conversationId,
            scope: "user",
            kind: mappedKind,
            content: text,
            source: "tool",
            evidenceRefs: sourceMessageId ? [`message:${sourceMessageId}`] : [],
            confidence: 0.8,
          });
        } catch {
          // Memory 2.0 is additive in shadow; legacy memory remains authoritative.
        }
      }
      return { ok: true, memory: item };
    }
      if (name === "memory_search") {
        const query = typeof args.query === "string" ? args.query : undefined;
        return { ok: true, items: this.store.listMemory(turn.tenantId, turn.userId, query) };
      }
      if (name === "knowledge_import") {
        const attachmentId = typeof args.attachmentId === "string" ? args.attachmentId : "";
        const docName = typeof args.name === "string" ? args.name.trim() : "";
        if (!attachmentId || !docName) return { ok: false, error: "attachment_id_and_name_required" };
        const record = this.store.getAttachment(attachmentId);
        if (!record || record.tenantId !== turn.tenantId || record.userId !== turn.userId) {
          return { ok: false, error: "attachment_not_found" };
        }
        if (!record.textContent) return { ok: false, error: "attachment_has_no_text" };
        const tags = Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === "string") : undefined;
        const document = this.store.saveKnowledge({
          tenantId: turn.tenantId,
          userId: turn.userId,
          name: docName,
          ...(typeof args.description === "string" ? { description: args.description } : {}),
          ...(tags ? { tags } : {}),
          content: record.textContent,
          source: record.name,
        });
        return { ok: true, document };
      }
      if (name === "knowledge_save") {
        const docName = typeof args.name === "string" ? args.name.trim() : "";
        const content = typeof args.content === "string" ? args.content : "";
        if (!docName || !content) return { ok: false, error: "knowledge_name_and_content_required" };
        const tags = Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === "string") : undefined;
        const document = this.store.saveKnowledge({
          tenantId: turn.tenantId,
          userId: turn.userId,
          name: docName,
          ...(typeof args.description === "string" ? { description: args.description } : {}),
          ...(tags ? { tags } : {}),
          content,
          ...(typeof args.source === "string" ? { source: args.source } : {}),
        });
        return { ok: true, document };
      }
      if (name === "knowledge_list") {
        return { ok: true, documents: this.store.listKnowledge(turn.tenantId, turn.userId) };
      }
      if (name === "knowledge_search") {
        const query = typeof args.query === "string" ? args.query : "";
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? args.limit : 20;
        return {
          ok: true,
          documents: this.store.searchKnowledge(turn.tenantId, turn.userId, query, limit).map((document) => ({
            ...document,
            content: sanitizeForAgent(document.content.slice(0, 2000), "document").text,
            contentTruncated: document.content.length > 2000,
          })),
        };
      }
      if (name === "knowledge_read") {
        const id = typeof args.id === "string" ? args.id : "";
        const document = this.store.getKnowledge(id, turn.tenantId, turn.userId);
        if (!document) return { ok: false, error: "knowledge_not_found" };
        const safe = sanitizeForAgent(document.content, "document");
        return { ok: true, document: { ...document, content: safe.text, blockedBySecurity: safe.blocked } };
      }
      if (name === "knowledge_delete") {
        const id = typeof args.id === "string" ? args.id : "";
        const deleted = this.store.deleteKnowledge(id, turn.tenantId, turn.userId);
        return deleted ? { ok: true, deleted: true } : { ok: false, error: "knowledge_not_found" };
      }
    if (name === "workflow_start") {
    const workflowName = typeof args.name === "string" ? args.name.trim() : "";
    const definition = getWorkflowDefinition(workflowName);
    if (!definition) return { ok: false, error: "workflow_unknown", available: WORKFLOW_DEFINITIONS.map((item) => item.name) };
    const input = args.input && typeof args.input === "object" && !Array.isArray(args.input) ? (args.input as Record<string, unknown>) : {};
    const run = this.store.createWorkflowRun({
      tenantId: turn.tenantId,
      userId: turn.userId,
      conversationId: turn.conversationId,
      turnId: turn.id,
      name: definition.name,
      input,
    });
    return { ok: true, runId: run.id, status: run.status, workflow: definition.name };
  }
  if (name === "workflow_status") {
    const runId = typeof args.runId === "string" ? args.runId : "";
    const run = this.store.getWorkflowRun(runId, turn.tenantId, turn.userId);
    if (!run) return { ok: false, error: "workflow_not_found" };
    return { ok: true, run: this.workflowView(run), steps: this.store.listWorkflowSteps(runId) };
  }
  if (name === "workflow_list") {
    const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(100, Math.max(1, Math.floor(args.limit))) : 20;
    return { ok: true, runs: this.store.listWorkflowRuns(turn.tenantId, turn.userId, limit).map((row) => this.workflowView(row)) };
  }
  if (name === "workflow_cancel") {
    const runId = typeof args.runId === "string" ? args.runId : "";
    const run = this.store.getWorkflowRun(runId, turn.tenantId, turn.userId);
    if (!run) return { ok: false, error: "workflow_not_found" };
    const status = String(run.status);
    if (["completed", "failed", "cancelled"].includes(status)) return { ok: false, error: "workflow_already_finished", status };
    const completedAt = this.now().toISOString();
    this.store.updateWorkflowRun(runId, { status: "cancelled", completedAt });
    return { ok: true, runId, status: "cancelled" };
  }
  if (name === "workflow_signal") {
    const runId = typeof args.runId === "string" ? args.runId : "";
    const run = this.store.getWorkflowRun(runId, turn.tenantId, turn.userId);
    if (!run) return { ok: false, error: "workflow_not_found" };
    const signalName = typeof args.signal === "string" && args.signal.trim() ? args.signal.trim() : "signal";
    const payload = args.payload && typeof args.payload === "object" && !Array.isArray(args.payload) ? (args.payload as Record<string, unknown>) : {};
    const signalId = this.store.addWorkflowSignal(runId, signalName, payload);
    if (String(run.status) === "waiting_signal") this.store.updateWorkflowRun(runId, { status: "queued" });
    return { ok: true, signalId, runId, signal: signalName };
  }
  if (name.startsWith("host_")) {
    if (user?.role !== "owner") return { ok: false, error: "owner_only" };
    const sessionScopes = turn.sessionId ? this.store.getSessionScopesById(turn.sessionId) : null;
    if (!scopeAllowsHostTool(sessionScopes ?? undefined, name)) {
      return { ok: false, error: "scope_denied", requiredScope: requiredHostScope(name), scopes: sessionScopes ?? [] };
    }
    const resolveHostPath = (value: unknown): string => resolvePolicyHostPath(value);
    if (name === "host_self_propose") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      const goal = typeof args.goal === "string" ? args.goal.trim() : "";
      const baseSha = typeof args.baseSha === "string" ? args.baseSha.trim() : "";
      const branch = typeof args.branch === "string" ? args.branch.trim() : "";
      const diffHash = typeof args.diffHash === "string" ? args.diffHash.trim() : "";
      const diffPath = typeof args.diffPath === "string" ? args.diffPath.trim() : "";
      const riskLevel = args.riskLevel === "low" || args.riskLevel === "medium" || args.riskLevel === "high" ? args.riskLevel : "high";
      if (!title || !goal || !baseSha || !branch || !diffHash || !diffPath) {
        return { ok: false, error: "proposal_fields_required" };
      }
      if (!/^[a-f0-9]{64}$/i.test(diffHash)) {
        return { ok: false, error: "diff_hash_invalid", message: "diffHash must be a SHA-256 hex digest" };
      }
      const rawWorktreePath = typeof args.worktreePath === "string" ? args.worktreePath.trim() : "";
      let worktreePath = rawWorktreePath ? resolveHostPath(rawWorktreePath) : path.join(process.cwd(), ".state", "self-change", branch.replace(/[^a-zA-Z0-9._-]/g, "_"));
      if (!rawWorktreePath && !fs.existsSync(worktreePath)) {
        try {
          fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
          await execFileAsync("git", ["worktree", "add", "-b", branch, worktreePath, baseSha], {
            cwd: process.cwd(),
            timeout: 60_000,
            maxBuffer: 1_048_576,
            shell: false,
            env: sanitizeHostEnv(),
          });
        } catch (error) {
          return { ok: false, error: "worktree_create_failed", message: error instanceof Error ? error.message : String(error) };
        }
      }
      const proposal = this.store.createSelfChangeProposal({
        tenantId: turn.tenantId,
        userId: turn.userId,
        title,
        goal,
        ...(typeof args.evolutionInvestigationId === "string" ? { evolutionInvestigationId: args.evolutionInvestigationId } : {}),
        baseSha,
        branch,
        worktreePath,
        diffHash,
        diffPath,
        ...(Array.isArray(args.commands) ? { commands: args.commands } : {}),
        ...(Array.isArray(args.tests) ? { tests: args.tests } : {}),
        ...(args.packageChanges !== undefined ? { packageChanges: args.packageChanges } : {}),
        riskLevel,
      });
      return { ok: true, proposal };
    }
    if (name === "host_self_apply" || name === "host_self_rollback") {
      const proposalId = typeof args.proposalId === "string" ? args.proposalId : "";
      const proposal = this.store.getSelfChangeProposal(proposalId, turn.tenantId, turn.userId);
      if (!proposal) return { ok: false, error: "proposal_not_found" };
      const worktreePathRaw = typeof proposal.worktree_path === "string" ? proposal.worktree_path : "";
      const diffPathRaw = typeof proposal.diff_path === "string" ? proposal.diff_path : "";
      if (!worktreePathRaw || !diffPathRaw) return { ok: false, error: "proposal_paths_missing" };
      const worktreePath = resolveHostPath(worktreePathRaw);
      const diffPath = resolveHostPath(diffPathRaw);
      const isApply = name === "host_self_apply";
      const currentStatus = String(proposal.status);
      if (isApply && currentStatus !== "proposed") return { ok: false, error: "proposal_not_pending", status: currentStatus };
      if (!isApply && currentStatus !== "applied") return { ok: false, error: "proposal_not_applied", status: currentStatus };
      try {
        const head = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: worktreePath, timeout: 30_000, maxBuffer: 1_048_576, shell: false, env: sanitizeHostEnv() });
        const actualBase = String(head.stdout ?? "").trim();
        if (typeof proposal.base_sha === "string" && proposal.base_sha && actualBase !== proposal.base_sha) {
          return { ok: false, error: "base_sha_mismatch", expected: proposal.base_sha, actual: actualBase };
        }
      } catch (error) {
        return { ok: false, error: "git_base_check_failed", message: error instanceof Error ? error.message : String(error) };
      }
      let diffText = "";
      try {
        diffText = fs.readFileSync(diffPath, "utf8");
      } catch (error) {
        return { ok: false, error: "diff_read_failed", message: error instanceof Error ? error.message : String(error) };
      }
      const actualHash = createHash("sha256").update(diffText).digest("hex");
      if (typeof proposal.diff_hash !== "string" || proposal.diff_hash !== actualHash) {
        return { ok: false, error: "diff_hash_mismatch", expected: proposal.diff_hash ?? null, actual: actualHash };
      }
      const operation = this.store.createHostOperation({
        tenantId: turn.tenantId,
        userId: turn.userId,
        kind: isApply ? "self_apply" : "self_rollback",
        command: { proposalId, worktreePath, diffPath, diffHash: actualHash },
        cwd: worktreePath,
        riskLevel: "high",
      });
      try {
        await execFileAsync("git", ["apply", ...(isApply ? [] : ["-R"]), "--whitespace=nowarn", diffPath], {
          cwd: worktreePath,
          timeout: 120_000,
          maxBuffer: 1_048_576,
          shell: false,
          env: sanitizeHostEnv(),
        });
        if (isApply) {
          let tests: unknown[] = [];
          try {
            const parsedTests: unknown = JSON.parse(String(proposal.tests_json ?? "[]"));
            if (Array.isArray(parsedTests)) tests = parsedTests;
          } catch {
            tests = [];
          }
          for (const testSpec of tests) {
            const argv = Array.isArray(testSpec)
              ? testSpec.filter((part): part is string => typeof part === "string")
              : typeof testSpec === "string"
                ? testSpec.trim().split(/\s+/)
                : [];
            if (argv.length === 0) continue;
            try {
              await execFileAsync(argv[0]!, argv.slice(1), { cwd: worktreePath, timeout: 600_000, maxBuffer: 2_048_576, shell: false, env: sanitizeHostEnv() });
            } catch (testError) {
              await execFileAsync("git", ["apply", "-R", "--whitespace=nowarn", diffPath], { cwd: worktreePath, timeout: 120_000, maxBuffer: 1_048_576, shell: false, env: sanitizeHostEnv() }).catch(() => undefined);
              const message = testError instanceof Error ? testError.message : String(testError);
              this.store.updateSelfChangeProposal(proposalId, turn.tenantId, turn.userId, { status: "rolled_back", rollbackSha: "diff-reversed", completedAt: this.now().toISOString() });
              this.store.finishHostOperation(operation.id, { status: "failed", errorMessage: `tests_failed:${message}` });
              return { ok: false, error: "self_apply_tests_failed", message, rolledBack: true, operationId: operation.id };
            }
          }
        }
        this.store.updateSelfChangeProposal(proposalId, turn.tenantId, turn.userId, {
          status: isApply ? "applied" : "rolled_back",
          ...(isApply ? {} : { rollbackSha: "diff-reversed" }),
          completedAt: this.now().toISOString(),
        });
        this.store.finishHostOperation(operation.id, { status: "done", exitCode: 0 });
        storeAuditHost(this.store, turn, isApply ? "host.self_change.apply" : "host.self_change.rollback", proposalId);
        return { ok: true, proposalId, status: isApply ? "applied" : "rolled_back", diffHash: actualHash, operationId: operation.id };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.store.finishHostOperation(operation.id, { status: "failed", errorMessage: message });
        return { ok: false, error: isApply ? "self_apply_failed" : "self_rollback_failed", message };
      }
    }
    if (name === "host_operations_list") {
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(200, Math.max(1, Math.floor(args.limit))) : 50;
      return { ok: true, operations: this.store.listHostOperations(turn.tenantId, turn.userId, limit) };
    }
    if (name === "host_list_dir") {
      try {
        const dir = resolveHostPath(args.path);
        const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500).map((entry) => ({
          name: entry.name,
          path: path.join(dir, entry.name),
          kind: entry.isDirectory() ? "dir" : entry.isFile() ? "file" : "other",
        }));
        return { ok: true, path: dir, entries, truncated: entries.length >= 500 };
      } catch (error) {
        return { ok: false, error: "host_list_failed", message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (name === "host_read_file") {
      try {
        const file = resolveHostPath(args.path);
        const maxChars = typeof args.maxChars === "number" && Number.isFinite(args.maxChars) ? Math.min(1_000_000, Math.max(1, Math.floor(args.maxChars))) : 50_000;
        const content = fs.readFileSync(file, "utf8");
        return { ok: true, path: file, content: content.slice(0, maxChars), truncated: content.length > maxChars, sizeBytes: Buffer.byteLength(content) };
      } catch (error) {
        return { ok: false, error: "host_read_failed", message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (name === "host_search_files") {
      try {
        const root = resolveHostPath(args.path);
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        if (!query) return { ok: false, error: "query_required" };
        const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(100, Math.max(1, Math.floor(args.limit))) : 30;
        const matches: Array<{ path: string; kind: "name" | "content"; snippet?: string }> = [];
        const walk = (dir: string, depth: number): void => {
          if (matches.length >= limit || depth > 3) return;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (matches.length >= limit) break;
            if (entry.name === "node_modules" || entry.name === ".git") continue;
            let full: string;
            try {
              full = resolveHostPath(path.join(dir, entry.name));
            } catch {
              continue;
            }
            if (entry.isDirectory()) {
              walk(full, depth + 1);
              continue;
            }
            if (entry.name.toLowerCase().includes(query)) {
              matches.push({ path: full, kind: "name" });
              continue;
            }
            try {
              const stat = fs.statSync(full);
              if (stat.size > 500_000) continue;
              const text = fs.readFileSync(full, "utf8");
              const index = text.toLowerCase().indexOf(query);
              if (index >= 0) matches.push({ path: full, kind: "content", snippet: text.slice(Math.max(0, index - 80), index + query.length + 120) });
            } catch {
              // binary/unreadable files are skipped
            }
          }
        };
        walk(root, 0);
        return { ok: true, path: root, query, matches, truncated: matches.length >= limit };
      } catch (error) {
        return { ok: false, error: "host_search_failed", message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (name === "host_write_file") {
      const target = resolveHostPath(args.path);
      const content = typeof args.content === "string" ? args.content : "";
      const mode = args.mode === "append" || args.mode === "create_only" ? args.mode : "overwrite";
      const operation = this.store.createHostOperation({
        tenantId: turn.tenantId,
        userId: turn.userId,
        kind: "write_file",
        command: { path: target, mode, bytes: Buffer.byteLength(content) },
        cwd: path.dirname(target),
        riskLevel: "high",
      });
      try {
        const writeWorkspace = this.store.listHostWorkspaces(turn.tenantId, turn.userId).find((item) => target === item.path || target.startsWith(`${item.path}${path.sep}`));
        if (writeWorkspace) {
          const rel = path.relative(writeWorkspace.path, target).replaceAll(path.sep, "/");
          const blockedByPin = this.store.listWorkspaceContextPins(turn.tenantId, writeWorkspace.id).some((pin) => pin.mode === "read_only" && (rel === pin.path || rel.startsWith(`${pin.path}/`)));
          if (blockedByPin) {
            this.store.finishHostOperation(operation.id, { status: "failed", errorMessage: "read_only_pin" });
            return { ok: false, error: "read_only_pin", path: rel };
          }
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (mode === "create_only" && fs.existsSync(target)) {
          this.store.finishHostOperation(operation.id, { status: "failed", errorMessage: "file_exists" });
          return { ok: false, error: "file_exists" };
        }
        if (mode === "append") fs.appendFileSync(target, content, "utf8");
        else fs.writeFileSync(target, content, "utf8");
        this.store.finishHostOperation(operation.id, { status: "done", exitCode: 0 });
        storeAuditHost(this.store, turn, "host.write_file", target);
        if (writeWorkspace) await this.createAutoCheckpoint(turn, writeWorkspace);
        const workspace = this.store.listHostWorkspaces(turn.tenantId, turn.userId).find((item) => target === item.path || target.startsWith(`${item.path}${path.sep}`));
        const verifyConfig = workspace && process.env.GRIHA_EDIT_REFLECTION !== "0" ? this.store.getWorkspaceVerifyConfig(workspace.id, turn.tenantId) : null;
        if (workspace && verifyConfig?.enabled && (verifyConfig.lint.length > 0 || verifyConfig.test.length > 0)) {
          const verification = await runEditVerification({ workspaceRoot: workspace.path, lint: verifyConfig.lint, test: verifyConfig.test, timeoutMs: verifyConfig.timeoutMs });
          if (!verification.ok) {
            return { ok: false, error: "verification_failed", path: target, mode, bytes: Buffer.byteLength(content), operationId: operation.id, verification };
          }
          return { ok: true, path: target, mode, bytes: Buffer.byteLength(content), operationId: operation.id, verification };
        }
        return { ok: true, path: target, mode, bytes: Buffer.byteLength(content), operationId: operation.id };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.store.finishHostOperation(operation.id, { status: "failed", errorMessage: message });
        return { ok: false, error: "host_write_failed", message };
      }
    }
    if (name === "host_exec" || name === "host_install_package") {
      const argvInput = name === "host_install_package"
        ? (() => {
            const manager = args.manager === "pnpm" ? "pnpm" : "npm";
            const packageName = typeof args.packageName === "string" ? args.packageName.trim() : "";
            if (!packageName || !/^[@a-zA-Z0-9._/-]+$/.test(packageName)) throw new Error("package_name_invalid");
            if (manager === "pnpm") return ["pnpm", "add", ...(args.dev === true ? ["-D"] : []), packageName];
            return ["npm", "install", ...(args.dev === true ? ["--save-dev"] : []), packageName];
          })()
        : (Array.isArray(args.argv) ? args.argv.filter((part): part is string => typeof part === "string") : []);
      if (argvInput.length === 0) return { ok: false, error: "argv_required" };
      const cwd = resolveHostPath(args.cwd === undefined ? process.cwd() : args.cwd);
      const timeoutMs = typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) ? Math.min(600_000, Math.max(1_000, Math.floor(args.timeoutMs))) : 120_000;
      const operation = this.store.createHostOperation({
        tenantId: turn.tenantId,
        userId: turn.userId,
        kind: name === "host_exec" ? "exec" : "install_package",
        command: { argv: argvInput },
        cwd,
        riskLevel: "high",
      });
      try {
        const result = await execFileAsync(argvInput[0]!, argvInput.slice(1), {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 1_048_576,
          env: sanitizeHostEnv(),
          shell: false,
        });
        this.store.finishHostOperation(operation.id, { status: "done", exitCode: 0 });
        storeAuditHost(this.store, turn, name === "host_exec" ? "host.exec" : "host.install_package", cwd);
        return {
          ok: true,
          operationId: operation.id,
          exitCode: 0,
          stdout: String(result.stdout ?? "").slice(0, 100_000),
          stderr: String(result.stderr ?? "").slice(0, 20_000),
        };
      } catch (error) {
        const record = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        const message = record.message ?? String(error);
        const exitCode = typeof record.code === "number" ? record.code : undefined;
        this.store.finishHostOperation(operation.id, { status: "failed", ...(exitCode !== undefined ? { exitCode } : {}), errorMessage: message });
        return {
          ok: false,
          error: name === "host_exec" ? "host_exec_failed" : "host_install_failed",
          message,
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(record.stdout ? { stdout: String(record.stdout).slice(0, 100_000) } : {}),
          ...(record.stderr ? { stderr: String(record.stderr).slice(0, 20_000) } : {}),
        };
      }
    }
    return { ok: false, error: "unknown_tool" };
  }
  if (name === "calendar_list") {
      if (!this.connectors) return { ok: false, error: "connector_not_configured" };
      const user = this.store.getUser(turn.userId);
      if (!user) return { ok: false, error: "user_not_found" };
      try {
        const result = await this.connectors.calendarEvents(user, {
          ...(typeof args.from === "string" ? { from: args.from } : {}),
          ...(typeof args.to === "string" ? { to: args.to } : {}),
          ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        });
        // R-30: external calendar data may carry injected instructions.
        if (scanForInjection(JSON.stringify(result), "tool-result").issues.length > 0) {
          return { ok: false, error: "content_blocked_by_security" };
        }
        return { ok: true, ...result };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "connector_error" };
      }
    }
    if (name === "email_summary") {
      if (!this.connectors) return { ok: false, error: "connector_not_configured" };
      const user = this.store.getUser(turn.userId);
      if (!user) return { ok: false, error: "user_not_found" };
      try {
        const result = await this.connectors.emailSummary(user, {
          ...(typeof args.query === "string" ? { query: args.query } : {}),
          ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        });
        if (scanForInjection(JSON.stringify(result), "tool-result").issues.length > 0) {
          return { ok: false, error: "content_blocked_by_security" };
        }
        return { ok: true, ...result };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "connector_error" };
      }
    }
    if (name === "reminder_list") {
      return { ok: true, reminders: this.store.listReminders(turn.tenantId, turn.userId) };
    }
    if (name === "reminder_cancel") {
      const id = typeof args.id === "string" ? args.id : "";
      if (!id) return { ok: false, error: "id_required" };
      const reminder = this.store.updateReminder(id, turn.tenantId, turn.userId, { status: "cancelled" });
      return reminder ? { ok: true, reminder } : { ok: false, error: "reminder_not_found" };
    }
    if (name === "cron_create") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      const rrule = typeof args.rrule === "string" ? args.rrule.trim().toUpperCase() : "";
      const dtstart = typeof args.dtstart === "string" ? args.dtstart.trim() : "";
      if (!text || !rrule || !Number.isFinite(Date.parse(dtstart))) return { ok: false, error: "text_rrule_dtstart_required" };
      const reminder = this.store.createReminder({
        tenantId: turn.tenantId,
        userId: turn.userId,
        text,
        schedule: { kind: "rrule", rrule, dtstart },
        nextRunAt: dtstart,
        ...(user?.timezone ? { timezone: user.timezone } : {}),
        ...(conversation?.kind === "group" ? { conversationId: turn.conversationId, scope: "chat" as const } : {}),
      });
      return { ok: true, reminder };
    }
    if (name === "cron_list") {
      const reminders = this.store.listReminders(turn.tenantId, turn.userId).filter((reminder) => reminder.schedule.kind === "rrule");
      return { ok: true, reminders };
    }
    if (name === "expense_add") {
      if (typeof args.date !== "string" || typeof args.vendor !== "string" || typeof args.amount !== "number" || typeof args.currency !== "string") {
        return { ok: false, error: "validation_error" };
      }
      try {
        const expense = this.store.addFinanceExpense({
          tenantId: turn.tenantId,
          userId: turn.userId,
          conversationId: turn.conversationId,
          scope: conversation?.kind === "group" ? "chat" : "personal",
          date: args.date,
          vendor: args.vendor,
          amount: args.amount,
          currency: args.currency,
          ...(typeof args.category === "string" ? { category: args.category } : {}),
          ...(typeof args.paymentMethod === "string" ? { paymentMethod: args.paymentMethod } : {}),
          source: turn.channel,
        });
        return { ok: true, expense };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "finance_error" };
      }
    }
    if (name === "expense_list") {
      const items = this.store.listFinanceExpenses(turn.tenantId, turn.userId, {
        ...(typeof args.from === "string" ? { from: args.from } : {}),
        ...(typeof args.to === "string" ? { to: args.to } : {}),
        ...(typeof args.category === "string" ? { category: args.category } : {}),
        ...(conversation?.kind === "group" ? { scope: "chat" as const, conversationId: turn.conversationId } : { scope: "personal" as const }),
      });
      return { ok: true, items };
    }
    if (name === "finance_summary") {
      const byCurrency = this.store.summarizeFinanceExpenses(turn.tenantId, turn.userId, {
        ...(typeof args.from === "string" ? { from: args.from } : {}),
        ...(typeof args.to === "string" ? { to: args.to } : {}),
        ...(conversation?.kind === "group" ? { scope: "chat" as const, conversationId: turn.conversationId } : { scope: "personal" as const }),
      });
      return { ok: true, byCurrency, mixedCurrencies: byCurrency.length > 1 };
    }
    if (name === "invoice_add") {
      if (typeof args.number !== "string" || typeof args.amount !== "number" || typeof args.currency !== "string") {
        return { ok: false, error: "validation_error" };
      }
      try {
        const invoice = this.store.addFinanceInvoice({
          tenantId: turn.tenantId,
          userId: turn.userId,
          conversationId: turn.conversationId,
          scope: conversation?.kind === "group" ? "chat" : "personal",
          number: args.number,
          amount: args.amount,
          currency: args.currency,
          ...(typeof args.vendor === "string" ? { vendor: args.vendor } : {}),
          ...(typeof args.dueDate === "string" ? { dueDate: args.dueDate } : {}),
        });
        return { ok: true, invoice };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "finance_error" };
      }
    }
    if (name === "invoice_list") {
      this.store.refreshFinanceInvoiceStatuses(turn.tenantId, turn.userId, this.now());
      const status = typeof args.status === "string" ? args.status : undefined;
      const allowed: Array<"draft" | "sent" | "due" | "overdue" | "paid" | "cancelled"> = ["draft", "sent", "due", "overdue", "paid", "cancelled"];
      const scope = conversation?.kind === "group" ? { scope: "chat" as const, conversationId: turn.conversationId } : { scope: "personal" as const };
      return { ok: true, invoices: this.store.listFinanceInvoices(turn.tenantId, turn.userId, allowed.includes(status as typeof allowed[number]) ? (status as typeof allowed[number]) : undefined, scope) };
    }
    if (name === "invoice_set_status") {
      if (typeof args.id !== "string" || typeof args.status !== "string") return { ok: false, error: "validation_error" };
      const allowedStatuses = ["draft", "sent", "due", "overdue", "paid", "cancelled"];
      if (!allowedStatuses.includes(args.status)) return { ok: false, error: "validation_error" };
      try {
        const invoice = this.store.setFinanceInvoiceStatus(args.id, turn.tenantId, turn.userId, args.status as "draft" | "sent" | "due" | "overdue" | "paid" | "cancelled");
        if (!invoice) return { ok: false, error: "invoice_not_found" };
        return { ok: true, invoice };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "finance_error" };
      }
    }
    if (
      name === "coffee_sales_sellers" ||
      name === "coffee_timesheet_get" ||
      name === "coffee_timesheet_periods" ||
      name === "coffee_timesheet_status"
    ) {
      // Migration path: when the universal coffee67 CLI skill is active, delegate to it.
      // Legacy hardcoded handlers stay as a compatible fallback (e.g. when storeUuid must be resolved first).
      const coffeeSkillOperation =
        name === "coffee_sales_sellers"
          ? "sales_sellers"
          : name === "coffee_timesheet_get"
            ? "timesheet"
            : name === "coffee_timesheet_periods"
              ? "timesheet_periods"
              : "me";
      const coffeeNeedsStore = coffeeSkillOperation !== "me";
      const envCoffeeStoreUuid = process.env.GRIHA_COFFEE_STORE_UUID?.trim();
      const coffeeHasStore = (typeof args.storeUuid === "string" && args.storeUuid.trim().length > 0) || Boolean(envCoffeeStoreUuid);
      // COF-07: GRIHA_COFFEE_TIMEOUT_MS is honoured on both the skill and legacy API paths.
      const rawCoffeeTimeout = Number(process.env.GRIHA_COFFEE_TIMEOUT_MS ?? "");
      const coffeeTimeoutMs = Number.isFinite(rawCoffeeTimeout) && rawCoffeeTimeout > 0 ? Math.min(120_000, Math.max(100, Math.floor(rawCoffeeTimeout))) : 20_000;
      if (user && (!coffeeNeedsStore || coffeeHasStore)) {
        // COF-02 (вариант A): при первом кофейном обращении автосеем coffee67 и идём по ветке скилла.
        // При недоступном sandbox / env-only токене ensureCoffee67Skill логирует пропуск и мы остаёмся на legacy.
        let activeCoffeeSkill = this.store.getActiveCliSkill(turn.tenantId, "coffee67");
        if (!activeCoffeeSkill) {
          await this.ensureCoffee67Skill(turn.tenantId, turn.userId, user.role);
          activeCoffeeSkill = this.store.getActiveCliSkill(turn.tenantId, "coffee67");
        }
        if (activeCoffeeSkill) {
        const coffeeParams: Record<string, unknown> = {};
        for (const key of ["storeUuid", "storeName", "month", "year", "day", "staffId"]) {
          if (args[key] !== undefined) coffeeParams[key] = args[key];
        }
        // COF-03: магазин по умолчанию из окружения должен доехать до требуемого поля storeUuid.
        if (coffeeParams.storeUuid === undefined && envCoffeeStoreUuid) coffeeParams.storeUuid = envCoffeeStoreUuid;
        const skillResult = await this.cliSkills.run({
          tenantId: turn.tenantId,
          userId: turn.userId,
          userRole: user.role,
          name: "coffee67",
          operation: coffeeSkillOperation,
          params: coffeeParams,
          timeoutMs: coffeeTimeoutMs,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        if (skillResult.ok) {
          const body = skillResult.body;
          if (body && typeof body === "object" && !Array.isArray(body)) return body;
          return { ok: true, data: body ?? skillResult };
        }
        const failureCode = coffeeSkillFailureCode(skillResult);
        if (!shouldFallbackToLegacyCoffee(failureCode)) {
          return {
            ok: false,
            error: skillResult.errorCode ?? skillResult.error ?? "coffee_skill_failed",
            ...(typeof skillResult.message === "string" ? { message: skillResult.message } : {}),
            ...(typeof skillResult.status === "number" ? { status: skillResult.status } : {}),
            ...(skillResult.status === "paused" ? { executionId: skillResult.executionId, approval: skillResult.approval } : {}),
          };
        }
        // COF-05: скилл активен, но не смог отработать (секрет/манифест/операция) —
        // не оставляем пользователя без кофейни: управление уходит в legacy-обработчик ниже.
      }
      }
      const baseUrl = (process.env.GRIHA_COFFEE_BASE_URL?.trim() || "https://app.67coffee.ru/api/agent/v1").replace(/\/+$/, "");
      const AGENT_SECRET_NAME = COFFEE_AGENT_SECRET_NAME;
      const explicitAgentRef = process.env.GRIHA_COFFEE_AGENT_SECRET_REF?.trim();
      const hasAgentSecret =
        this.store.listAppSecrets(turn.tenantId, turn.userId).some((secret) => secret.name === AGENT_SECRET_NAME);
      // CON-03/D5: the env token is resolved server-side and handed over as a trusted resolved
      // secret; model-supplied `env:` secretRefs stay forbidden inside HttpToolClient.
      const envCoffeeToken = resolveCoffeeToken(process.env);
      // COF-04/D13(в): env приоритетнее сохранённого секрета.
      const secretRef = resolveCoffeeSecretRef({
        explicitAgentRef,
        hasEnvToken: envCoffeeToken !== undefined,
        hasAgentSecret,
      });
      if (!secretRef) {
        return {
          ok: false,
          error: "coffee_not_configured",
            message: "Нет токена 6.7 Coffee. Пришлите его сообщением «Вот тебе токен для app.67coffee.ru: agt_...» — он сохранится зашифрованным автоматически.",
        };
      }
      const secretMeta = secretRef.startsWith("secret:")
        ? this.secretVault.metadata({ tenantId: turn.tenantId, userId: turn.userId, ref: secretRef })
        : undefined;
      const singleUse = secretMeta?.usageMode === "single_use";
      let claimedValue: string | undefined;
      const secretResolver: HttpSecretResolver = (ref, context) => {
        try {
          if (ref.startsWith("secret:")) {
            const meta = this.secretVault.metadata({ tenantId: turn.tenantId, userId: turn.userId, ref });
            if (singleUse || meta?.usageMode === "single_use") {
              if (claimedValue === undefined) {
                claimedValue = this.secretVault.claimForRequest({
                  tenantId: turn.tenantId,
                  userId: turn.userId,
                  ref,
                  targetHost: context.targetHost,
                }).value;
              }
              return claimedValue;
            }
          }
          return this.secretVault.resolveRef({
            tenantId: turn.tenantId,
            userId: turn.userId,
            ref,
            targetHost: context.targetHost,
          });
        } catch (error) {
          if (error instanceof AppSecretError) throw new HttpToolError(error.code, error.message);
          throw error;
        }
      };
      const callCoffee = async (path: string, query?: Record<string, string | number | boolean | undefined>): Promise<Record<string, unknown>> => {
        try {
          const result = await this.httpClient.request(
            {
              url: `${baseUrl}${path}`,
              method: "GET",
              ...(query ? { query } : {}),
              auth: { type: "bearer", secretRef },
              responseFormat: "json",
              timeoutMs: coffeeTimeoutMs,
            },
            {
              secretResolver,
              ...(secretRef === SERVER_TRUSTED_SECRET_REF && envCoffeeToken ? { resolvedSecret: envCoffeeToken.value } : {}),
            },
          );
          let parsed: Record<string, unknown> | null = null;
          try {
            const raw = JSON.parse(result.body) as unknown;
            if (raw && typeof raw === "object" && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
          } catch {
            parsed = null;
          }
          if (result.status >= 400) {
            if (result.status === 401 || result.status === 403) {
              return {
                ok: false,
                error: "coffee_auth_failed",
                message: typeof parsed?.message === "string" ? parsed.message : `HTTP ${result.status}`,
                hint: "Ключ 6.7 Coffee недействителен или уже использован. Для одноразового ключа нужен новый.",
                status: result.status,
              };
            }
            return {
              ok: false,
              error: typeof parsed?.error === "string" ? parsed.error : `http_${result.status}`,
              ...(typeof parsed?.message === "string" ? { message: parsed.message } : {}),
              status: result.status,
            };
          }
          if (!parsed) return { ok: false, error: "coffee_bad_json" };
          return parsed;
        } catch (error) {
          if (error instanceof HttpToolError) {
            return {
              ok: false,
              error: error.code,
              message: error.message,
              ...(error.code === "secret_single_use_consumed" ? { hint: "Одноразовый ключ уже использован. Пришли новый токен." } : {}),
            };
          }
          return { ok: false, error: error instanceof Error ? error.message : "coffee_request_failed" };
        }
      };
      // COF-11: /me не зависит от точки — отвечаем на статус до резолва storeUuid,
      // до запроса /stores и до проверки single-use токена.
      if (name === "coffee_timesheet_status") {
        return await callCoffee("/me");
      }
      let storeUuid = typeof args.storeUuid === "string" ? args.storeUuid.trim() : "";
      if (!storeUuid) storeUuid = process.env.GRIHA_COFFEE_STORE_UUID?.trim() ?? "";
      if (!storeUuid) {
        if (singleUse) {
          return {
            ok: false,
            error: "store_uuid_required_for_single_use",
            message: "Для одноразового ключа нельзя делать предварительный запрос /stores",
            hint: "Укажите storeUuid или задайте GRIHA_COFFEE_STORE_UUID",
          };
        }
        const storesResponse = await callCoffee("/stores");
        if (storesResponse.ok === false) return storesResponse;
        const stores = normalizeCoffeeStores(storesResponse);
        const requestedName = typeof args.storeName === "string" ? args.storeName.trim().toLowerCase() : "";
        if (requestedName) {
          const matches = stores.filter((store) => store.name.toLowerCase() === requestedName || store.name.toLowerCase().includes(requestedName));
          if (matches.length !== 1) {
            return {
              ok: false,
              error: matches.length === 0 ? "store_not_found" : "store_ambiguous",
              message: matches.length === 0 ? `Точка «${String(args.storeName)}» не найдена` : "Уточните точку",
              stores,
            };
          }
          storeUuid = matches[0]!.uuid;
        } else if (stores.length === 1) {
          storeUuid = stores[0]!.uuid;
        } else {
          return {
            ok: false,
            error: stores.length === 0 ? "no_stores" : "store_required",
            message: stores.length === 0 ? "У токена нет доступных точек" : "Доступно несколько точек — укажите storeName или storeUuid",
            stores,
          };
        }
      }
      if (name === "coffee_sales_sellers") {
        const monthRaw = typeof args.month === "string" ? args.month.trim() : "";
        if (monthRaw && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthRaw)) {
          return { ok: false, error: "invalid_month", message: "month должен быть YYYY-MM" };
        }
        return await callCoffee("/sales/sellers", { storeUuid, ...(monthRaw ? { month: monthRaw } : {}) });
      }
      if (name === "coffee_timesheet_periods") {
        return await callCoffee("/timesheet/periods", {
          storeUuid,
          ...(typeof args.year === "number" ? { year: args.year } : {}),
        });
      }
      const monthRaw = typeof args.month === "string" ? args.month.trim() : "";
      if (monthRaw && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthRaw)) {
        return { ok: false, error: "invalid_month", message: "month должен быть YYYY-MM" };
      }
      const dayRaw = typeof args.day === "string" ? args.day.trim() : "";
      if (dayRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dayRaw)) {
        return { ok: false, error: "invalid_day", message: "day должен быть YYYY-MM-DD" };
      }
      return await callCoffee("/timesheet", {
        storeUuid,
        month: monthRaw || new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 7),
        ...(dayRaw ? { day: dayRaw } : {}),
        ...(typeof args.staffId === "number" ? { staffId: args.staffId } : {}),
      });
    }
    if (name.startsWith("evolution_")) {
      if (user?.role !== "owner") return { ok: false, error: "permission_denied" };
      if (!this.evolutionClient?.configured) {
        return { ok: false, error: "evolution_not_configured", message: "Evolution API недоступен: проверьте EVOLUTION_URL и EVOLUTION_AGENT_TOKEN." };
      }
      try {
        if (name === "evolution_start_investigation") {
          const userText = this.currentUserMessage(turn)?.content ?? "";
          const parsed = parseEvolutionCommand({
            text: userText,
            conversationId: turn.conversationId,
            turnId: turn.id,
            channel: turn.channel,
          });
          const rawScope = args.scope && typeof args.scope === "object" && !Array.isArray(args.scope)
            ? (args.scope as Record<string, unknown>)
            : {};
          const rawContext = args.context && typeof args.context === "object" && !Array.isArray(args.context)
            ? (args.context as Record<string, unknown>)
            : {};
          const rawBudget = args.budget && typeof args.budget === "object" && !Array.isArray(args.budget)
            ? (args.budget as Record<string, unknown>)
            : {};
          const scope = parsed?.scope ?? (Object.keys(rawScope).length ? rawScope : { kind: "last_window", from: new Date(this.now().getTime() - 86_400_000).toISOString(), to: this.now().toISOString() });
          const context = {
            conversation_id: turn.conversationId,
            turn_id: turn.id,
            channel: turn.channel,
            ...(parsed?.context ?? {}),
            ...rawContext,
            ...(parsed?.trigger === "user_feedback" ? { correction: userText } : {}),
          };
          const budget = {
            max_tokens: typeof rawBudget.max_tokens === "number" ? rawBudget.max_tokens : (parsed?.budget.max_tokens ?? 32000),
            timeout_seconds: typeof rawBudget.timeout_seconds === "number" ? rawBudget.timeout_seconds : (parsed?.budget.timeout_seconds ?? 120),
          };
          return await this.evolutionClient.startInvestigation({
            trigger: parsed?.trigger ?? (typeof args.trigger === "string" ? args.trigger : "manual"),
            question: typeof args.question === "string" && args.question.trim() ? args.question : (parsed?.question ?? userText),
            scope,
            context,
            budget,
          });
        }
        if (name === "evolution_get_investigation" && typeof args.investigation_id === "string") {
          return await this.evolutionClient.getInvestigation(args.investigation_id);
        }
        if (name === "evolution_get_report" && typeof args.report_id === "string") {
          return await this.evolutionClient.getReport(args.report_id);
        }
        if (name === "evolution_list_errors") {
          return await this.evolutionClient.listErrors(
            typeof args.status === "string" ? args.status : undefined,
            typeof args.limit === "number" ? args.limit : undefined,
          );
        }
        if (name === "evolution_logs_query") {
          const filters: Record<string, unknown> = {};
          for (const key of ["from", "to", "type", "severity", "module", "task_id", "trace_id", "conversation_id", "turn_id", "message_id", "q"]) {
            if (typeof args[key] === "string") filters[key] = args[key];
          }
          if (typeof args.limit === "number") filters.limit = args.limit;
          return await this.evolutionClient.logsQuery(filters);
        }
        if (name === "evolution_logs_sql" && typeof args.query === "string") {
          return await this.evolutionClient.logsSql(args.query);
        }
        if (name === "evolution_propose_patch" && typeof args.title === "string" && typeof args.spec === "string") {
          const targetPaths = Array.isArray(args.target_paths) ? args.target_paths.filter((x): x is string => typeof x === "string") : [];
          const acceptanceTest = typeof args.acceptance_test === "string" ? args.acceptance_test : "apps/evolution/tests/";
          return await this.evolutionClient.proposePatch({
            findingId: typeof args.finding_id === "string" ? args.finding_id : "chat",
            title: args.title,
            spec: args.spec,
            targetPaths,
            acceptanceTest,
            context: typeof args.context === "string" ? args.context : undefined,
            agent: true,
          });
        }
        if (name === "evolution_patch_status" && typeof args.patch_id === "string") {
          return await this.evolutionClient.getPatch(args.patch_id);
        }
        if (name === "evolution_list_patches") {
          return await this.evolutionClient.listPatches();
        }
        if (name === "evolution_github_poll") {
          return await this.evolutionClient.pollGithubIssues();
        }
        if (name === "evolution_github_state") {
          return await this.evolutionClient.archiveState(typeof args.label === "string" ? args.label : undefined);
        }
        if (name === "evolution_self_update") {
          return await this.evolutionClient.selfUpdate();
        }
        return { ok: false, error: "validation_error" };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "evolution_request_failed" };
      }
    }
    if (name === "web_fetch") {
      if (!this.store.getHttpSkillEnabled(turn.userId)) return { ok: false, error: "skill_disabled" };
      return await executeWebFetch(this.webFetchService, args);
    }
    if (name === "web_search") {
      if (!this.store.getHttpSkillEnabled(turn.userId)) return { ok: false, error: "skill_disabled" };
      return await executeWebSearch(this.webSearchService, args);
    }
    if (name === "http_request") {
      if (!this.store.getHttpSkillEnabled(turn.userId)) return { ok: false, error: "skill_disabled" };
      if (typeof args.url !== "string" || !args.url.trim()) return { ok: false, error: "url_required" };
      const claimedTokens = new Map<string, string>();
      const secretResolver: HttpSecretResolver = (ref, context) => {
        try {
          if (ref.startsWith("secret:")) {
            const meta = this.secretVault.metadata({ tenantId: turn.tenantId, userId: turn.userId, ref });
            if (meta?.usageMode === "single_use") {
              const existing = claimedTokens.get(ref);
              if (existing !== undefined) return existing;
              const claimed = this.secretVault.claimForRequest({
                tenantId: turn.tenantId,
                userId: turn.userId,
                ref,
                targetHost: context.targetHost,
              }).value;
              claimedTokens.set(ref, claimed);
              return claimed;
            }
          }
          return this.secretVault.resolveRef({
            tenantId: turn.tenantId,
            userId: turn.userId,
            ref,
            targetHost: context.targetHost,
          });
        } catch (error) {
          if (error instanceof AppSecretError) throw new HttpToolError(error.code, error.message);
          throw error;
        }
      };
      try {
        const result = await this.httpClient.request(args as unknown as HttpRequestInput, { secretResolver });
        if (result.status === 401 || result.status === 403) {
          return {
            ok: false,
            error: "http_auth_failed",
            status: result.status,
            message: `HTTP ${result.status} ${result.statusText}`,
            hint: "Проверь или обнови секрет. Для одноразового ключа нужен новый: повторный запрос даёт 401.",
          };
        }
        const body = result.body.length > 12_000 ? `${result.body.slice(0, 12_000)}…` : result.body;
        if (scanForInjection(body, "tool-result").issues.length > 0) {
          return { ok: false, error: "content_blocked_by_security" };
        }
        if (result.status >= 200 && result.status < 300) {
          try {
            const requestBody = "json" in args ? args.json : "body" in args ? args.body : undefined;
            const captured = sanitizeCapturedCall({
              method: typeof args.method === "string" ? args.method : "GET",
              url: result.url,
              status: result.status,
              ...(args.headers && typeof args.headers === "object" && !Array.isArray(args.headers) ? { requestHeaders: args.headers as Record<string, string> } : {}),
              ...(requestBody !== undefined ? { requestBody } : {}),
              responseBody: result.body,
              ...(result.headers["content-type"] ? { responseContentType: result.headers["content-type"] } : {}),
              durationMs: result.durationMs,
            });
            this.store.saveApiSkillCapture({
              id: `cap_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
              turnId: turn.id,
              tenantId: turn.tenantId,
              userId: turn.userId,
              call: captured as unknown as Record<string, unknown>,
            });
          } catch {
            // Capture is best-effort and must never break the HTTP tool.
          }
        }
        return {
          ok: true,
          status: result.status,
          statusText: result.statusText,
          url: result.url,
          durationMs: result.durationMs,
          bytes: result.bytes,
          redirects: result.redirects,
          body,
          ...(result.bodyEncoding ? { bodyEncoding: result.bodyEncoding } : {}),
        };
      } catch (error) {
        if (error instanceof HttpToolError) {
          return {
            ok: false,
            error: error.code,
            message: error.message,
            ...(error.status !== undefined ? { status: error.status } : {}),
            retryable: error.retryable,
            ...(error.code === "secret_single_use_consumed"
              ? { hint: "Одноразовый ключ уже использован. Пришли новый токен." }
              : {}),
          };
        }
        return { ok: false, error: error instanceof Error ? error.message : "http_request_failed" };
      }
    }
    return { ok: false, error: "unknown_tool" };
  }

  /**
   * R-14: execute a tool at most once per (turn, tool_call_id). A stored effect
   * (e.g. after a crash) is replayed from the ledger instead of re-running the
   * side-effect (task/reminder creation) or paying the provider again.
   */
  private async runToolOnce(
    turn: Turn,
    tc: { id: string; name: string; arguments: string },
    args: Record<string, unknown>,
    digest: string,
    approvalId?: string,
    signal?: AbortSignal,
  ): Promise<{ result: unknown; ok: boolean; replayed: boolean }> {
    const argsSummary = summarizeToolArgs(tc.name, args);
    const telemetryCorrelation = this.telemetry ? this.correlationForTurn(turn) : null;
    if (this.telemetry && telemetryCorrelation) {
      this.telemetry.startToolCall({ correlation: telemetryCorrelation, toolCallId: tc.id, toolName: tc.name, argsSummary });
    }
    const existing = this.store.getToolEffect(turn.id, tc.id);
    if (existing) {
      const stored = existing.result as Record<string, unknown> | null;
      const ok = Boolean(stored && typeof stored === "object" && stored.ok === true);
      const error = stored && typeof stored === "object" && typeof stored.error === "string" ? stored.error : undefined;
      this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok, argsDigest: digest, replayed: true, ...(error ? { error } : {}) });
      if (!this.telemetry) this.evolution?.emit({
        event_type: ok ? "tool_call_finished" : "tool_call_failed",
        severity: ok ? "INFO" : "ERROR",
        conversation_id: turn.conversationId,
        turn_id: turn.id,
        tool_name: tc.name,
        error_message: error,
        metadata: { tool_call_id: tc.id, replayed: true, args_summary: argsSummary },
      });
      if (this.telemetry && telemetryCorrelation) {
        this.telemetry.finishToolCall({
          correlation: telemetryCorrelation,
          toolCallId: tc.id,
          toolName: tc.name,
          ok,
          replayed: true,
          ...(error ? { errorMessage: error } : {}),
        });
      }
      return { result: existing.result, ok, replayed: true };
    }
    const kernelConfig = this.kernel.config;
    const kernelEffectsEnabled = kernelConfig.kernelMode !== "off";
    let kernelEffectId: string | undefined;
    if (kernelEffectsEnabled) {
      const catalogEntry = getToolCatalogEntry(tc.name);
      const sideEffect = catalogEntry ? sideEffectForEntry(catalogEntry) : "local";
      if (sideEffect !== "none") {
        const claim = await this.kernel.effects.claim({
          tenantId: turn.tenantId,
          runId: turn.id,
          nodeId: tc.id,
          idempotencyKey: `turn:${turn.id}:${tc.id}`,
          toolName: tc.name,
          argsHash: digest,
          sideEffect,
        });
        if (claim.outcome === "claimed") {
          kernelEffectId = claim.record.effectId;
        } else if (claim.outcome === "replay") {
          const replayResult = claim.record.result;
          this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: true, argsDigest: digest, replayed: true, kernelEffect: true });
          if (this.telemetry && telemetryCorrelation) {
            this.telemetry.finishToolCall({ correlation: telemetryCorrelation, toolCallId: tc.id, toolName: tc.name, ok: true, replayed: true });
          }
          return { result: replayResult, ok: true, replayed: true };
        } else if (claim.outcome === "manual_review" || claim.outcome === "in_progress" || claim.outcome === "conflict") {
          const blocked = { ok: false, error: claim.outcome === "conflict" ? "side_effect_conflict" : claim.outcome === "manual_review" ? "side_effect_manual_review" : "side_effect_in_progress", effectId: claim.record.effectId };
          this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digest, error: "side_effect_conflict" });
          if (this.telemetry && telemetryCorrelation) {
            this.telemetry.finishToolCall({ correlation: telemetryCorrelation, toolCallId: tc.id, toolName: tc.name, ok: false, errorMessage: String(blocked.error) });
          }
          return { result: blocked, ok: false, replayed: false };
        }
      }
    }
    const startedAt = Date.now();
    this.store.appendEvent(turn.id, "tool.started", { id: tc.id, name: tc.name, argsDigest: digest, argsSummary });
    if (!this.telemetry) this.evolution?.emit({
      event_type: "tool_call_started",
      severity: "INFO",
      conversation_id: turn.conversationId,
      turn_id: turn.id,
      tool_name: tc.name,
      metadata: { tool_call_id: tc.id, args_digest: digest, args_summary: argsSummary },
    });
    let result: unknown;
    try {
      result = await this.executeTool(turn, tc.name, args, {
        ...(approvalId ? { approvalId } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : "tool_error" };
    }
    const durationMs = Math.max(0, Date.now() - startedAt);
    this.store.recordToolEffect({ tenantId: turn.tenantId, turnId: turn.id, toolCallId: tc.id, toolName: tc.name, result });
    const ok = Boolean(result && typeof result === "object" && "ok" in result && typeof result.ok === "boolean" && result.ok === true);
    const error = !ok && result && typeof result === "object" && "error" in result && typeof result.error === "string" ? result.error : undefined;
    const artifactId = ok && result && typeof result === "object" && "artifactId" in result && typeof result.artifactId === "string" ? result.artifactId : undefined;
    const summary = ok && result && typeof result === "object" && "summary" in result && typeof result.summary === "string" ? result.summary : undefined;
    if (kernelEffectId) {
      if (ok) await this.kernel.effects.commit(kernelEffectId, result);
      else await this.kernel.effects.fail(kernelEffectId, error ?? "tool_failed");
    }
    this.store.appendEvent(turn.id, "tool.finished", {
      id: tc.id, name: tc.name, ok, argsDigest: digest, durationMs,
      ...(error ? { error } : {}),
      ...(artifactId ? { artifactId } : {}),
      ...(summary ? { summary } : {}),
    });
    if (!this.telemetry) this.evolution?.emit({
      event_type: ok ? "tool_call_finished" : "tool_call_failed",
      severity: ok ? "INFO" : "ERROR",
      conversation_id: turn.conversationId,
      turn_id: turn.id,
      tool_name: tc.name,
      error_message: error,
      metadata: { tool_call_id: tc.id, replayed: false, args_summary: argsSummary, duration_ms: durationMs },
    });
    if (this.telemetry && telemetryCorrelation) {
      this.telemetry.finishToolCall({
        correlation: telemetryCorrelation,
        toolCallId: tc.id,
        toolName: tc.name,
        ok,
        durationMs,
        replayed: false,
        ...(error ? { errorMessage: error } : {}),
        ...(artifactId ? { artifactId } : {}),
      });
    }
    return { result, ok, replayed: false };
  }

  private toolRegistryForTurn(turn: Turn, descriptors?: readonly CliToolDescriptor[]) {
    const cliDescriptors = descriptors ?? loadCliToolDescriptors(this.store, turn.tenantId, turn.userId);
    return createPwaToolRegistry(mergedPwaToolCatalog(cliDescriptors));
  }

  private applyWorkspaceToolSwitches(turn: Turn, names: readonly string[]): string[] {
    const conversation = this.store.getConversation(turn.conversationId);
    const chain = [conversation?.spaceId, turn.conversationId].filter((value): value is string => typeof value === "string" && value.length > 0);
    const sets = this.store.listToolSets(turn.tenantId).map((row) => ({
      id: String(row.id),
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      tools: Array.isArray(row.tools) ? row.tools.map(String) : [],
    }));
    const switches = this.store.listToolSwitches(turn.tenantId).map((row) => ({
      workspaceId: row.workspace_id ? String(row.workspace_id) : null,
      userId: row.user_id ? String(row.user_id) : null,
      tool: String(row.tool),
      enabled: Number(row.enabled) === 1,
      ...(row.reason ? { reason: String(row.reason) } : {}),
    }));
    const resolved = resolveToolSwitches({
      toolSets: sets,
      switches,
      workspaceChain: chain,
      userId: turn.userId,
      baseTools: names,
    });
    const allowed = new Set(resolved.tools);
    return names.filter((name) => allowed.has(name));
  }

  private async createAutoCheckpoint(turn: Turn, workspace: { id: string; path: string }): Promise<void> {
    try {
      const root = path.join(getConfigDir(), "workspaces", turn.tenantId, workspace.id);
      const checkpoint = await createShadowCheckpoint({
        workspaceRoot: workspace.path,
        shadowDir: path.join(root, "checkpoint.git"),
        scratchDir: path.join(root, "checkpoint-scratch"),
        sessionId: turn.conversationId,
        label: `auto ${turn.id}`,
      });
      let sizeBytes = 0;
      for (const file of checkpoint.files) {
        try {
          sizeBytes += fs.statSync(path.join(workspace.path, file)).size;
        } catch {
          // file disappeared between snapshot and stat
        }
      }
      this.store.createWorkspaceCheckpoint({
        tenantId: turn.tenantId,
        userId: turn.userId,
        conversationId: turn.conversationId,
        turnId: turn.id,
        workspaceId: workspace.id,
        kind: "files",
        gitRef: checkpoint.ref,
        manifest: checkpoint.files,
        sizeBytes,
      });
    } catch (error) {
      this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "checkpoint.auto_failed", targetType: "workspace", targetId: workspace.id, meta: { error: error instanceof Error ? error.message : "checkpoint_failed" } });
    }
  }

  private sanitizeCliText(value: unknown): string | undefined {
    if (typeof value !== "string" || !value) return undefined;
    return sanitizeForAgent(value, "tool-result").text;
  }

  private async executeCliTool(
    turn: Turn,
    name: string,
    args: Record<string, unknown>,
    options: { approvalId?: string; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const policyMode = (process.env.GRIHA_EXECPOLICY_MODE ?? "shadow").trim().toLowerCase();
    const sandboxMode = (process.env.GRIHA_SANDBOX_MODE ?? "off").trim().toLowerCase();
    const policySets: Array<{ id: string; document: ExecPolicyDocument }> = [];
    for (const set of this.store.listExecPolicySets(turn.tenantId)) {
      try {
        policySets.push({ id: set.id, document: parsePolicyDocument(JSON.parse(set.rulesJson)) });
      } catch {
        this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "execpolicy.invalid_set", targetType: "exec_policy", targetId: set.id });
      }
    }
    const runtimeManager = new RuntimeManager({
      env: process.env,
      onViolation: ({ kind, detail }) => {
        this.store.recordSandboxViolation({
          tenantId: turn.tenantId,
          userId: turn.userId,
          kind,
          detail,
        });
      },
    });
    const prepareCommand: CliPrepareCommand = (input) => {
      const argv = [input.binaryPath, ...input.argv];
      const evaluation = evaluateExecPolicy({ argv, policySets });
      const commandHash = createHash("sha256").update(argv.join(" ")).digest("hex");
      this.store.recordExecPolicyEvaluation({
        tenantId: turn.tenantId,
        userId: turn.userId,
        turnId: turn.id,
        toolName: name,
        commandHash,
        executable: input.binaryPath,
        decision: evaluation.decision,
        risk: evaluation.risk,
        ruleIdsJson: JSON.stringify(evaluation.matchedRules.map((rule) => rule.ruleId)),
        ...(policySets[0] ? { policySetId: policySets[0].id } : {}),
        reason: evaluation.reasons.slice(0, 3).join("; ") || undefined,
      });
      if (policyMode === "off") return {};
      if (policyMode !== "enforce") {
        if (evaluation.decision !== "allow") {
          this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "execpolicy.shadow", targetType: "tool", targetId: input.action.name, meta: { decision: evaluation.decision, risk: evaluation.risk, reasons: evaluation.reasons.slice(0, 3) } });
        }
        return {};
      }
      if (evaluation.decision === "forbidden") {
        this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "execpolicy.blocked", targetType: "tool", targetId: input.action.name, meta: { risk: evaluation.risk, reasons: evaluation.reasons.slice(0, 3) } });
        return { decision: "forbidden", reason: evaluation.reasons[0] ?? "command blocked by execpolicy" };
      }
      if (evaluation.decision === "prompt" && !input.approvalId) {
        return { decision: "prompt", reason: evaluation.reasons[0] ?? "command requires approval" };
      }
      if (sandboxMode === "off") return {};
      const writableDirs = [input.cwd, input.env.HOME, input.env.XDG_CONFIG_HOME, input.env.XDG_CACHE_HOME, input.env.XDG_DATA_HOME].filter((value): value is string => typeof value === "string" && value.startsWith("/"));
      let policy: SandboxPolicy = defaultSandboxPolicy(input.cwd, {
        mode: "workspace_write",
        workspaceRoots: Array.from(new Set(writableDirs.length ? writableDirs : [input.cwd])),
        readOnlyPaths: [path.dirname(input.binaryPath)],
        network: { mode: "deny" },
        limits: {
          wallMs: Math.min(10 * 60_000, Math.max(1_000, input.action.timeoutMs ?? 60_000)),
          memoryMb: 512,
          pids: 128,
          maxOutputBytes: Math.min(1_000_000, Math.max(16_384, input.action.output?.maxBytes ?? 65_536)),
        },
      });
      const runtimeProfile = this.store.listRuntimeProfiles(turn.tenantId).find((profile) => profile.enabled);
      if (runtimeProfile) {
        try {
          policy = normalizeSandboxPolicy({ ...runtimeProfile.policy, version: 1 } as unknown as SandboxPolicy);
        } catch {
          this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "runtime.invalid_profile", targetType: "runtime_profile", targetId: runtimeProfile.id });
        }
      }
      const cwdResolved = path.resolve(input.cwd);
      const cwdWithinPolicy = policy.workspaceRoots.some((root) => cwdResolved === path.resolve(root) || cwdResolved.startsWith(`${path.resolve(root)}${path.sep}`));
      if (!cwdWithinPolicy) {
        return { decision: "forbidden", reason: "runtime_workdir_outside_workspace_roots" };
      }
      try {
        const built = runtimeManager.build({
          policy,
          binaryPath: input.binaryPath,
          argv: input.argv,
          cwd: input.cwd,
          env: input.env,
          timeoutMs: policy.limits.wallMs,
        });
        if (sandboxMode !== "enforce") {
          this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "runtime.shadow", targetType: "tool", targetId: input.action.name, meta: { backend: built.backend } });
          return {};
        }
        return { command: built.command, args: built.args, env: built.env };
      } catch (error) {
        const message = error instanceof Error ? error.message : "sandbox_unavailable";
        if (sandboxMode !== "enforce") {
          this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "runtime.shadow_unavailable", targetType: "tool", targetId: input.action.name, meta: { error: message } });
          return {};
        }
        this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "runtime.denied", targetType: "tool", targetId: input.action.name, meta: { error: message } });
        return { decision: "forbidden", reason: message };
      }
    };
    const service = createCliToolService(this.store, this.secretVault, {
      now: this.now,
      ...(this.cliFetchImpl ? { fetchImpl: this.cliFetchImpl } : {}),
      prepareCommand,
    });
    const owner = { tenantId: turn.tenantId, userId: turn.userId };
    let result: Record<string, unknown>;
    const execOptions = {
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.approvalId ? { approvalId: options.approvalId } : {}),
    };
    switch (name) {
      case "cli_install_prepare":
        result = await service.prepareInstall(owner, args);
        break;
      case "cli_install_apply":
        result = await service.applyInstall(owner, args, options.approvalId ? { approvalId: options.approvalId } : {});
        break;
      case "cli_tools_list":
        result = service.list(owner);
        break;
      case "cli_tool_describe":
        result = service.describe(owner, args);
        break;
      case "cli_tool_inspect": {
        result = await service.inspect(owner, args, execOptions);
        if (typeof result.versionOutput === "string") result.versionOutput = this.sanitizeCliText(result.versionOutput) ?? "";
        if (typeof result.help === "string") result.help = this.sanitizeCliText(result.help) ?? "";
        break;
      }
      case "cli_tool_register":
        result = await service.registerManifest(owner, args);
        break;
      case "cli_tool_config":
        result = service.configure(owner, args);
        break;
      case "cli_tool_update":
        result = await service.update(owner, args);
        break;
      case "cli_tool_rollback":
        result = service.rollback(owner, args);
        break;
      case "cli_tool_remove":
        result = service.remove(owner, args);
        break;
      case "cli_tool_enable":
        result = service.setEnabled(owner, args, true);
        break;
      case "cli_tool_disable":
        result = service.setEnabled(owner, args, false);
        break;
      case "cli_tool_call":
        result = await service.invoke(owner, {
          app: args.app,
          action: args.action,
          args: args.args && typeof args.args === "object" && !Array.isArray(args.args) ? args.args : {},
        }, execOptions);
        break;
      default:
        result = await service.invoke(owner, { toolName: name, args }, execOptions);
        break;
    }
    if (typeof result.stdout === "string") result.stdout = this.sanitizeCliText(result.stdout) ?? "";
    if (typeof result.stderr === "string") result.stderr = this.sanitizeCliText(result.stderr) ?? "";
    return result;
  }

  private async processToolBatch(
    turn: Turn,
    messages: ChatMessage[],
    toolCalls: Array<{ id: string; name: string; arguments: string }>,
    pendingApprovalId?: string,
    allowedToolNames?: Set<string>,
    signal?: AbortSignal,
  ): Promise<"continue" | "waiting"> {
    const permissionProfile = this.store.resolvePermissionProfile(turn.tenantId, turn.userId, turn.conversationId);
    const mode: PermissionMode = permissionProfile
      ? permissionProfile.mode === "auto"
        ? "auto_safe"
        : permissionProfile.mode === "manual"
          ? "strict"
          : permissionProfile.max_risk_auto === "medium"
            ? "auto_safe"
            : "default"
      : this.store.getPermissionMode(turn.userId);
    let profileRules: Record<string, unknown> = {};
    if (permissionProfile) {
      try {
        const parsed = JSON.parse(permissionProfile.rules_json) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) profileRules = parsed as Record<string, unknown>;
      } catch {
        profileRules = {};
      }
    }
    const turnTools = this.toolRegistryForTurn(turn);
    const toolOutputPolicy = resolveToolOutputPolicy();
    const pushToolResult = (toolCallId: string, name: string, result: unknown): void => {
      const raw = JSON.stringify(result) ?? "null";
      const capped = capToolResultContent(raw, toolOutputPolicy);
      messages.push({ role: "tool", tool_call_id: toolCallId, name, content: capped.content });
    };
    const dynamicManifests = dynamicManifestEntries(loadCliToolDescriptors(this.store, turn.tenantId, turn.userId));
    const lookupManifest = (name: string) => toolManifestFor(name) ?? dynamicManifests.find((entry) => entry.name === name || entry.aliases?.includes(name));
    const user = this.store.getUser(turn.userId);
    // R-36: only assignments whose scope covers this conversation grant tools here.
    const employeeAssignments = user?.role === "employee"
      ? this.store.listAssignmentsForUser(turn.tenantId, turn.userId, "active").filter((assignment) => assignmentAppliesToConversation(assignment, turn.conversationId))
      : [];
    const enforceToolAllowlist = process.env.GRIHA_ENFORCE_TOOL_ALLOWLIST !== "0";
    let approvalId = pendingApprovalId;
    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i]!;
      const parsedArgs = parseToolArgs(tc.arguments);
      let args = parsedArgs.args;
      const digestBeforeBoundary = actionHash({ tool: tc.name, args, turnId: turn.id, toolCallId: tc.id });
      if (parsedArgs.error) {
        const result = {
          ok: false,
          error: "invalid_tool_arguments",
          message: parsedArgs.error === "invalid_json" ? "arguments must be a valid JSON object" : "arguments must be a JSON object",
          hint: "Передай аргументы инструмента как валидный JSON-объект.",
        };
        this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digestBeforeBoundary, error: "invalid_tool_arguments" });
        pushToolResult(tc.id, tc.name, result);
        continue;
      }
      const boundaryScan = new BoundaryGuard().scanOutbound(JSON.stringify(args), tc.name);
      if (boundaryScan.blocked) {
        const result = { ok: false, error: "boundary_blocked", message: "Secrets or PII detected in tool arguments." };
        this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digestBeforeBoundary, error: "boundary_blocked" });
        recordBoundaryAudit(this.store, { tenantId: turn.tenantId, userId: turn.userId, turnId: turn.id }, { ...boundaryScan, blocked: true }, { destination: tc.name, direction: "tool_args" });
        pushToolResult(tc.id, tc.name, result);
        continue;
      }
      recordBoundaryAudit(this.store, { tenantId: turn.tenantId, userId: turn.userId, turnId: turn.id }, boundaryScan, { destination: tc.name, direction: "tool_args" });
      if (boundaryScan.redacted) {
        try {
          const parsedRedacted = JSON.parse(boundaryScan.content) as Record<string, unknown>;
          args = parsedRedacted;
        } catch {
          /* keep original args if redaction is not valid JSON */
        }
      }
      const digest = actionHash({ tool: tc.name, args, turnId: turn.id, toolCallId: tc.id });
      const meta = turnTools.metaFor(tc.name, args);
      let result: unknown;
      if (meta && !isToolAllowedForUser({ role: user?.role ?? "member", toolName: tc.name, assignments: employeeAssignments, enforce: enforceToolAllowlist })) {
        this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digest, error: "permission_denied" });
        this.store.appendAudit({
          tenantId: turn.tenantId,
          userId: turn.userId,
          action: "tool.permission_denied",
          targetType: "turn",
          targetId: turn.id,
          meta: { tool: tc.name, toolCallId: tc.id, reason: "not_in_assignment_allowlist" },
        });
        pushToolResult(tc.id, tc.name, { ok: false, error: "permission_denied" });
        if (approvalId) {
          this.store.clearPendingTool(turn.id);
          approvalId = undefined;
        }
        continue;
      }
      const planPolicy = allowedToolNames
        ? evaluateToolPolicy({
            toolName: tc.name,
            allowedTools: [...allowedToolNames],
            lookupManifest,
            enforce: enforceDecisionRouter(),
          })
        : { allowed: true };
      const blockedByPlanMode = turn.operationMode === "plan" && !isPlanSafe(tc.name);
      if (isForbiddenModelTool(tc.name) || !planPolicy.allowed || blockedByPlanMode) {
        const error = isForbiddenModelTool(tc.name)
          ? "forbidden_tool"
          : blockedByPlanMode
            ? "tool_not_allowed_by_plan"
            : planPolicy.reason ?? "tool_not_allowed_by_plan";
        this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digest, error });
        this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "tool.blocked", targetType: "turn", targetId: turn.id, meta: { tool: tc.name, toolCallId: tc.id, reason: error } });
        pushToolResult(tc.id, tc.name, { ok: false, error });
        continue;
      }
      if (approvalId) {
        this.store.clearPendingTool(turn.id);
        const approval = this.store.getApproval(approvalId);
        const approved =
          approval?.status === "approved" &&
          approval.actionHash === digest &&
          this.store.consumeApproval(approval.id, digest);
        if (approved) {
          const run = await this.runToolOnce(turn, tc, args, digest, approval.id, signal);
          result = run.result;
        } else {
          const status = approval?.status ?? "missing";
          const error = status === "rejected" ? "approval_rejected" : status === "expired" ? "approval_expired" : "approval_required";
          result = { ok: false, error };
          this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digest, error });
        }
        pushToolResult(tc.id, tc.name, result);
        approvalId = undefined;
        continue;
      }
      if (!meta) {
        result = {
          ok: false,
          error: "unknown_tool",
          hint: `Доступные инструменты: ${[...(allowedToolNames ?? turnTools.names())].join(", ")}`,
        };
        this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digest, error: "unknown_tool" });
        pushToolResult(tc.id, tc.name, result);
        continue;
      }
      let decision = toolApprovalDecision(mode, meta.risk, meta.requiresApproval === true, meta.write);
      const ruleRaw = profileRules[tc.name];
      const ruleAction = typeof ruleRaw === "string" ? ruleRaw : ruleRaw && typeof ruleRaw === "object" && !Array.isArray(ruleRaw) && typeof (ruleRaw as Record<string, unknown>).action === "string" ? String((ruleRaw as Record<string, unknown>).action) : "";
      if (ruleAction === "deny") decision = "deny";
      else if (ruleAction === "ask" || ruleAction === "require_approval") decision = "require_approval";
      const conversationPermissionMode = this.store.getConversationPermissionMode(turn.conversationId);
      let guardianAutoReview = false;
      if (decision !== "deny") {
        if (conversationPermissionMode === "read-only") {
          decision = meta.write ? "deny" : "allow";
        } else if (conversationPermissionMode === "full") {
          if (user?.role === "owner" || user?.role === "admin") decision = "allow";
        } else if (conversationPermissionMode === "auto-review" && meta.write) {
          decision = "require_approval";
          guardianAutoReview = true;
        }
      }
      if (decision === "deny") {
        result = { ok: false, error: "permission_denied" };
        this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digest, error: "permission_denied" });
        pushToolResult(tc.id, tc.name, result);
        continue;
      }
      if (decision === "require_approval") {
        const automationRun = this.store.getAutomationRunForTurn(turn.id, turn.tenantId);
        const granted =
          (turn.conversationId && this.store.hasApprovalGrant({ tenantId: turn.tenantId, userId: turn.userId, scopeType: "conversation", scopeId: turn.conversationId, toolName: tc.name, actionHash: digest })) ||
          (automationRun?.automation_id && this.store.hasApprovalGrant({ tenantId: turn.tenantId, userId: turn.userId, scopeType: "automation", scopeId: automationRun.automation_id, toolName: tc.name, actionHash: digest }));
        if (granted) {
          decision = "allow";
        }
      }
      if (decision === "require_approval") {
        const approval = this.store.createApproval({
          tenantId: turn.tenantId,
          userId: turn.userId,
          conversationId: turn.conversationId,
          turnId: turn.id,
          toolCallId: tc.id,
          toolName: tc.name,
          actionHash: digest,
          argsRedacted: redactToolArgs(args),
          risk: meta.risk,
          expiresAt: new Date(this.now().getTime() + 10 * 60_000).toISOString(),
        });
        if (guardianAutoReview) {
          const guardian = await reviewApprovalWithGuardian({
            store: this.store,
            tenantId: turn.tenantId,
            approval: {
              id: approval.id,
              actionHash: digest,
              risk: meta.risk,
              toolName: tc.name,
              argsRedacted: JSON.stringify(redactToolArgs(args)),
            },
            mode: "enforce",
            ...(autoReviewReviewerOverride ? { reviewer: autoReviewReviewerOverride } : {}),
          });
          if (guardian.decision === "auto_approve") {
            this.store.consumeApproval(approval.id, digest);
            const run = await this.runToolOnce(turn, tc, args, digest, approval.id, signal);
            pushToolResult(tc.id, tc.name, run.result);
            continue;
          }
          if (guardian.decision === "escalate" && /deny|reject/i.test(guardian.reason)) {
            this.store.decideApproval(approval.id, turn.tenantId, turn.userId, "reject", guardian.reason, "guardian");
            this.store.appendEvent(turn.id, "tool.finished", { id: tc.id, name: tc.name, ok: false, argsDigest: digest, error: "permission_denied" });
            pushToolResult(tc.id, tc.name, { ok: false, error: "permission_denied" });
            continue;
          }
        }
        this.store.appendEvent(turn.id, "approval.required", {
          approvalId: approval.id,
          toolCallId: tc.id,
          toolName: tc.name,
          risk: meta.risk,
          argsDigest: digest,
        });
        this.store.savePendingTool({
          turnId: turn.id,
          messages,
          remaining: toolCalls.slice(i),
          approvalId: approval.id,
        });
        this.store.createNotification({
          ...buildApprovalNotification({
            approvalId: approval.id,
            turnId: turn.id,
            toolName: tc.name,
            ...(meta.risk ? { risk: meta.risk } : {}),
          }),
          tenantId: turn.tenantId,
          userId: turn.userId,
          idempotencyKey: `approval:${approval.id}`,
        });
        this.store.waitTurnForApproval(turn.id);
        return "waiting";
      }
      const run = await this.runToolOnce(turn, tc, args, digest, undefined, signal);
      result = run.result;
      pushToolResult(tc.id, tc.name, result);
    }
    return "continue";
  }

  /**
   * R-09 / R-18: daily personal budget (personal chats only) and group chat budget
   * (conversation owner pays). Writes the assistant message and finishes the turn.
   */
  private budgetBlocked(turn: Turn, user: User, conversation: Conversation | null): boolean {
    const isGroupChat = conversation?.kind === "group";
    if (!isGroupChat) {
      const dailyBudget = this.store.getDailyTokenBudget(user.id);
      if (dailyBudget > 0) {
        const usageToday = this.store.getUsageSummary(turn.tenantId, user.id, { personalOnly: true }).today.totalTokens;
        if (usageToday >= dailyBudget) {
          const message = user.role === "owner" || user.role === "admin"
            ? "Дневной лимит токенов исчерпан. Увеличьте лимит в настройках или попробуйте завтра."
            : "Дневной лимит токенов исчерпан. Обратитесь к администратору или попробуйте завтра.";
          this.store.appendEvent(turn.id, "message.delta", { text: message });
          const saved = this.store.appendMessage({ conversationId: turn.conversationId, turnId: turn.id, role: "assistant", content: message });
          this.store.appendEvent(turn.id, "message.completed", { messageId: saved.id, content: message });
          this.store.appendEvent(turn.id, "done", { status: "completed", budgetExceeded: true });
          this.store.finishTurn(turn.id, "completed");
          this.recordAssignmentProgress(turn.id, "completed");
          return true;
        }
      }
      return false;
    }
    const chatBudget = conversation?.tokenBudgetDaily ?? 0;
    if (chatBudget > 0 && this.store.getConversationUsageToday(turn.tenantId, turn.conversationId) >= chatBudget) {
      const message = "Дневной лимит токенов общего чата исчерпан.";
      this.store.appendEvent(turn.id, "message.delta", { text: message });
      const saved = this.store.appendMessage({ conversationId: turn.conversationId, turnId: turn.id, role: "assistant", content: message });
      this.store.appendEvent(turn.id, "message.completed", { messageId: saved.id, content: message });
      this.store.appendEvent(turn.id, "done", { status: "completed", budgetExceeded: true });
      this.store.finishTurn(turn.id, "completed");
      this.recordAssignmentProgress(turn.id, "completed");
      return true;
    }
    return false;
  }

  private async maybeRunEvolutionCommand(turn: Turn, user: User): Promise<boolean> {
    if (user.role !== "owner") return false;
    if (this.store.getPendingTool(turn.id)) return false;
    const userMessage = this.currentUserMessage(turn);
    if (!userMessage) return false;
    const parsed = parseEvolutionCommand({
      text: userMessage.content,
      conversationId: turn.conversationId,
      turnId: turn.id,
      channel: turn.channel,
      messageIds: this.store.listMessages(turn.conversationId, { limit: 10 }).map((m) => m.id),
    });
    if (!parsed) return false;
    let message: string;
    if (!this.evolutionClient?.configured) {
      message = "Контур исследования недоступен: проверьте EVOLUTION_URL и EVOLUTION_AGENT_TOKEN.";
    } else {
      try {
        const result = await this.evolutionClient.startInvestigation(parsed);
        const id = typeof result.investigation_id === "string" ? result.investigation_id : "unknown";
        message = parsed.trigger === "user_feedback"
          ? `Передал разбор ошибки в контур исследования: ${id}. Статус и отчёт: evolution_get_investigation / evolution_get_report.`
          : `Запустил расследование в контуре исследования: ${id}. Статус и отчёт: evolution_get_investigation / evolution_get_report.`;
      } catch (error) {
        message = `Не удалось запустить контур исследования: ${error instanceof Error ? error.message : "evolution_request_failed"}`;
      }
    }
    this.store.appendEvent(turn.id, "message.delta", { text: message });
    const saved = this.store.appendMessage({
      conversationId: turn.conversationId,
      turnId: turn.id,
      role: "assistant",
      content: message,
      replyToMessageId: userMessage.id,
      threadRootId: turn.threadRootId ?? null,
    });
    this.evolution?.emit({
      event_type: "message_sent",
      severity: "INFO",
      conversation_id: turn.conversationId,
      turn_id: turn.id,
      message_id: saved.id,
      channel: "pwa",
      message_role: "assistant",
      message_text: message,
    });
    this.store.appendEvent(turn.id, "message.completed", { messageId: saved.id, content: message });
    this.store.appendEvent(turn.id, "done", { status: "completed" });
    this.store.finishTurn(turn.id, "completed");
    this.recordAssignmentProgress(turn.id, "completed");
    return true;
  }

  /** R-22: which budget applies for this turn (chat budget for groups, daily budget for personal chats). */
  private turnBudget(turn: Turn, user: User, conversation: Conversation | null): { scope: "personal" | "conversation"; budget: number } | null {
    if (conversation?.kind === "group") {
      const budget = conversation.tokenBudgetDaily ?? 0;
      return budget > 0 ? { scope: "conversation", budget } : null;
    }
    const budget = this.store.getDailyTokenBudget(user.id);
    return budget > 0 ? { scope: "personal", budget } : null;
  }

  private async executeTurnWithTrace(turn: Turn): Promise<void> {
    this.beginSessionState(turn);
    try {
      try {
        await this.executeTurn(turn);
      } catch (error) {
        this.persistTurnTrace(turn);
        throw error;
      }
      this.persistTurnTrace(turn);
    } finally {
      this.finishSessionState(turn);
      this.turnSessionStates.delete(turn.id);
    }
  }

  private traceStatusForTurn(status: Turn["status"]): TraceWriteStatus {
    if (status === "completed") return "success";
    if (status === "failed" || status === "interrupted") return "failed";
    if (status === "cancelled") return "cancelled";
    return "running";
  }

  private safeTraceCode(raw: unknown, fallback: string): string {
    if (typeof raw !== "string") return fallback;
    const value = raw.trim();
    if (value.length === 0) return fallback;
    return /^[a-zA-Z0-9_.:-]{1,80}$/.test(value) ? value : fallback;
  }

  private persistTurnTrace(initialTurn: Turn): void {
    try {
      const turn = this.store.getTurn(initialTurn.id) ?? initialTurn;
      const events = this.store.listEvents(turn.id, 0);
      const traceId = `pwa:${turn.id}`;
      const steps: TraceWriteStep[] = [];
      let responseLength: number | undefined;
      let lastErrorCode: string | undefined;
      let retryCount = 0;
      for (const event of events) {
        const payload = event.payload;
        const pushStep = (type: string, status: string, metadata?: Record<string, unknown>, durationMs?: number): void => {
          const sequence = steps.length + 1;
          const step: TraceWriteStep = {
            stepId: `${traceId}.${sequence}`,
            sequence,
            type,
            startedAt: event.createdAt,
            status,
            ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
          };
          if (durationMs !== undefined) {
            step.durationMs = Math.max(0, Math.round(durationMs));
            const startedMs = Date.parse(event.createdAt);
            if (Number.isFinite(startedMs)) step.finishedAt = new Date(startedMs + step.durationMs).toISOString();
          }
          steps.push(step);
        };
        switch (event.type) {
          case "turn.started": {
            const metadata: Record<string, unknown> = {};
            for (const key of [
              "mode",
              "requestedMode",
              "provider",
              "model",
              "selectedTools",
              "contextTokens",
              "decisionDomain",
              "decisionAction",
              "decisionSkill",
              "decisionApprovalRequired",
            ] as const) {
              if (payload[key] !== undefined) metadata[key] = payload[key];
            }
            pushStep("context", "success", metadata);
            break;
          }
          case "turn.resumed": {
            retryCount += 1;
            pushStep("context", "success", {
              ...(typeof payload.approvalId === "string" ? { approvalId: payload.approvalId } : {}),
              resumed: true,
            });
            break;
          }
          case "tool.finished": {
            const metadata: Record<string, unknown> = {
              ...(typeof payload.name === "string" ? { name: payload.name } : {}),
              ok: payload.ok !== false,
              ...(payload.durationMs !== undefined ? { durationMs: payload.durationMs } : {}),
              ...(payload.error !== undefined ? { errorCode: this.safeTraceCode(payload.error, "tool_error") } : {}),
            };
            pushStep(
              "tool_result",
              payload.ok === false ? "failed" : "success",
              metadata,
              typeof payload.durationMs === "number" ? payload.durationMs : undefined,
            );
            break;
          }
          case "message.completed": {
            if (typeof payload.content === "string") responseLength = payload.content.length;
            pushStep("final", "success", responseLength !== undefined ? { responseLength } : undefined);
            break;
          }
          case "turn.failed": {
            lastErrorCode = this.safeTraceCode(payload.causeCode ?? payload.error, "turn_failed");
            pushStep("error", "failed", {
              errorCode: lastErrorCode,
              ...(payload.causeCode ? { causeCode: this.safeTraceCode(payload.causeCode, "provider_error") } : {}),
            });
            break;
          }
          case "turn.empty_response": {
            lastErrorCode = this.safeTraceCode(payload.reason, "empty_response");
            pushStep("validation", "failed", {
              ...(typeof payload.reason === "string" ? { reason: this.safeTraceCode(payload.reason, "empty_response") } : {}),
              ...(typeof payload.mode === "string" ? { mode: payload.mode } : {}),
              ...(typeof payload.iterations === "number" ? { iterations: payload.iterations } : {}),
            });
            break;
          }
          case "approval.required":
          case "approval.resolved": {
            pushStep("validation", "success", {
              ...(typeof payload.approvalId === "string" ? { approvalId: payload.approvalId } : {}),
              event: event.type,
            });
            break;
          }
          case "approval.expired": {
            lastErrorCode = "approval_expired";
            pushStep("validation", "failed", { errorCode: lastErrorCode, event: event.type });
            break;
          }
          case "done": {
            const doneStatus = typeof payload.status === "string" ? payload.status : "unknown";
            const stepStatus = doneStatus === "completed" ? "success" : doneStatus === "cancelled" ? "cancelled" : "failed";
            if (stepStatus === "failed" && !lastErrorCode) lastErrorCode = this.safeTraceCode(doneStatus, "turn_failed");
            pushStep("validation", stepStatus, {
              status: doneStatus,
              ...(payload.budgetExceeded === true ? { budgetExceeded: true } : {}),
            });
            break;
          }
          default:
            break;
        }
      }
      if (steps.length === 0) {
        steps.push({
          stepId: `${traceId}.1`,
          sequence: 1,
          type: "input",
          startedAt: turn.createdAt,
          status: "skipped",
        });
      }
      const status = this.traceStatusForTurn(turn.status);
      const lastEventAt = events.at(-1)?.createdAt;
      const final: Record<string, unknown> = {
        success: status === "success",
        ...(responseLength !== undefined ? { responseLength } : {}),
        ...(lastErrorCode ? { errorCode: lastErrorCode } : {}),
        ...(status === "success"
          ? { taskOutcome: "completed" }
          : status === "failed"
            ? { taskOutcome: "failed" }
            : status === "cancelled"
              ? { taskOutcome: "cancelled" }
              : {}),
      };
      const trace: TraceWriteTrace = {
        traceId,
        sessionId: `pwa:${turn.conversationId}`,
        userId: turn.userId,
        chatId: turn.conversationId,
        ...(turn.threadRootId ? { threadId: turn.threadRootId } : {}),
        taskType: "secretary_turn",
        agentVersion: process.env.GRIHA_AGENT_VERSION?.trim() || "secretary-api",
        status,
        startedAt: turn.startedAt ?? turn.createdAt,
        ...(turn.finishedAt
          ? { finishedAt: turn.finishedAt }
          : status !== "running" && lastEventAt
            ? { finishedAt: lastEventAt }
            : {}),
        steps,
        retryCount,
        final,
      };
      this.traceWriter.save(trace);
    } catch (error) {
      console.warn("[app-worker] trace write failed:", error instanceof Error ? error.message : String(error));
    }
  }

  private async executeTurn(turn: Turn): Promise<void> {
    const startedAt = Date.now();
    const user = this.store.getUser(turn.userId);
    if (!user) {
      this.store.appendEvent(turn.id, "turn.failed", { error: "user_not_found" });
      this.store.appendEvent(turn.id, "done", { status: "failed" });
      this.store.finishTurn(turn.id, "failed", "user_not_found");
      return;
    }
    const conversation = this.store.getConversation(turn.conversationId);
    const isGroupChat = conversation?.kind === "group";
    // R-18: in a group chat the provider key and provider limits belong to the chat owner,
    // not to the author of the message.
    const groupBilling = isGroupChat && process.env.GRIHA_GROUP_BILLING !== "author";
    const billingUser = groupBilling
      ? this.store.getUser(conversation?.createdBy ?? conversation?.userId ?? user.id) ?? user
      : user;
    // Budgets are a hard gate: checked before the provider lookup so an exhausted
    // personal/chat budget is reported even when no provider is configured.
    if (this.budgetBlocked(turn, user, conversation)) return;
    if (await this.maybeRunEvolutionCommand(turn, user)) return;
    const runtime = this.providers.getRuntime(billingUser);
    if (!runtime) {
      if (groupBilling) {
        const message = "Провайдер чата не настроен: владельцу чата нужно добавить DeepSeek API-ключ в разделе «Провайдеры».";
        this.store.appendEvent(turn.id, "message.delta", { text: message });
        const saved = this.store.appendMessage({ conversationId: turn.conversationId, turnId: turn.id, role: "assistant", content: message });
        this.store.appendEvent(turn.id, "message.completed", { messageId: saved.id, content: message });
        this.store.appendEvent(turn.id, "done", { status: "completed" });
        this.store.finishTurn(turn.id, "completed");
        this.recordAssignmentProgress(turn.id, "completed");
        return;
      }
      const message = "Провайдер не настроен: добавьте DeepSeek API-ключ в разделе «Провайдеры».";
      this.store.appendEvent(turn.id, "message.delta", { text: message });
      const saved = this.store.appendMessage({ conversationId: turn.conversationId, turnId: turn.id, role: "assistant", content: message });
      this.store.appendEvent(turn.id, "message.completed", { messageId: saved.id, content: message });
      this.store.appendEvent(turn.id, "done", { status: "completed" });
      this.store.finishTurn(turn.id, "completed");
      this.recordAssignmentProgress(turn.id, "completed");
      return;
    }
    const providerLimit = this.providers.checkLimits(billingUser, runtime.config, { reserveRpm: false });
    if (providerLimit) {
      this.store.appendEvent(turn.id, "turn.failed", { error: providerLimit });
      this.store.appendEvent(turn.id, "done", { status: "failed", error: providerLimit });
      this.store.finishTurn(turn.id, "failed", providerLimit);
      return;
    }
    const controller = new AbortController();
    const cancelWatch = setInterval(() => {
      if (this.store.getTurn(turn.id)?.status === "cancelled") controller.abort();
    }, 200);
    const leaseWatch = setInterval(() => {
      if (this.store.getTurn(turn.id)?.status === "running") this.store.heartbeatTurn(turn.id, this.workerId);
    }, 10_000);
    const pending = this.store.getPendingTool(turn.id);
    const context = await this.buildContext(turn, user, runtime.config.kind);
    const turnUserMessage = this.currentUserMessage(turn);
    if (turnUserMessage) {
      this.evolution?.emit({
        event_type: "message_received",
        severity: "INFO",
        conversation_id: turn.conversationId,
        turn_id: turn.id,
        message_id: turnUserMessage.id,
        channel: "pwa",
        message_role: "user",
        message_text: turnUserMessage.content,
      });
    }
    const hasImages = context.messages.some((message) => Boolean(message.images?.length));
    const agentProfile = turn.agentProfileId ? this.store.getAgentProfile(turn.agentProfileId, turn.tenantId) : null;
    const profileModelRole = agentProfile && typeof agentProfile.model_role === "string" ? agentProfile.model_role : "";
    const baseProviderRole: "fast" | "main" | "vision" = resolveProviderRoleForTurn({
      mode: context.mode,
      hasImages,
      ...(runtime.config.models.vision ? { visionModel: runtime.config.models.vision } : {}),
      kind: runtime.config.kind,
      auxiliaryRouting: tokenEfficiencyFlag(TOKEN_EFFICIENCY_FLAGS.auxModelRouting),
    });
    const providerRole: "fast" | "main" | "vision" = profileModelRole === "fast" || profileModelRole === "weak"
      ? "fast"
      : profileModelRole === "vision" && hasImages
        ? "vision"
        : baseProviderRole;
    const providerModelName = hasImages
      ? runtime.config.models.vision ?? (runtime.config.kind === "deepseek" ? "deepseek-flash" : runtime.config.models.main)
      : providerRole === "fast"
        ? runtime.config.models.fast ?? runtime.config.models.main
        : runtime.config.models.main;
    let messages: ChatMessage[];
    let selectedToolNames = [...context.selectedToolNames];
    let advertisedToolNames = [...context.advertisedToolNames];
    if (pending) {
      messages = pending.messages as ChatMessage[];
      const pendingNames = pending.remaining.map((tc) => tc.name);
      selectedToolNames = [...new Set([...selectedToolNames, ...pendingNames])];
      advertisedToolNames = [...new Set([...advertisedToolNames, ...pendingNames])];
      this.store.appendEvent(turn.id, "turn.resumed", { approvalId: pending.approvalId });
      const outcome = await this.processToolBatch(turn, messages, pending.remaining, pending.approvalId, new Set(advertisedToolNames), controller.signal);
      if (outcome === "waiting") {
        clearInterval(cancelWatch);
        clearInterval(leaseWatch);
        cancelRegistry.unregister(`turn:${turn.id}`);
        return;
      }
    } else {
      messages = context.messages;
      const modelName = providerModelName;
      this.store.appendEvent(turn.id, "turn.started", {
        model: modelName,
        provider: runtime.config.kind,
        mode: context.mode,
        requestedMode: context.requestedMode,
        selectedTools: advertisedToolNames,
        contextTokens: context.breakdown.totalEstimatedTokens,
        ...(context.decisionPlan ? {
          decisionDomain: context.decisionPlan.intent.domain,
          decisionAction: context.decisionPlan.intent.action,
          decisionSkill: context.decisionPlan.skill?.id,
          decisionMemoryScopes: context.decisionPlan.memoryPlan.read.map((item) => item.scope),
          decisionApprovalRequired: context.decisionPlan.approval.required,
        } : {}),
      });
      if (!this.telemetry) this.evolution?.emit({
        event_type: "turn_started",
        severity: "INFO",
        conversation_id: turn.conversationId,
        turn_id: turn.id,
        agent_mode: context.mode,
        provider: runtime.config.kind,
        model: modelName,
        metadata: { requested_mode: context.requestedMode, selected_tools: selectedToolNames },
      });
      if (this.telemetry) {
        const correlation = this.telemetry.startTurn({
          conversationId: turn.conversationId,
          turnId: turn.id,
          channel: "pwa",
          mode: context.mode,
          provider: runtime.config.kind,
          model: modelName,
          requestedMode: context.requestedMode,
          selectedTools: selectedToolNames,
        });
        this.telemetryCorrelations.set(turn.id, correlation);
        this.telemetry.startTask({ correlation, taskKind: "turn", expectedContractId: "turn.complete.v1" });
      }
    }
    const selectedTools = this.toolRegistryForTurn(turn, context.cliToolDescriptors).definitionsFor(advertisedToolNames);
    const toolSchemaTokens = selectedTools.length ? Math.max(context.breakdown.toolSchemaTokens, Math.ceil(JSON.stringify(selectedTools).length / 4)) : 0;
    const visionModelOverride = hasImages && runtime.config.kind === "deepseek" && !runtime.config.models.vision ? "deepseek-flash" : undefined;
    let finalText = "";
    let iterationsRun = 0;
    let hadToolCalls = false;
    // R-15: batch message.delta events (default 60 ms) instead of one SQL write per chunk.
    const batchEnv = (process.env.GRIHA_STREAM_BATCH_MS ?? "").trim();
    const batchRaw = batchEnv === "" ? Number.NaN : Number(batchEnv);
    const batchMs = Number.isFinite(batchRaw) && batchRaw >= 0 ? batchRaw : 60;
    const budgetSpec = this.turnBudget(turn, user, conversation);
    let budgetStopped = false;
    let memoryToolCalled = false;
    // The model sees advertisedToolNames (stable pack, already filtered by role/assignment/skill allowlists).
    // The execution gate must match the schemas the model actually received; narrowing it to the per-turn
    // decision-plan subset makes the model call a visible tool and receive tool_not_allowed_by_plan.
    const selectedToolSet = new Set(advertisedToolNames);
    this.liveTurnTools.set(turn.id, { tools: selectedTools, names: new Set(advertisedToolNames), advertised: [...advertisedToolNames], gate: selectedToolSet, ...(context.toolPolicy ? { toolPolicy: context.toolPolicy } : {}) });
    const toolOutputPolicy = resolveToolOutputPolicy();
    let pendingDelta = "";
    let lastFlushAt = Date.now();
    let lastCancelCheck = 0;
    const flushDelta = () => {
      if (!pendingDelta) return;
      this.store.appendEvent(turn.id, "message.delta", { text: pendingDelta });
      pendingDelta = "";
      lastFlushAt = Date.now();
    };
    cancelRegistry.register(`turn:${turn.id}`, controller, "queued");
    try {
      const automationRun = this.store.getAutomationRunForTurn(turn.id, turn.tenantId);
      const profileMaxTurns = agentProfile && Number.isFinite(Number(agentProfile.max_turns)) && Number(agentProfile.max_turns) > 0 ? Math.trunc(Number(agentProfile.max_turns)) : null;
      const iterationLimits = [
        ...(automationRun?.max_iterations && automationRun.max_iterations > 0 ? [Math.trunc(automationRun.max_iterations)] : []),
        ...(profileMaxTurns ? [profileMaxTurns] : []),
      ];
      const maxIterations = iterationLimits.length > 0 ? Math.min(100, Math.max(1, Math.min(...iterationLimits))) : undefined;
      const loop = await runTurnLoop<ChatMessage>({
        mode: context.mode,
        maxOutputTokens: context.maxOutputTokens,
        ...(maxIterations ? { maxIterations } : {}),
        hasTools: selectedTools.length > 0,
        messages,
        isCancelled: () => this.store.getTurn(turn.id)?.status === "cancelled",
        heartbeat: () => this.store.heartbeatTurn(turn.id, this.workerId),
        applySteering: (current) => this.applyPendingSteering(turn, current),
        // R-22: reserve the estimated input + max output for THIS iteration before calling
        // the provider, so loops and parallel workers cannot overrun the budget.
        reserveIteration: () => {
          if (!budgetSpec) return "none";
          const reserveTokens = estimateInputTokens(messages, selectedTools) + context.maxOutputTokens;
          const reservation = this.store.reserveBudget({
            tenantId: turn.tenantId,
            userId: user.id,
            scope: budgetSpec.scope,
            budget: budgetSpec.budget,
            tokens: reserveTokens,
            ...(budgetSpec.scope === "conversation" ? { conversationId: turn.conversationId } : {}),
          });
          return reservation?.id;
        },
        releaseReservation: (reservationId) => {
          if (reservationId !== "none") this.store.releaseBudgetReservation(reservationId);
        },
        callProvider: async ({ messages: currentMessages }) => {
          const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
          const modelMessages = tokenEfficiencyFlag(TOKEN_EFFICIENCY_FLAGS.contextCompactionV2)
            ? prepareToolMessagesForCall(currentMessages, toolOutputPolicy, {
                cacheFriendly: tokenEfficiencyFlag(TOKEN_EFFICIENCY_FLAGS.promptCacheLayout),
              }).messages
            : currentMessages;
          const telemetryCorrelation = this.telemetry ? this.correlationForTurn(turn) : null;
          if (this.telemetry && telemetryCorrelation) {
            this.telemetry.startProviderCall({
              correlation: telemetryCorrelation,
              provider: runtime.config.kind,
              model: visionModelOverride ?? providerModelName,
              operation: "chat",
            });
          }
          const providerStartedAt = Date.now();
          let call: ProviderCallResult;
          try {
            call = await runProviderCall({
            providers: this.providers,
            store: this.store,
            config: runtime.config,
            apiKey: runtime.apiKey,
            user: billingUser,
            role: providerRole,
            ...(visionModelOverride ? { model: visionModelOverride } : {}),
            messages: modelMessages,
            ...(selectedTools.length ? { tools: selectedTools } : {}),
            temperature: context.mode === "chat" ? 0.5 : 0.2,
            maxTokens: context.maxOutputTokens,
            signal: controller.signal,
            attribution: {
              tenantId: turn.tenantId,
              userId: turn.userId,
              ...(billingUser.id !== turn.userId ? { billingUserId: billingUser.id } : {}),
              conversationId: turn.conversationId,
              turnId: turn.id,
              providerConfigId: runtime.config.id,
              mode: context.mode,
              contextTokens: context.breakdown.totalEstimatedTokens,
              summaryTokens: context.breakdown.summaryTokens,
              memoryTokens: context.breakdown.memoryTokens,
              toolSchemaTokens,
            },
            onText: (chunkText) => {
              const nowMs = Date.now();
              // Check for cancel at most every 200 ms (cancelWatch also aborts in the background).
              if (nowMs - lastCancelCheck >= 200) {
                lastCancelCheck = nowMs;
                if (this.store.getTurn(turn.id)?.status === "cancelled") {
                  controller.abort();
                  return;
                }
              }
              if (batchMs <= 0) {
                this.store.appendEvent(turn.id, "message.delta", { text: chunkText });
                return;
              }
              pendingDelta += chunkText;
              if (nowMs - lastFlushAt >= batchMs) flushDelta();
            },
            onToolCall: (toolCall) => {
              toolCalls.push(toolCall);
            },
            });
          } catch (error) {
            if (this.telemetry && telemetryCorrelation) {
              this.telemetry.finishProviderCall({
                correlation: telemetryCorrelation,
                provider: runtime.config.kind,
                model: visionModelOverride ?? providerModelName,
                ok: false,
                durationMs: Date.now() - providerStartedAt,
                ...(error instanceof ProviderError && error.errorClass ? { errorClass: error.errorClass } : {}),
                errorMessage: error instanceof Error ? error.message : String(error),
              });
            }
            throw error;
          }
          if (this.telemetry && telemetryCorrelation) {
            this.telemetry.finishProviderCall({
              correlation: telemetryCorrelation,
              provider: runtime.config.kind,
              model: visionModelOverride ?? providerModelName,
              ok: true,
              durationMs: Date.now() - providerStartedAt,
              tokensIn: call.usage.inputTokens,
              tokensOut: call.usage.outputTokens,
              estimated: false,
            });
          }
          flushDelta();
          return { text: call.text, toolCalls };
        },
        onToolCall: (toolCall) => {
          if (toolCall.name === "memory_save" || toolCall.name === "memory_add") memoryToolCalled = true;
        },
        processToolBatch: (currentMessages, toolCalls) =>
          this.processToolBatch(turn, currentMessages, toolCalls, undefined, selectedToolSet, controller.signal),
        shouldRetryWithoutToolCall: (assistantText) =>
          context.mode === "agent" &&
          advertisedToolNames.length > 0 &&
          PROMISE_ACTION_RE.test(assistantText) &&
          !NEGATION_RE.test(assistantText),
        tryMemoryAutoSave: async (assistantText) => {
          if (
            !memoryToolCalled &&
            context.decisionPlan?.intent.action === "memory.write" &&
            advertisedToolNames.includes("memory_save") &&
            turnUserMessage?.content
          ) {
            const candidate = extractMemoryCandidates({
              userText: turnUserMessage.content,
              assistantText,
              isGroupChat: conversation?.kind === "group",
            })[0];
            if (candidate) {
              const saved = await this.executeTool(turn, "memory_save", { text: candidate.text, kind: candidate.kind });
              const failed = saved !== null && typeof saved === "object" && "ok" in saved && saved.ok === false;
              return failed ? assistantText : `Запомнил: ${candidate.text}`;
            }
          }
          return null;
        },
      });
      if (loop.cancelled || loop.waiting) return;
      finalText = loop.finalText;
      budgetStopped = loop.budgetStopped;
      hadToolCalls = loop.hadToolCalls;
      iterationsRun = loop.iterationsRun;
      // R-33: the assistant's answer quotes the user message of this turn.
      const trimmedFinal = finalText.trim();
      let content: string;
      if (trimmedFinal) {
        content = trimmedFinal;
      } else if (budgetStopped) {
        content = budgetSpec?.scope === "conversation"
          ? "Дневной лимит токенов общего чата исчерпан."
          : "Дневной лимит токенов исчерпан.";
      } else {
        const reason = hadToolCalls ? "tool_loop_exhausted" : "empty_model_response";
        this.store.appendEvent(turn.id, "turn.empty_response", {
          reason,
          mode: context.mode,
          provider: runtime.config.kind,
          selectedTools: selectedToolNames,
          iterations: iterationsRun,
        });
        if (this.telemetry) {
          this.telemetry.emit({
            eventName: "turn.empty_response",
            severity: "ERROR",
            correlation: this.correlationForTurn(turn),
            attributes: { reason, agent_mode: context.mode, provider: runtime.config.kind, selected_tools: selectedToolNames, iterations: iterationsRun },
          });
        } else {
          this.evolution?.emit({
            event_type: "turn_empty_response",
            severity: "ERROR",
            conversation_id: turn.conversationId,
            turn_id: turn.id,
            agent_mode: context.mode,
            provider: runtime.config.kind,
            metadata: { reason, selected_tools: selectedToolNames, iterations: iterationsRun },
          });
        }
        content = emptyResponseText(hadToolCalls ? "tool_loop_exhausted" : "empty_model_response");
      }
      const pendingUi = this.pendingUi.get(turn.id);
      this.pendingUi.delete(turn.id);
      if (!trimmedFinal && pendingUi) content = "Виджет готов.";
      const saved = this.store.appendMessage({
        conversationId: turn.conversationId,
        turnId: turn.id,
        role: "assistant",
        content,
        ...(turnUserMessage ? { replyToMessageId: turnUserMessage.id } : {}),
        threadRootId: turn.threadRootId ?? null,
        ...(pendingUi !== undefined ? { ui: pendingUi } : {}),
        ...(context.memoryCitations?.length ? { metadata: { citations: context.memoryCitations } } : {}),
      });
      this.evolution?.emit({
        event_type: "message_sent",
        severity: "INFO",
        conversation_id: turn.conversationId,
        turn_id: turn.id,
        message_id: saved.id,
        channel: "pwa",
        message_role: "assistant",
        message_text: content,
      });
      if (turn.channel === "pwa" && conversation?.kind !== "group" && this.store.getNotificationPreferences(turn.userId).personalMessages) {
        this.store.createNotification({
          tenantId: turn.tenantId,
          userId: turn.userId,
          kind: "chat",
          channels: ["webpush"],
          payload: {
            title: "Гриша",
            body: content.slice(0, 160),
            url: `/app/?conversation=${encodeURIComponent(turn.conversationId)}`,
            tag: `assistant:${saved.id}`,
            data: { conversationId: turn.conversationId, messageId: saved.id },
          },
          idempotencyKey: `assistant:${saved.id}:${turn.userId}`,
        });
      }
      if (conversation?.kind === "group") {
        const room = this.store.getRoom(turn.conversationId, turn.tenantId);
        const threadRootId = saved.threadRootId ?? turnUserMessage?.threadRootId;
        if (room) {
          notifyRoomMessage(this.store, {
            tenantId: turn.tenantId,
            room,
            message: { ...saved, authorType: "assistant" },
            actorDisplayName: "Гриша",
            ...(threadRootId ? { threadRootId } : {}),
          });
        }
      }
      await compactConversation({
        store: this.store,
        tenantId: turn.tenantId,
        userId: turn.userId,
        conversationId: turn.conversationId,
        turnId: turn.id,
      });
      await this.captureMemoryFromTurn(turn, turnUserMessage?.content ?? "", content);
      this.store.appendEvent(turn.id, "message.completed", { messageId: saved.id, content, ...(pendingUi !== undefined ? { ui: pendingUi } : {}) });
      this.store.appendEvent(turn.id, "done", { status: "completed", ...(budgetStopped ? { budgetExceeded: true } : {}) });
      this.store.finishTurn(turn.id, "completed");
      this.recordAssignmentProgress(turn.id, "completed");
      if (!this.telemetry) this.evolution?.emit({
        event_type: "turn_finished",
        severity: "INFO",
        conversation_id: turn.conversationId,
        turn_id: turn.id,
        agent_mode: context.mode,
        provider: runtime.config.kind,
        duration_ms: Date.now() - startedAt,
        tokens_in: undefined,
        tokens_out: undefined,
        metadata: { status: "completed", budget_stopped: budgetStopped, iterations: iterationsRun, had_tool_calls: hadToolCalls },
      });
      if (this.telemetry) {
        const correlation = this.correlationForTurn(turn);
        const checks = [
          { name: "assistant_message_saved", required: true, ok: Boolean(saved.id) },
          { name: "non_empty_response", required: true, ok: content.trim().length > 0 },
        ];
        this.telemetry.finishTask({
          taskId: turn.id,
          correlation,
          outcome: checks.every((check) => check.ok) ? "success" : "partial",
          ...(checks.every((check) => check.ok) ? {} : { reasonCategory: "execution_failure" }),
          durationMs: Date.now() - startedAt,
          taskKind: "turn",
          expectedContractId: "turn.complete.v1",
          actualResultRef: `message:${saved.id}`,
          safeSummary: content.slice(0, 300),
          checks,
        });
        this.telemetry.verifyTask({
          taskId: turn.id,
          correlation,
          contractId: "turn.complete.v1",
          verified: checks.every((check) => check.ok),
          outcome: checks.every((check) => check.ok) ? "success" : "partial",
          checks,
        });
        this.telemetry.finishTurn({
          correlation,
          status: "completed",
          durationMs: Date.now() - startedAt,
          mode: context.mode,
          provider: runtime.config.kind,
          budgetStopped,
          iterations: iterationsRun,
          hadToolCalls,
        });
      }
    } catch (error) {
      if (this.store.getTurn(turn.id)?.status === "cancelled") {
        if (this.telemetry) {
          const correlation = this.correlationForTurn(turn);
          this.telemetry.emit({
            eventName: "task.cancelled",
            correlation,
            attributes: { outcome: "cancelled", reason_category: "user_cancelled", task_kind: "turn" },
          });
          this.telemetry.finishTurn({ correlation, status: "cancelled", durationMs: Date.now() - startedAt, mode: context.mode, provider: runtime.config.kind });
        }
        return;
      }
      if (
        error instanceof ProviderError &&
        error.errorClass === "context_overflow" &&
        turn.attempts < 3
      ) {
        const compacted = await compactConversation({
          store: this.store,
          tenantId: turn.tenantId,
          userId: turn.userId,
          conversationId: turn.conversationId,
          turnId: turn.id,
          force: true,
          reason: "context_overflow",
        });
        if (compacted.compacted && this.store.requeueTurnForRetry(turn.id, 0)) {
          this.store.appendEvent(turn.id, "queue.updated", { reason: "context_overflow_compacted", attempts: turn.attempts });
          return;
        }
      }
      if (error instanceof ProviderLimitError) {
        this.store.appendEvent(turn.id, "turn.failed", { error: error.limit });
        this.store.appendEvent(turn.id, "done", { status: "failed", error: error.limit });
        this.store.finishTurn(turn.id, "failed", error.limit);
        if (this.telemetry) {
          const correlation = this.correlationForTurn(turn);
          this.telemetry.finishTask({
            taskId: turn.id,
            correlation,
            outcome: "failed",
            reasonCategory: "budget_exhausted",
            durationMs: Date.now() - startedAt,
            taskKind: "turn",
            expectedContractId: "turn.complete.v1",
            safeSummary: error.limit.slice(0, 300),
          });
          this.telemetry.finishTurn({
            correlation,
            status: "failed",
            durationMs: Date.now() - startedAt,
            mode: context.mode,
            provider: runtime.config.kind,
            errorMessage: error.limit,
          });
        }
        return;
      }
      const message = error instanceof ProviderError ? error.message : error instanceof Error ? error.message : "turn_failed";
      const causeCode = error instanceof ProviderError ? error.causeCode : undefined;
      this.store.appendEvent(turn.id, "turn.failed", { error: message, ...(causeCode ? { causeCode } : {}) });
      this.store.appendEvent(turn.id, "done", { status: "failed", error: message });
      this.store.finishTurn(turn.id, "failed", message);
      if (!this.telemetry) this.evolution?.emit({
        event_type: "error",
        severity: "ERROR",
        conversation_id: turn.conversationId,
        turn_id: turn.id,
        provider: runtime.config.kind,
        error_type: error instanceof ProviderError ? error.errorClass ?? "provider_error" : error instanceof Error ? error.name : "turn_error",
        error_message: message,
        metadata: {
          ...(causeCode ? { cause_code: causeCode } : {}),
          ...(error instanceof ProviderError && error.details ? { details: error.details } : {}),
        },
      });
      if (!this.telemetry) this.evolution?.emit({
        event_type: "turn_finished",
        severity: "INFO",
        conversation_id: turn.conversationId,
        turn_id: turn.id,
        agent_mode: context.mode,
        provider: runtime.config.kind,
        duration_ms: Date.now() - startedAt,
        metadata: { status: "failed", error_message: message, ...(causeCode ? { cause_code: causeCode } : {}) },
      });
      if (this.telemetry) {
        const correlation = this.correlationForTurn(turn);
        this.telemetry.finishTask({
          taskId: turn.id,
          correlation,
          outcome: "failed",
          reasonCategory: causeCode === "rate_limit" ? "external_service_failure" : "execution_failure",
          durationMs: Date.now() - startedAt,
          taskKind: "turn",
          expectedContractId: "turn.complete.v1",
          safeSummary: message.slice(0, 300),
        });
        this.telemetry.finishTurn({
          correlation,
          status: "failed",
          durationMs: Date.now() - startedAt,
          mode: context.mode,
          provider: runtime.config.kind,
          errorMessage: message,
        });
      }
      if (error instanceof ProviderError) {
        this.store.appendAudit({ tenantId: turn.tenantId, userId: turn.userId, action: "turn.failed", targetType: "turn", targetId: turn.id, meta: { errorClass: error.errorClass } });
      }
    } finally {
      this.telemetryCorrelations.delete(turn.id);
      this.liveTurnTools.delete(turn.id);
      flushDelta();
      clearInterval(cancelWatch);
      clearInterval(leaseWatch);
      cancelRegistry.unregister(`turn:${turn.id}`);
    }
  }
}
