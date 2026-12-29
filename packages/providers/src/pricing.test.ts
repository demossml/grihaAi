import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PRICING_VERSION, estimateCostUsd, estimateCostUsdDetailed, isModelPriced, priceForModel } from "./pricing.js";
import { defaultModelsFor, legacyModelsFor } from "./model-catalog.js";
import { bundledModelCatalog } from "./model-catalog.js";

describe("model pricing (R-07)", () => {
  it("prices deepseek-flash by input miss, cache hit and output", () => {
    assert.ok(PRICING_VERSION.length > 0);
    assert.equal(priceForModel("deepseek-flash")?.outputPerMillion, 1.2);
    assert.equal(estimateCostUsd("deepseek-flash", { inputTokens: 1_000_000, outputTokens: 0 }), 0.3);
    assert.equal(estimateCostUsd("deepseek-flash", { inputTokens: 0, outputTokens: 1_000_000 }), 1.2);
    // cache hits are 50x cheaper than misses
    assert.equal(estimateCostUsd("deepseek-flash", { inputTokens: 1_000_000, outputTokens: 0, cacheHitTokens: 1_000_000 }), 0.006);
    // mixed: 500k miss + 500k hit + 250k output
    const mixed = estimateCostUsd("deepseek-flash", { inputTokens: 1_000_000, outputTokens: 250_000, cacheHitTokens: 500_000 });
    assert.ok(Math.abs(mixed - (0.5 * 0.3 + 0.5 * 0.006 + 0.25 * 1.2)) < 1e-9);
  });

  it("prices deepseek-v4-pro and prices unknown models with the fallback tariff", () => {
    assert.equal(estimateCostUsd("deepseek-v4-pro", { inputTokens: 0, outputTokens: 1_000_000 }), 3.96);
    assert.equal(isModelPriced("deepseek-v4-pro"), true);
    assert.equal(isModelPriced("unknown-model"), false);
    // EVR-08: неоценённая модель получает fallback-тариф (0.99 / 3.96 за 1M), а не 0
    assert.equal(estimateCostUsd("unknown-model", { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 4.95);
    assert.equal(estimateCostUsdDetailed("unknown-model", { inputTokens: 0, outputTokens: 0 }).priced, false);
    // модель не указана — считать нечем
    assert.equal(estimateCostUsd(undefined, { inputTokens: 1000, outputTokens: 1000 }), 0);
  });
});

describe("deepseek defaults and catalog alignment (R-05)", () => {
  it("keep fast cheaper than main and only current slugs", () => {
    const models = defaultModelsFor("deepseek");
    assert.ok(models.main && models.fast);
    assert.notEqual(models.fast, models.main);
    assert.equal(models.fast, "deepseek-flash");
    assert.equal(models.main, "deepseek-v4-pro");
    assert.equal(models.vision, "deepseek-flash");
    const catalog = bundledModelCatalog("deepseek");
    for (const slug of Object.values(models)) {
      const entry = catalog?.models.find((model) => model.slug === slug);
      assert.ok(entry, `slug ${slug} must be in the catalog`);
      assert.equal(entry.status, "current", `slug ${slug} must not be discontinued`);
    }
    assert.equal(legacyModelsFor("deepseek", models).length, 0);
    assert.deepEqual(legacyModelsFor("deepseek", { main: "deepseek-chat", fast: "deepseek-flash" }), ["deepseek-chat"]);
  });
});
