import type { RetryPolicy } from "../contracts/graph.js";

export type RetryCategory =
  | "model_timeout"
  | "model_rate_limit"
  | "http_read_5xx"
  | "external_write_unknown"
  | "financial_or_communication_unknown"
  | "schema_policy_permission"
  | "approval_timeout"
  | "provider_invalid_request";

export interface RetryDecision {
  readonly retry: boolean;
  readonly delayMs: number;
  readonly category: RetryCategory;
  readonly maxAttempts: number;
  readonly reason: string;
}

export function classifyRetry(input: {
  readonly code?: string;
  readonly sideEffect?: string;
  readonly status?: number;
}): RetryCategory {
  const code = (input.code ?? "").toLowerCase();
  if (code.includes("timeout") && code.includes("model")) return "model_timeout";
  if (code.includes("rate_limit") || code.includes("429") || input.status === 429) return "model_rate_limit";
  if (code.includes("approval") && (code.includes("timeout") || code.includes("expired"))) return "approval_timeout";
  if (code.includes("invalid_request") || input.status === 400) return "provider_invalid_request";
  if (
    code.includes("schema") ||
    code.includes("policy") ||
    code.includes("permission") ||
    code.includes("scope_denied") ||
    code.includes("forbidden") ||
    code.includes("validation")
  ) {
    return "schema_policy_permission";
  }
  if (input.sideEffect === "financial" || input.sideEffect === "communication") return "financial_or_communication_unknown";
  if (input.sideEffect === "external") return "external_write_unknown";
  if (input.status && input.status >= 500) return "http_read_5xx";
  if (code.includes("5xx") || code.includes("upstream") || code.includes("unavailable")) return "http_read_5xx";
  if (code.includes("timeout")) return "model_timeout";
  return "schema_policy_permission";
}

export function retryDelay(attempt: number, policy: RetryPolicy, random: () => number = Math.random): number {
  const exponent = Math.max(0, attempt - 1);
  const raw = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** exponent);
  if (!policy.jitter) return raw;
  const jitter = raw * 0.25 * random();
  return Math.round(raw + jitter);
}

export function decideRetry(input: {
  readonly attempt: number;
  readonly policy: RetryPolicy;
  readonly code?: string;
  readonly sideEffect?: string;
  readonly status?: number;
  readonly retryOn?: readonly string[];
  readonly random?: () => number;
}): RetryDecision {
  const category = classifyRetry(input);
  const maxAttempts = Math.max(1, input.policy.maxAttempts);
  const retryableCategory =
    category === "model_timeout" ||
    category === "model_rate_limit" ||
    category === "http_read_5xx";
  const retryOnAllow = input.retryOn?.length ? input.retryOn.includes(input.code ?? "") : true;
  if (input.retryOn?.length) {
    return {
      retry: retryOnAllow && input.attempt < maxAttempts,
      delayMs: retryOnAllow && input.attempt < maxAttempts ? retryDelay(input.attempt, input.policy, input.random) : 0,
      category,
      maxAttempts,
      reason: retryOnAllow ? "retry_on_match" : "retry_on_miss",
    };
  }
  const retry = retryableCategory && input.attempt < maxAttempts;
  return {
    retry,
    delayMs: retry ? retryDelay(input.attempt, input.policy, input.random) : 0,
    category,
    maxAttempts,
    reason: retry ? "retryable_error" : `no_retry:${category}`,
  };
}
