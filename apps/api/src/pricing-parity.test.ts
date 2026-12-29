import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CostModel, DEFAULT_PRICE_TABLE } from "@griha/agent-kernel";
import { MODEL_PRICING, estimateCostUsdDetailed } from "@griha/providers";

describe("W7-30 EVR-09 price table parity", () => {
  it("estimates deepseek-flash with the same price as @griha/providers", () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    const kernel = new CostModel().estimate("deepseek-flash", usage.inputTokens, usage.outputTokens);
    const providers = estimateCostUsdDetailed("deepseek-flash", usage);
    assert.equal(kernel.costUsd, providers.costUsd);
    assert.equal(kernel.estimated, false);
    assert.equal(DEFAULT_PRICE_TABLE["deepseek-flash"]?.inputPerMillionUsd, MODEL_PRICING["deepseek-flash"]?.inputMissPerMillion);
    assert.equal(DEFAULT_PRICE_TABLE["deepseek-flash"]?.outputPerMillionUsd, MODEL_PRICING["deepseek-flash"]?.outputPerMillion);
    assert.equal(DEFAULT_PRICE_TABLE["deepseek-flash"]?.cachePerMillionUsd, MODEL_PRICING["deepseek-flash"]?.inputCacheHitPerMillion);
  });
});
