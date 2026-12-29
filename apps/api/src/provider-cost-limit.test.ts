import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { estimateCostUsd } from "@griha/providers";
import { ProviderService } from "./app/providers/service.js";
import type { SecretaryAppConfig } from "./app/config.js";

describe("monthly cost limit with an unpriced model (EVR-08/PRV-02)", () => {
  it("checkLimits blocks once an unpriced model actually costs money", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000888", "Owner");
      const provider = store.createProvider({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "openai_compatible",
        baseUrl: "https://example.test/v1",
        models: { main: "my-custom-model" },
        enabled: true,
        limits: { monthlyCostUsd: 0.01 },
      });
      const costUsd = estimateCostUsd("my-custom-model", { inputTokens: 100_000, outputTokens: 10_000 });
      assert.ok(costUsd > 0.01, "fallback-тариф должен дать ненулевую стоимость");
      store.recordUsage({
        tenantId: owner.tenantId,
        userId: owner.id,
        providerConfigId: provider.id,
        model: "my-custom-model",
        inputTokens: 100_000,
        outputTokens: 10_000,
        costUsd,
      });
      const service = new ProviderService(store, {} as SecretaryAppConfig);
      const config = store.listProviders(owner.tenantId, owner.id)[0]!;
      assert.equal(service.checkLimits(owner, config), "provider_monthly_cost_limit_exceeded");
    } finally {
      store.close();
    }
  });
});
