/**
 * OpenAI-compatible HTTP provider adapter with deterministic error
 * classification (`usage_limit`, `auth`, `context_overflow`, `transient`).
 */
import {
  DEFAULT_CAPABILITIES,
  ProviderError,
  classifyProviderError,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderPromptRequest,
  type ProviderPromptResult,
} from "./types.js";

export interface HttpProviderAdapterOptions {
  id: string;
  kind?: string;
  baseUrl?: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
  capabilities?: Partial<ProviderCapabilities>;
  timeoutMs?: number;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class HttpProviderAdapter implements ProviderAdapter {
  readonly id: string;
  readonly kind: string;
  readonly capabilities: ProviderCapabilities;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: HttpProviderAdapterOptions) {
    this.id = options.id;
    this.kind = options.kind ?? "http";
    this.capabilities = { ...DEFAULT_CAPABILITIES, ...options.capabilities };
    this.baseUrl = (options.baseUrl ?? "https://api.deepseek.com").replace(/\/+$/, "");
    this.apiKey = options.apiKey ?? "";
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  async prompt(request: ProviderPromptRequest): Promise<ProviderPromptResult> {
    if (!this.apiKey) {
      throw new ProviderError("provider api key is not configured", "auth");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const signal = request.signal ?? controller.signal;
    try {
      const res = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages,
          max_tokens: request.maxTokens,
          temperature: request.temperature,
        }),
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const resetHeader =
          typeof res.headers?.get === "function" ? res.headers.get("x-ratelimit-reset-requests") : null;
        throw new ProviderError(
          `provider http ${res.status}: ${body.slice(0, 200)}`,
          classifyProviderError({ status: res.status, message: body }),
          { status: res.status, resetAt: resetHeader ?? undefined },
        );
      }
      const json = (await res.json()) as ChatCompletionResponse;
      const content = json.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new ProviderError("provider returned empty content", "transient");
      }
      return {
        text: content,
        finishReason: json.choices?.[0]?.finish_reason,
        usage: {
          inputTokens: json.usage?.prompt_tokens,
          outputTokens: json.usage?.completion_tokens,
        },
      };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new ProviderError(message, classifyProviderError(err), { cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  async healthCheck(): Promise<{ ok: boolean; status: "configured" | "not_configured"; passive: true }> {
    return {
      ok: this.apiKey.length > 0,
      status: this.apiKey.length > 0 ? "configured" : "not_configured",
      passive: true,
    };
  }
}

export function createHttpProviderAdapter(options: HttpProviderAdapterOptions): HttpProviderAdapter {
  return new HttpProviderAdapter(options);
}
