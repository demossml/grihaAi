import type { ModelRole, ProviderConfig, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import {
  createProviderAdapter,
  resolveHarnessProfile,
  estimateCostUsd,
  estimateCostUsdDetailed,
  isModelPriced,
  promptCachePolicyVersion,
  ProviderError,
  resolveModel,
  resolvePromptCachePolicy,
  type ChatMessage,
  type ToolDefinition,
} from "@griha/providers";
import type { ProviderService } from "../providers/service.js";
import { BoundaryGuard } from "@griha/core";
import { recordBoundaryAudit } from "./boundary-audit.js";
import { estimateTokens } from "./context-builder.js";
import { computePromptMetrics } from "./token-efficiency.js";

export interface ProviderCallUsage {
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** Raised when provider-level limits (rpm / daily tokens / monthly cost) block the call. */
export class ProviderLimitError extends Error {
  readonly limit: string;
  constructor(limit: string) {
    super(limit);
    this.name = "ProviderLimitError";
    this.limit = limit;
  }
}

export interface ProviderCallAttribution {
  tenantId: string;
  /** Author of the message — usage traceability. */
  userId: string;
  /** Who pays for the call (group chat owner); defaults to userId. */
  billingUserId?: string;
  conversationId?: string;
  turnId?: string;
  jobId?: string;
  providerConfigId?: string;
  mode?: string;
  contextTokens?: number;
  summaryTokens?: number;
  memoryTokens?: number;
  toolSchemaTokens?: number;
}

export interface RunProviderCallOptions {
  providers: ProviderService;
  store: SecretaryStore;
  config: ProviderConfig;
  apiKey: string;
  /** Billing user used for provider limits. */
  user: User;
  role?: ModelRole;
  model?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  temperature?: number;
  maxTokens: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  attribution: ProviderCallAttribution;
  onText?: (text: string) => void;
  onToolCall?: (toolCall: { id: string; name: string; arguments: string }) => void;
}

export interface ProviderCallResult {
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  usage: ProviderCallUsage;
  model: string;
  costUsd: number;
  estimated: boolean;
}

/** Conservative image token estimate (R-20/R-21): low detail ~300, default/high ~1100 tokens. */
export function estimateImageTokens(messages: ChatMessage[]): number {
  let tokens = 0;
  for (const message of messages) {
    for (const image of message.images ?? []) {
      tokens += image.detail === "low" ? 300 : 1100;
    }
  }
  return tokens;
}

/**
 * Estimate prompt tokens from the actual payload (all messages incl. tool results,
 * tool schemas, images) — R-20. Async tools/results from later iterations are part of
 * `messages` by the time each call is made, so every iteration is estimated separately.
 */
export function estimateInputTokens(messages: ChatMessage[], tools: ToolDefinition[] | undefined): number {
  let cyrillic = 0;
  let latin = 0;
  let structural = 0;
  const countText = (text: string) => {
    for (const ch of text) {
      if (/[А-Яа-яЁё]/.test(ch)) cyrillic++;
      else latin++;
    }
  };
  for (const message of messages) {
    countText(message.content ?? "");
    if (message.tool_calls) structural += JSON.stringify(message.tool_calls).length;
  }
  if (tools?.length) structural += JSON.stringify(tools).length;
  // Cyrillic ~3 chars/token, Latin/JSON ~4 (conservative, R-20).
  const tokens = Math.ceil(cyrillic / 3) + Math.ceil(latin / 4) + Math.ceil(structural / 4);
  return Math.max(1, tokens) + estimateImageTokens(messages);
}

/**
 * Single entry point for every LLM call (R-06).
 * - checks provider limits before the request;
 * - guarantees a provider_usage row in `finally` (cancel, error, partial stream);
 * - computes costUsd (R-07) and marks estimated rows when usage was not reported;
 * - enforces maxTokens so no call falls back to the vendor default.
 */
function providerRetries(): number {
  const env = (process.env.GRIHA_PROVIDER_RETRIES ?? "").trim();
  if (env === "") return 2;
  const raw = Number(env);
  if (!Number.isFinite(raw)) return 2;
  return Math.min(2, Math.max(0, Math.floor(raw)));
}

export async function runProviderCall(options: RunProviderCallOptions): Promise<ProviderCallResult> {
  const { providers, store, config, apiKey, user, attribution } = options;
  // R-27: a provider that hit 429/Retry-After stays in cooldown (persisted in SQLite)
  // until the announced time — no request is attempted during cooldown.
  const cooldown = store.getProviderCooldown(config.id);
  if (cooldown) throw new ProviderLimitError("provider_cooldown");
  const model = options.model ?? resolveModel(config, options.role ?? "main");
  const adapter = createProviderAdapter(config);
  const localKinds = new Set(["mock", "ollama", "llama.cpp", "llamacpp", "vllm", "local"]);
  let outboundMessages = options.messages;
  if (!localKinds.has(config.kind)) {
    const guard = new BoundaryGuard();
    // V4-07: аудит пишется по каждому сообщению с находками (recordBoundaryAudit сам
    // пропускает чистые сканы), а не только по первому сообщению разговора.
    const auditTarget = {
      tenantId: attribution.tenantId,
      userId: attribution.userId,
      ...(attribution.turnId ? { turnId: attribution.turnId } : {}),
      ...(attribution.conversationId ? { conversationId: attribution.conversationId } : {}),
    };
    outboundMessages = options.messages.map((message) => {
      if (typeof message.content !== "string" || !message.content) return message;
      const scan = guard.scanOutbound(message.content, "llm_cloud");
      recordBoundaryAudit(store, auditTarget, scan, { destination: "llm_cloud", direction: "llm_cloud" });
      if (scan.blocked) {
        throw new Error("boundary_blocked");
      }
      return scan.redacted ? { ...message, content: scan.content } : message;
    });
  }
  const reported: ProviderCallUsage = { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const harness = resolveHarnessProfile({ providerKind: config.kind, ...(model ? { model } : {}) });
  const effectiveMaxTokens = harness.maxOutputTokens ? Math.min(options.maxTokens, harness.maxOutputTokens) : options.maxTokens;
  const cachePolicy = resolvePromptCachePolicy({
    providerKind: config.kind,
    ...(model ? { model } : {}),
    stored: store.listProviderCachePolicies(attribution.tenantId, config.kind),
    env: process.env,
  });
  let usageReported = false;
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
  let text = "";
  let attempted = false;
  let finished = false;
  let retryCount = 0;
  const callStartedAt = Date.now();
  let firstTokenAt: number | null = null;
  let recorded: { usage: ProviderCallUsage; costUsd: number; estimated: boolean } | null = null;
  const promptMetrics = computePromptMetrics(outboundMessages, options.tools);
  // V4-15: проверка лимитов и занятие RPM-слота — атомарно и непосредственно перед вызовом;
  // слот освобождается в finally только при неуспешном вызове (свой slotId).
  const limitCheck = providers.checkLimitsWithSlot(user, config);
  if (limitCheck.error) throw new ProviderLimitError(limitCheck.error);
  const acquiredSlotId = limitCheck.slotId;
  let rpmSlotActive = acquiredSlotId !== undefined;
  const releaseRpmSlot = (): void => {
    if (!rpmSlotActive || acquiredSlotId === undefined) return;
    rpmSlotActive = false;
    providers.releaseRpmSlot(acquiredSlotId);
  };
  let callCompleted = false;
  try {
    attempted = true;
    const maxRetries = providerRetries();
    let attempt = 0;
    for (;;) {
      let started = false;
      try {
        for await (const chunk of adapter.chat({
          config,
          apiKey,
          ...(options.role ? { role: options.role } : {}),
          model,
          messages: outboundMessages,
          ...(options.tools?.length ? { tools: options.tools } : {}),
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
          maxTokens: effectiveMaxTokens,
          ...(options.signal ? { signal: options.signal } : {}),
          timeoutMs: options.timeoutMs ?? Number(process.env.GRIHA_PROVIDER_TIMEOUT_MS ?? 120_000),
          idleTimeoutMs: options.idleTimeoutMs ?? Number(process.env.GRIHA_PROVIDER_IDLE_TIMEOUT_MS ?? 30_000),
          fetchImpl: providers.getFetchImpl(),
        })) {
          started = true;
          if (chunk.type === "text" && chunk.text) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            text += chunk.text;
            options.onText?.(chunk.text);
          } else if (chunk.type === "tool_call" && chunk.toolCall) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            toolCalls.push(chunk.toolCall);
            options.onToolCall?.(chunk.toolCall);
          } else if (chunk.type === "usage" && chunk.usage) {
            usageReported = true;
            reported.inputTokens += chunk.usage.inputTokens ?? 0;
            reported.outputTokens += chunk.usage.outputTokens ?? 0;
            reported.cacheHitTokens += chunk.usage.cacheHitTokens ?? 0;
            reported.cacheReadTokens = (reported.cacheReadTokens ?? 0) + (chunk.usage.cacheHitTokens ?? 0);
            reported.cacheWriteTokens = (reported.cacheWriteTokens ?? 0) + (chunk.usage.cacheWriteTokens ?? 0);
          }
        }
        finished = true;
        break;
      } catch (error) {
        const providerError = error instanceof ProviderError ? error : null;
        // Rate limits persist a cooldown (Retry-After, or 60 s by default).
        if (providerError && providerError.errorClass === "usage_limit") {
          const seconds = providerError.retryAfterSec ?? 60;
          const until = new Date(Date.now() + Math.max(1, seconds) * 1000).toISOString();
          store.setProviderCooldown(config.id, until, providerError.message);
          store.appendAudit({
            tenantId: attribution.tenantId,
            userId: attribution.userId,
            action: "provider.cooldown",
            targetType: "provider",
            targetId: config.id,
            meta: { until, seconds, reason: providerError.message },
          });
        }
        const retryable = Boolean(providerError && (providerError.errorClass === "transient" || providerError.errorClass === "usage_limit"));
        // Never retry after output started (would double-bill), after auth/context errors,
        // or when the provider asked us to wait (long Retry-After → cooldown instead).
        const longRetryAfter = providerError?.retryAfterSec !== undefined && providerError.retryAfterSec > 2;
        if (!retryable || started || longRetryAfter || attempt >= maxRetries || options.signal?.aborted) {
          throw error;
        }
        attempt++;
        retryCount++;
        const delayMs = 250 * 2 ** (attempt - 1) + Math.floor(Math.random() * 100);
        store.appendAudit({
          tenantId: attribution.tenantId,
          userId: attribution.userId,
          action: "provider.retry",
          targetType: "provider",
          targetId: config.id,
          meta: { attempt, delayMs, error: providerError?.message ?? "provider_error" },
        });
        const signal = options.signal;
        if (signal?.aborted) throw new Error("provider_call_aborted");
        const wait = Promise.withResolvers<void>();
        let timer: NodeJS.Timeout | undefined;
        const onAbort = (): void => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          wait.reject(new Error("provider_call_aborted"));
        };
        timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          wait.resolve();
        }, delayMs);
        signal?.addEventListener("abort", onAbort, { once: true });
        await wait.promise;
        if (signal?.aborted) throw new Error("provider_call_aborted");
      }
    }
    callCompleted = true;
  } finally {
    if (!callCompleted) releaseRpmSlot();
    const hasAnything = usageReported || finished || text.length > 0 || toolCalls.length > 0;
    if (attempted && hasAnything) {
      const inputTokens = usageReported ? reported.inputTokens : estimateInputTokens(options.messages, options.tools);
      const outputTokens = usageReported ? reported.outputTokens : estimateTokens(text || JSON.stringify(toolCalls));
      const cacheReadTokens = Math.max(0, Math.min(inputTokens, usageReported ? (reported.cacheReadTokens ?? reported.cacheHitTokens) : 0));
      const cacheWriteTokens = Math.max(0, Math.min(inputTokens - cacheReadTokens, usageReported ? (reported.cacheWriteTokens ?? 0) : 0));
      const cacheHitTokens = cacheReadTokens;
      const cacheMissTokens = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
      const detailedCost = estimateCostUsdDetailed(model, { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
      const costUsd = detailedCost.costUsd;
      const estimated = !usageReported || !isModelPriced(model);
      const estimateMethod = usageReported ? "provider_usage" : "payload_estimate";
      try {
        store.recordUsage({
          tenantId: attribution.tenantId,
          userId: attribution.userId,
          ...(attribution.billingUserId ? { billingUserId: attribution.billingUserId } : {}),
          ...(attribution.conversationId ? { conversationId: attribution.conversationId } : {}),
          ...(attribution.providerConfigId ? { providerConfigId: attribution.providerConfigId } : {}),
          ...(attribution.turnId ? { turnId: attribution.turnId } : {}),
          ...(attribution.jobId ? { jobId: attribution.jobId } : {}),
          model,
          inputTokens,
          outputTokens,
          costUsd,
          ...(attribution.mode ? { mode: attribution.mode } : {}),
          cacheHitTokens,
          cacheReadTokens,
          cacheWriteTokens,
          cachePolicyVersion: promptCachePolicyVersion(cachePolicy),
          cacheEstimated: !usageReported,
          cacheMissTokens,
          systemHash: promptMetrics.systemHash,
          toolsHash: promptMetrics.toolsHash,
          historyHash: promptMetrics.historyHash,
          volatileHash: promptMetrics.volatileHash,
          toolCalls: promptMetrics.toolCalls,
          toolResultBytes: promptMetrics.toolResultBytes,
          retryCount,
          ...(attribution.contextTokens !== undefined ? { contextTokens: attribution.contextTokens } : {}),
          ...(attribution.summaryTokens !== undefined ? { summaryTokens: attribution.summaryTokens } : {}),
          ...(attribution.memoryTokens !== undefined ? { memoryTokens: attribution.memoryTokens } : {}),
          ...(attribution.toolSchemaTokens !== undefined ? { toolSchemaTokens: attribution.toolSchemaTokens } : {}),
          estimated,
          estimateMethod,
          latencyMs: Math.max(0, Date.now() - callStartedAt),
          ...(firstTokenAt !== null ? { ttftMs: Math.max(0, firstTokenAt - callStartedAt) } : {}),
        });
      } catch (error) {
        // Usage recording must never mask the original call error.
        console.error("[provider-call] recordUsage failed", error instanceof Error ? error.message : String(error));
      }
      recorded = { usage: { inputTokens, outputTokens, cacheHitTokens, cacheReadTokens, cacheWriteTokens }, costUsd, estimated };
    }
  }
  const usage = recorded?.usage ?? reported;
  return {
    text,
    toolCalls,
    usage,
    model,
    costUsd: recorded?.costUsd ?? estimateCostUsd(model, usage),
    estimated: recorded?.estimated ?? !usageReported,
  };
}
