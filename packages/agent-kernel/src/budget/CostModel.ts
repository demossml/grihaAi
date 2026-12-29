export interface ModelPrice {
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cachePerMillionUsd?: number;
}

export interface CostEstimate {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheTokens?: number;
  readonly costUsd: number;
  readonly estimated: boolean;
}

export interface ModelPriceTable {
  readonly [model: string]: ModelPrice;
}

/** Legacy-алиасы и копия MODEL_PRICING; источник правды — @griha/providers (pricing.ts). */
export const DEFAULT_PRICE_TABLE: ModelPriceTable = {
  "griha-fast": { inputPerMillionUsd: 0.14, outputPerMillionUsd: 0.28, cachePerMillionUsd: 0.014 },
  "griha-main": { inputPerMillionUsd: 0.27, outputPerMillionUsd: 1.1, cachePerMillionUsd: 0.027 },
  "griha-reasoning": { inputPerMillionUsd: 0.55, outputPerMillionUsd: 2.19, cachePerMillionUsd: 0.055 },
  "deepseek-flash": { inputPerMillionUsd: 0.3, outputPerMillionUsd: 1.2, cachePerMillionUsd: 0.006 },
  "deepseek-chat": { inputPerMillionUsd: 0.27, outputPerMillionUsd: 1.1 },
  "deepseek-reasoner": { inputPerMillionUsd: 0.55, outputPerMillionUsd: 2.19 },
};

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Conservative deterministic estimate: ~3.2 chars/token for mixed ru/en text.
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3.2);
}

export class CostModel {
  constructor(
    private readonly prices: ModelPriceTable = DEFAULT_PRICE_TABLE,
    private readonly fallback: ModelPrice = { inputPerMillionUsd: 1, outputPerMillionUsd: 3 },
  ) {}

  priceFor(model: string): { readonly price: ModelPrice; readonly known: boolean } {
    const exact = this.prices[model];
    if (exact) return { price: exact, known: true };
    const family = Object.keys(this.prices).find((key) => model.toLowerCase().includes(key.toLowerCase()));
    if (family) return { price: this.prices[family]!, known: true };
    return { price: this.fallback, known: false };
  }

  estimate(model: string, inputTokens: number, outputTokens: number, cacheTokens = 0): CostEstimate {
    const { price, known } = this.priceFor(model);
    const input = Math.max(0, inputTokens);
    const output = Math.max(0, outputTokens);
    const cache = Math.max(0, cacheTokens);
    const uncachedInput = Math.max(0, input - cache);
    const costUsd =
      (uncachedInput * price.inputPerMillionUsd +
        cache * (price.cachePerMillionUsd ?? price.inputPerMillionUsd) +
        output * price.outputPerMillionUsd) /
      1_000_000;
    return {
      inputTokens: input,
      outputTokens: output,
      ...(cacheTokens > 0 ? { cacheTokens } : {}),
      costUsd: Math.round(costUsd * 1_000_000) / 1_000_000,
      estimated: !known,
    };
  }

  actual(model: string, inputTokens: number, outputTokens: number, cacheTokens = 0): CostEstimate {
    const estimate = this.estimate(model, inputTokens, outputTokens, cacheTokens);
    return { ...estimate, estimated: false };
  }
}
