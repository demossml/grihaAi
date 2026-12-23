import type { ProviderConfig } from "@griha/secretary-core";
import { resolveModel } from "./model-roles.js";
import { ProviderError, type ChatChunk, type ChatMessage, type ChatRequest, type ProviderAdapter } from "./types.js";
import { ProviderUrlError, assertPublicHostResolution, validateProviderBaseUrl, providerUrlPolicyForKind } from "./url-policy.js";

export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export function normalizeBaseUrl(config: ProviderConfig): string {
  const raw = config.baseUrl?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  if (config.kind === "deepseek") return DEFAULT_DEEPSEEK_BASE_URL;
  if (config.kind === "openai") return "https://api.openai.com/v1";
  if (config.kind === "ollama") return "http://127.0.0.1:11434/v1";
  return DEFAULT_DEEPSEEK_BASE_URL;
}

function chatUrl(baseUrl: string): string {
  if (/\/chat\/completions$/.test(baseUrl)) return baseUrl;
  return `${baseUrl}/chat/completions`;
}

/** Cache-hit tokens as reported by DeepSeek (`prompt_cache_hit_tokens`) or OpenAI (`prompt_tokens_details.cached_tokens`). */
function readCacheHitTokens(usage: Record<string, unknown>): number | undefined {
  if (typeof usage.prompt_cache_hit_tokens === "number") return usage.prompt_cache_hit_tokens;
  const details = usage.prompt_tokens_details as Record<string, unknown> | undefined;
  if (details && typeof details.cached_tokens === "number") return details.cached_tokens;
  return undefined;
}

/**
 * R-19: DeepSeek thinking mode is ON by default for deepseek-v4-pro/deepseek-flash (V4.x),
 * which adds hidden reasoning output tokens to the request. Hidden reasoning counts
 * toward max_tokens; with the dialogue output cap (300/600), it can consume the whole
 * budget and return empty content. Disable it for operational roles (main/fast/vision);
 * only the explicit "reasoning" role keeps the provider default.
 * Opt-out: GRIHA_THINKING_DISABLE=0.
 */
function thinkingPayload(config: ProviderConfig, role: ChatRequest["role"]): Record<string, unknown> {
  if (config.kind !== "deepseek") return {};
  if (process.env.GRIHA_THINKING_DISABLE === "0") return {};
  if (role === "reasoning") return {};
  return { thinking: { type: "disabled" } };
}

function extractCauseCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("code" in error && typeof error.code === "string") return error.code;
  if ("cause" in error && error.cause && typeof error.cause === "object" && "code" in error.cause && typeof error.cause.code === "string") {
    return error.cause.code;
  }
  return undefined;
}

function parseRetryAfter(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  return undefined;
}

function classifyStatus(status: number, body: string, retryAfterSec?: number): ProviderError {
  const lower = body.toLowerCase();
  const options = { status, ...(retryAfterSec !== undefined ? { retryAfterSec } : {}) };
  if (/context (length|window|overflow)|maximum context|too many tokens|prompt is too long/.test(lower)) {
    return new ProviderError("context_overflow", "context_overflow", options);
  }
  if (status === 401 || status === 403) return new ProviderError("provider_auth_failed", "auth", options);
  if (status === 429) return new ProviderError("provider_rate_limited", "usage_limit", options);
  if (status >= 500) return new ProviderError(`provider_http_${status}`, "transient", options);
  return new ProviderError(`provider_http_${status}`, "unknown", options);
}

function mapMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((m) => ({
    role: m.role,
    content: m.images?.length
      ? [
          ...(m.content ? [{ type: "text", text: m.content }] : []),
          ...m.images.map((image) => ({
            type: "image_url",
            image_url: { url: image.dataUrl, ...(image.detail ? { detail: image.detail } : {}) },
          })),
        ]
      : m.content,
    ...(m.name ? { name: m.name } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
  }));
}

function parseToolCallDeltas(acc: Map<number, { id: string; name: string; arguments: string }>, raw: unknown): void {
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const index = typeof rec.index === "number" ? rec.index : 0;
    const current = acc.get(index) ?? { id: "", name: "", arguments: "" };
    if (typeof rec.id === "string" && rec.id) current.id = rec.id;
    const fn = rec.function;
    if (fn && typeof fn === "object") {
      const f = fn as Record<string, unknown>;
      if (typeof f.name === "string") current.name += f.name;
      if (typeof f.arguments === "string") current.arguments += f.arguments;
    }
    acc.set(index, current);
  }
}

export class OpenAICompatibleAdapter implements ProviderAdapter {
  readonly kind = "openai-compatible";

  async *chat(req: ChatRequest): AsyncIterable<ChatChunk> {
    const { config, apiKey } = req;
    const fetchImpl = req.fetchImpl ?? fetch;
    const model = resolveModel(config, req.role ?? "main", req.model);
    const base = normalizeBaseUrl(config);
    const urlPolicy = providerUrlPolicyForKind(config.kind);
    try {
      validateProviderBaseUrl(base, urlPolicy);
      // R-31: resolve the hostname and refuse private/loopback targets (DNS-based SSRF).
      if (!urlPolicy.allowPrivate) await assertPublicHostResolution(new URL(base).hostname);
    } catch (error) {
      if (error instanceof ProviderUrlError) throw new ProviderError(error.code, "unknown", { cause: error });
      throw error;
    }
    const url = chatUrl(base);
    const payload: Record<string, unknown> = {
      model,
      messages: mapMessages(req.messages),
      stream: true,
      // R-19: ask OpenAI-compatible streamers to emit the final usage chunk.
      stream_options: { include_usage: true },
      ...thinkingPayload(config, req.role),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
      ...(req.tools && req.tools.length ? { tools: req.tools, tool_choice: "auto" } : {}),
    };
    const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : 120_000;
    const idleTimeoutMs = req.idleTimeoutMs && req.idleTimeoutMs > 0 ? req.idleTimeoutMs : 30_000;
    const controller = new AbortController();
    let timedOut: "total" | "idle" | null = null;
    const onExternalAbort = () => controller.abort();
    if (req.signal) {
      if (req.signal.aborted) controller.abort();
      else req.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const totalTimer = setTimeout(() => {
      timedOut = "total";
      controller.abort();
    }, timeoutMs);
    let idleTimer: NodeJS.Timeout | undefined;
    const touchIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = "idle";
        controller.abort();
      }, idleTimeoutMs);
    };
    const cleanup = () => {
      clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
      req.signal?.removeEventListener("abort", onExternalAbort);
    };
    const abortError = (): ProviderError => {
      if (timedOut) return new ProviderError(`provider_timeout_${timedOut}`, "transient");
      if (req.signal?.aborted) return new ProviderError("provider_cancelled", "transient");
      return new ProviderError("provider_aborted", "transient");
    };
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
        redirect: "manual",
      });
    } catch (error) {
      cleanup();
      if (controller.signal.aborted) throw abortError();
      const causeCode = extractCauseCode(error);
      throw new ProviderError("provider_network_error", "transient", {
        cause: error,
        ...(causeCode ? { causeCode } : {}),
        details: { provider: "deepseek-compatible" },
      });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      cleanup();
      throw classifyStatus(res.status, text, parseRetryAfter(res.headers.get("retry-after")));
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!res.body || contentType.includes("application/json")) {
      let data: Record<string, unknown>;
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch (error) {
        cleanup();
        if (controller.signal.aborted) throw abortError();
        const causeCode = extractCauseCode(error);
        throw new ProviderError("provider_network_error", "transient", {
          cause: error,
          ...(causeCode ? { causeCode } : {}),
          details: { provider: "deepseek-compatible", stage: "json" },
        });
      }
      cleanup();
      const choices = Array.isArray(data.choices) ? data.choices : [];
      const first = choices[0] as Record<string, unknown> | undefined;
      const msg = first?.message as Record<string, unknown> | undefined;
      if (msg && typeof msg.content === "string" && msg.content) yield { type: "text", text: msg.content };
      const toolCalls = msg?.tool_calls;
      if (Array.isArray(toolCalls)) {
        for (const raw of toolCalls) {
          const rec = raw as Record<string, unknown>;
          const fn = rec.function as Record<string, unknown> | undefined;
          yield {
            type: "tool_call",
            toolCall: {
              id: typeof rec.id === "string" ? rec.id : `call_${Date.now()}`,
              name: typeof fn?.name === "string" ? fn.name : "",
              arguments: typeof fn?.arguments === "string" ? fn.arguments : "{}",
            },
          };
        }
      }
      const usage = data.usage as Record<string, unknown> | undefined;
      if (usage) {
        yield {
          type: "usage",
          usage: {
            inputTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : undefined,
            outputTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined,
            ...(readCacheHitTokens(usage) !== undefined ? { cacheHitTokens: readCacheHitTokens(usage) } : {}),
          },
        };
      }
      yield { type: "done" };
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const toolAcc = new Map<number, { id: string; name: string; arguments: string }>();
    let usageEmitted: { inputTokens?: number; outputTokens?: number; cacheHitTokens?: number } | undefined;
    let streamError: unknown;
    touchIdle();
    try {
      while (true) {
        const { value, done } = await reader.read();
        touchIdle();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(data) as Record<string, unknown>;
          } catch {
            continue;
          }
          const usage = parsed.usage as Record<string, unknown> | undefined;
          if (usage) {
            usageEmitted = {
              inputTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : undefined,
              outputTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined,
              ...(readCacheHitTokens(usage) !== undefined ? { cacheHitTokens: readCacheHitTokens(usage) } : {}),
            };
          }
          const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
          const choice = choices[0] as Record<string, unknown> | undefined;
          const delta = choice?.delta as Record<string, unknown> | undefined;
          if (delta) {
            if (typeof delta.content === "string" && delta.content) yield { type: "text", text: delta.content };
            if (delta.tool_calls) parseToolCallDeltas(toolAcc, delta.tool_calls);
          }
        }
      }
    } catch (error) {
      streamError = error;
    } finally {
      cleanup();
      reader.releaseLock();
    }
    if (streamError) {
      if (controller.signal.aborted) throw abortError();
      throw new ProviderError("provider_stream_error", "transient", { cause: streamError });
    }
    for (const [, tc] of [...toolAcc.entries()].sort(([a], [b]) => a - b)) {
      if (!tc.name) continue;
      yield {
        type: "tool_call",
        toolCall: { id: tc.id || `call_${Date.now()}`, name: tc.name, arguments: tc.arguments || "{}" },
      };
    }
    if (usageEmitted) yield { type: "usage", usage: usageEmitted };
    yield { type: "done" };
  }

  async healthCheck(config: ProviderConfig, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message?: string }> {
    const base = normalizeBaseUrl(config);
    try {
      validateProviderBaseUrl(base, providerUrlPolicyForKind(config.kind));
    } catch (error) {
      return { ok: false, message: error instanceof ProviderUrlError ? error.code : "base_url_invalid" };
    }
    const url = `${base}/models`;
    try {
      const res = await fetchImpl(url, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(10_000),
        redirect: "manual",
      });
      if (res.ok) return { ok: true };
      const err = classifyStatus(res.status, await res.text().catch(() => ""));
      return { ok: false, message: err.message };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "network_error" };
    }
  }
}
