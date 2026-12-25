import type { ModelRole, ProviderConfig } from "@griha/secretary-core";

export type ProviderErrorClass = "usage_limit" | "auth" | "context_overflow" | "transient" | "unknown";

export class ProviderError extends Error {
  readonly errorClass: ProviderErrorClass;
  readonly status?: number;
  readonly retryAfterSec?: number;
  readonly causeCode?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    errorClass: ProviderErrorClass,
    options: {
      status?: number;
      retryAfterSec?: number;
      cause?: unknown;
      causeCode?: string;
      details?: Record<string, unknown>;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ProviderError";
    this.errorClass = errorClass;
    this.status = options.status;
    this.retryAfterSec = options.retryAfterSec;
    this.causeCode = options.causeCode;
    this.details = options.details;
  }
}

export interface ChatImage {
  dataUrl: string;
  detail?: "low" | "high" | "original" | "auto";
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: ChatImage[];
  name?: string;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
}

export interface ToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatRequest {
  config: ProviderConfig;
  apiKey: string;
  role?: ModelRole;
  model?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ChatChunk {
  type: "text" | "tool_call" | "usage" | "done";
  text?: string;
  toolCall?: { id: string; name: string; arguments: string };
  usage?: { inputTokens?: number; outputTokens?: number; cacheHitTokens?: number; cacheWriteTokens?: number };
}

export interface ProviderAdapter {
  readonly kind: string;
  chat(req: ChatRequest): AsyncIterable<ChatChunk>;
  healthCheck(config: ProviderConfig, apiKey: string, fetchImpl?: typeof fetch): Promise<{ ok: boolean; message?: string }>;
}

export interface ProviderUsage {
  inputTokens?: number;
  outputTokens?: number;
}
