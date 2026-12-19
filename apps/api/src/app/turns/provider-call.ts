import type { ModelRole, ProviderConfig, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import {
  createProviderAdapter,
  estimateCostUsd,
  isModelPriced,
  resolveModel,
  type ChatMessage,
  type ToolDefinition,
} from "@griha/providers";
import type { ProviderService } from "../providers/service.js";
import { estimateTokens } from "./context-builder.js";

export interface ProviderCallUsage {
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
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

function estimateInputTokens(messages: ChatMessage[], tools: ToolDefinition[] | undefined): number {
  let chars = 0;
  for (const message of messages) {
    chars += message.content?.length ?? 0;
    if (message.tool_calls) chars += JSON.stringify(message.tool_calls).length;
  }
  if (tools?.length) chars += JSON.stringify(tools).length;
  return Math.max(1, Math.ceil(chars / 4));
}

/**
 * Single entry point for every LLM call (R-06).
 * - checks provider limits before the request;
 * - guarantees a provider_usage row in `finally` (cancel, error, partial stream);
 * - computes costUsd (R-07) and marks estimated rows when usage was not reported;
 * - enforces maxTokens so no call falls back to the vendor default.
 */
export async function runProviderCall(options: RunProviderCallOptions): Promise<ProviderCallResult> {
  const { providers, store, config, apiKey, user, attribution } = options;
  const limit = providers.checkLimits(user, config);
  if (limit) throw new ProviderLimitError(limit);

  const model = options.model ?? resolveModel(config, options.role ?? "main");
  const adapter = createProviderAdapter(config);
  const reported: ProviderCallUsage = { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0 };
  let usageReported = false;
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
  let text = "";
  let attempted = false;
  let finished = false;
  let recorded: { usage: ProviderCallUsage; costUsd: number; estimated: boolean } | null = null;
  try {
    attempted = true;
    for await (const chunk of adapter.chat({
      config,
      apiKey,
      ...(options.role ? { role: options.role } : {}),
      model,
      messages: options.messages,
      ...(options.tools?.length ? { tools: options.tools } : {}),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      maxTokens: options.maxTokens,
      ...(options.signal ? { signal: options.signal } : {}),
      timeoutMs: options.timeoutMs ?? Number(process.env.GRIHA_PROVIDER_TIMEOUT_MS ?? 120_000),
      idleTimeoutMs: options.idleTimeoutMs ?? Number(process.env.GRIHA_PROVIDER_IDLE_TIMEOUT_MS ?? 30_000),
      fetchImpl: providers.getFetchImpl(),
    })) {
      if (chunk.type === "text" && chunk.text) {
        text += chunk.text;
        options.onText?.(chunk.text);
      } else if (chunk.type === "tool_call" && chunk.toolCall) {
        toolCalls.push(chunk.toolCall);
        options.onToolCall?.(chunk.toolCall);
      } else if (chunk.type === "usage" && chunk.usage) {
        usageReported = true;
        reported.inputTokens += chunk.usage.inputTokens ?? 0;
        reported.outputTokens += chunk.usage.outputTokens ?? 0;
        reported.cacheHitTokens += chunk.usage.cacheHitTokens ?? 0;
      }
    }
    finished = true;
  } finally {
    const hasAnything = usageReported || finished || text.length > 0 || toolCalls.length > 0;
    if (attempted && hasAnything) {
      const inputTokens = usageReported ? reported.inputTokens : estimateInputTokens(options.messages, options.tools);
      const outputTokens = usageReported ? reported.outputTokens : estimateTokens(text || JSON.stringify(toolCalls));
      const cacheHitTokens = usageReported ? reported.cacheHitTokens : 0;
      const costUsd = estimateCostUsd(model, { inputTokens, outputTokens, cacheHitTokens });
      const estimated = !usageReported || !isModelPriced(model);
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
          ...(attribution.contextTokens !== undefined ? { contextTokens: attribution.contextTokens } : {}),
          ...(attribution.summaryTokens !== undefined ? { summaryTokens: attribution.summaryTokens } : {}),
          ...(attribution.memoryTokens !== undefined ? { memoryTokens: attribution.memoryTokens } : {}),
          ...(attribution.toolSchemaTokens !== undefined ? { toolSchemaTokens: attribution.toolSchemaTokens } : {}),
          estimated,
        });
      } catch (error) {
        // Usage recording must never mask the original call error.
        console.error("[provider-call] recordUsage failed", error instanceof Error ? error.message : String(error));
      }
      recorded = { usage: { inputTokens, outputTokens, cacheHitTokens }, costUsd, estimated };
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
