import {
  defaultProviderUrlPolicy,
  validateProviderBaseUrl,
  type ProviderUrlPolicy,
} from "@griha/providers";

export interface EmbeddingProvider {
  readonly id: string;
  readonly model: string;
  embed(text: string): Promise<number[]>;
  embedBatch(texts: string[]): Promise<number[][]>;
}

export class EmbeddingProviderError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(code: string, options: { status?: number; retryable?: boolean; cause?: unknown } = {}) {
    super(code, { cause: options.cause });
    this.name = "EmbeddingProviderError";
    this.code = code;
    this.status = options.status;
    this.retryable = options.retryable === true;
  }
}

export class HashingEmbeddingProvider implements EmbeddingProvider {
  readonly id = "hashing";
  readonly model: string;

  constructor(readonly dimensions = 384) {
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new EmbeddingProviderError("embeddings_dim_invalid", { retryable: false });
    }
    this.model = `hashing-${dimensions}`;
  }

  async embed(text: string): Promise<number[]> {
    const vec = new Float32Array(this.dimensions);
    const tokens = text
      .toLowerCase()
      .split(/[^\p{L}\p{N}_]+/u)
      .filter(Boolean);
    for (const token of tokens) {
      let hash = 0x811c9dc5;
      for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
      }
      hash >>>= 0;
      const idx = hash % this.dimensions;
      vec[idx] += ((hash >>> 16) & 1) === 0 ? 1 : -1;
    }
    let norm = 0;
    for (let i = 0; i < this.dimensions; i++) norm += vec[i]! * vec[i]!;
    norm = Math.sqrt(norm);
    if (norm > 0) {
      for (let i = 0; i < this.dimensions; i++) vec[i] = vec[i]! / norm;
    }
    return Array.from(vec);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    return Promise.all(texts.map((text) => this.embed(text)));
  }
}

export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly id = "openai-compatible";
  readonly model: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly opts: {
      baseUrl: string;
      apiKey: string;
      model: string;
      dimensions?: number;
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
      policy?: ProviderUrlPolicy;
    },
  ) {
    this.baseUrl = validateProviderBaseUrl(opts.baseUrl, opts.policy ?? defaultProviderUrlPolicy());
    this.model = opts.model;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  async embed(text: string): Promise<number[]> {
    const vectors = await this.embedBatch([text]);
    const vector = vectors[0];
    if (!vector) throw new EmbeddingProviderError("embeddings_invalid_response", { retryable: false });
    return vector;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await fetchImpl(`${this.baseUrl}/embeddings`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: this.model,
            input: texts,
            ...(this.opts.dimensions ? { dimensions: this.opts.dimensions } : {}),
          }),
          signal: controller.signal,
          redirect: "manual",
        });
      } catch (error) {
        if (timedOut) throw new EmbeddingProviderError("embeddings_timeout", { retryable: true, cause: error });
        throw new EmbeddingProviderError("embeddings_network_error", { retryable: true, cause: error });
      }
      if (!res.ok) {
        await res.text().catch(() => "");
        const status = res.status;
        throw new EmbeddingProviderError(`embeddings_http_${status}`, {
          status,
          retryable: status === 429 || status >= 500,
        });
      }
      let parsed: unknown;
      try {
        parsed = await res.json();
      } catch (error) {
        throw new EmbeddingProviderError("embeddings_invalid_response", { retryable: false, cause: error });
      }
      if (!parsed || typeof parsed !== "object" || !("data" in parsed) || !Array.isArray(parsed.data)) {
        throw new EmbeddingProviderError("embeddings_invalid_response", { retryable: false });
      }
      const data: unknown[] = parsed.data;
      const rows = data.map((entry, index) => {
        if (!entry || typeof entry !== "object" || !("embedding" in entry)) {
          throw new EmbeddingProviderError("embeddings_invalid_response", { retryable: false });
        }
        const embeddingRaw = entry.embedding;
        if (!Array.isArray(embeddingRaw) || embeddingRaw.length === 0) {
          throw new EmbeddingProviderError("embeddings_invalid_response", { retryable: false });
        }
        const embedding: number[] = [];
        for (const value of embeddingRaw) {
          if (typeof value !== "number" || !Number.isFinite(value)) {
            throw new EmbeddingProviderError("embeddings_invalid_response", { retryable: false });
          }
          embedding.push(value);
        }
        const position = "index" in entry && typeof entry.index === "number" ? entry.index : index;
        return { position, embedding };
      });
      rows.sort((a, b) => a.position - b.position);
      const vectors = rows.map((row) => row.embedding);
      if (vectors.length !== texts.length) {
        throw new EmbeddingProviderError("embeddings_invalid_response", { retryable: false });
      }
      return vectors;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function createEmbeddingProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: typeof fetch,
): EmbeddingProvider {
  const dimRaw = Number(env.GRIHA_EMBEDDINGS_DIM);
  const dimensions = Number.isInteger(dimRaw) && dimRaw > 0 ? dimRaw : 384;
  const provider = (env.GRIHA_EMBEDDINGS_PROVIDER ?? "").trim().toLowerCase();
  if (provider === "mock" || provider === "hashing") return new HashingEmbeddingProvider(dimensions);
  const baseUrl = env.GRIHA_EMBEDDINGS_BASE_URL?.trim();
  if (!baseUrl) {
    if (provider && provider !== "openai" && provider !== "openai_compatible") {
      throw new EmbeddingProviderError("embeddings_provider_unknown", { retryable: false });
    }
    if (provider === "openai" || provider === "openai_compatible") {
      throw new EmbeddingProviderError("embeddings_base_url_required", { retryable: false });
    }
    return new HashingEmbeddingProvider(dimensions);
  }
  const timeoutRaw = Number(env.GRIHA_EMBEDDINGS_TIMEOUT_MS);
  return new OpenAiCompatibleEmbeddingProvider({
    baseUrl,
    apiKey: env.GRIHA_EMBEDDINGS_API_KEY?.trim() ?? "",
    model: env.GRIHA_EMBEDDINGS_MODEL?.trim() || "text-embedding-3-small",
    dimensions,
    timeoutMs: Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.floor(timeoutRaw) : 30_000,
    ...(fetchImpl ? { fetchImpl } : {}),
    policy: defaultProviderUrlPolicy(env),
  });
}
