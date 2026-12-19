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
}

/**
 * Estimate USD cost for a call. `inputTokens` is the total prompt tokens
 * (including cache hits); cache-hit tokens are billed at the cache-hit rate.
 * Unknown models return 0 — callers should mark such rows as estimated.
 */
export function estimateCostUsd(model: string | undefined, usage: CostUsage): number {
  const price = priceForModel(model);
  if (!price) return 0;
  const input = Math.max(0, Number(usage.inputTokens ?? 0));
  const output = Math.max(0, Number(usage.outputTokens ?? 0));
  const cacheHit = Math.min(input, Math.max(0, Number(usage.cacheHitTokens ?? 0)));
  const miss = input - cacheHit;
  const cost = (miss * price.inputMissPerMillion + cacheHit * price.inputCacheHitPerMillion + output * price.outputPerMillion) / 1_000_000;
  return Math.round(cost * 1e8) / 1e8;
}
