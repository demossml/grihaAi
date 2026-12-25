/**
 * Model price list (USD per 1M tokens) and cost estimation.
 *
 * Sources (audit evidence 2026-12-19):
 * - DeepSeek V4.1 Flash (deepseek-flash), peak: input cache-miss $0.30, input cache-hit $0.006, output $1.20.
 * - DeepSeek V4 Pro (deepseek-v4-pro): output peak $3.96 (off-peak $1.98). Input prices for v4-pro are not
 *   published in the evidence; they are scaled from the Flash input/output ratio (0.25) and MUST be confirmed
 *   on a live key (owner). Off-peak windows are not applied yet: we always charge the conservative peak price.
 */
export interface ModelPrice {
  /** USD per 1M input tokens that were not served from cache. */
  inputMissPerMillion: number;
  /** USD per 1M input tokens served from cache. */
  inputCacheHitPerMillion: number;
  /** USD per 1M output tokens. */
  outputPerMillion: number;
  /** USD per 1M input tokens written to a provider cache (defaults to miss price). */
  inputCacheWritePerMillion?: number;
}

export const PRICING_VERSION = "2026-12-19.1";

export const MODEL_PRICING: Record<string, ModelPrice> = {
  "deepseek-flash": { inputMissPerMillion: 0.3, inputCacheHitPerMillion: 0.006, outputPerMillion: 1.2 },
  // input for v4-pro is scaled (output ratio 3.96 / 1.20 = 3.3) — confirm on a live key.
  "deepseek-v4-pro": { inputMissPerMillion: 0.99, inputCacheHitPerMillion: 0.02, outputPerMillion: 3.96 },
};

export const PRICING_MODE = "peak" as const;

export function priceForModel(model: string | undefined): ModelPrice | undefined {
  return model ? MODEL_PRICING[model] : undefined;
}

export function isModelPriced(model: string | undefined): boolean {
  return priceForModel(model) !== undefined;
}

export interface CostUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheHitTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface DetailedCost {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  uncachedInputTokens: number;
  cacheHitRate: number;
  priced: boolean;
}

export function estimateCostUsdDetailed(model: string | undefined, usage: CostUsage): DetailedCost {
  const inputTokens = Math.max(0, Number(usage.inputTokens ?? 0));
  const outputTokens = Math.max(0, Number(usage.outputTokens ?? 0));
  const cacheReadTokens = Math.min(inputTokens, Math.max(0, Number(usage.cacheReadTokens ?? usage.cacheHitTokens ?? 0)));
  const cacheWriteTokens = Math.min(inputTokens - cacheReadTokens, Math.max(0, Number(usage.cacheWriteTokens ?? 0)));
  const uncachedInputTokens = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
  const price = priceForModel(model);
  if (!price) {
    return {
      costUsd: 0,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      uncachedInputTokens,
      cacheHitRate: inputTokens > 0 ? cacheReadTokens / inputTokens : 0,
      priced: false,
    };
  }
  const writePrice = price.inputCacheWritePerMillion ?? price.inputMissPerMillion;
  const cost = (uncachedInputTokens * price.inputMissPerMillion + cacheReadTokens * price.inputCacheHitPerMillion + cacheWriteTokens * writePrice + outputTokens * price.outputPerMillion) / 1_000_000;
  return {
    costUsd: Math.round(cost * 1e8) / 1e8,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens,
    cacheHitRate: inputTokens > 0 ? cacheReadTokens / inputTokens : 0,
    priced: true,
  };
}

/**
 * Estimate USD cost for a call. `inputTokens` is the total prompt tokens
 * (including cache hits); cache-hit tokens are billed at the cache-hit rate.
 * Unknown models return 0 — callers should mark such rows as estimated.
 */
export function estimateCostUsd(model: string | undefined, usage: CostUsage): number {
  return estimateCostUsdDetailed(model, usage).costUsd;
}
