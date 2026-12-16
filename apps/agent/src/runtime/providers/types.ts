/**
 * ProviderAdapter boundary (Griha 3.0).
 *
 * Orchestration and routing read declared capabilities, never provider names.
 * Adapters translate native provider protocols/errors into one surface.
 */
export type ProviderErrorClass =
  | "usage_limit"
  | "auth"
  | "context_overflow"
  | "transient"
  | "unknown";

export interface ProviderCapabilities {
  streaming: boolean;
  tools: boolean;
  vision: boolean;
  steer: boolean;
  cancel: boolean;
  rollback: boolean;
  maxContextTokens?: number;
}

export interface ProviderMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ProviderPromptRequest {
  model: string;
  messages: ProviderMessage[];
  maxTokens?: number;
  temperature?: number;
  sessionId?: string;
  signal?: AbortSignal;
}

export interface ProviderPromptResult {
  text: string;
  finishReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface ProviderHealth {
  ok: boolean;
  status: "configured" | "not_configured";
  /** Health checks are passive: they never open a provider session. */
  passive: true;
}

export interface ProviderAdapter {
  readonly id: string;
  readonly kind: string;
  readonly capabilities: ProviderCapabilities;
  prompt(request: ProviderPromptRequest): Promise<ProviderPromptResult>;
  cancel?(sessionId: string): Promise<void>;
  healthCheck(): Promise<ProviderHealth>;
}

export class ProviderError extends Error {
  readonly errorClass: ProviderErrorClass;
  readonly status?: number;
  readonly resetAt?: string;

  constructor(
    message: string,
    errorClass: ProviderErrorClass,
    options: { status?: number; resetAt?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ProviderError";
    this.errorClass = errorClass;
    this.status = options.status;
    this.resetAt = options.resetAt;
  }
}

export const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  streaming: false,
  tools: false,
  vision: false,
  steer: false,
  cancel: true,
  rollback: false,
};

export function shouldFallback(errorClass: ProviderErrorClass): boolean {
  return errorClass === "usage_limit" || errorClass === "transient";
}

interface ErrorLike {
  status?: number;
  statusCode?: number;
  message?: string;
  response?: { status?: number };
}

const CONTEXT_OVERFLOW = /context (length|window|overflow)|maximum context|too many tokens|prompt is too long/i;
const USAGE_LIMIT = /quota|rate.?limit|usage.?limit|insufficient_quota|too many requests|429/i;
const AUTH = /unauthori[sz]ed|forbidden|invalid api key|401|403/i;
const TRANSIENT = /timeout|timed out|ECONN|ENOTFOUND|EAI_AGAIN|socket|network|fetch failed|5\d\d/i;

/** Deterministic classification shared by adapters and fallback-chain. */
export function classifyProviderError(err: unknown): ProviderErrorClass {
  const e = (err ?? {}) as ErrorLike;
  const status = e.status ?? e.statusCode ?? e.response?.status;
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "usage_limit";
  if (typeof status === "number" && status >= 500) return "transient";
  const message = e.message ?? String(err ?? "");
  if (CONTEXT_OVERFLOW.test(message)) return "context_overflow";
  if (USAGE_LIMIT.test(message)) return "usage_limit";
  if (AUTH.test(message)) return "auth";
  if (TRANSIENT.test(message)) return "transient";
  return "unknown";
}
