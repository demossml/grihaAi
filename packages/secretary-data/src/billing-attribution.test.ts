import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./index.js";

describe("group billing attribution (EVR-06)", () => {
  it("token efficiency respects billing_user_id", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const payer = store.ensureOwner("777000777", "Payer");
      const member = store.createUser({ tenantId: payer.tenantId, displayName: "Member", role: "member" });
      store.recordUsage({
        tenantId: payer.tenantId,
        userId: member.id,
        billingUserId: payer.id,
        model: "deepseek-flash",
        inputTokens: 1_000,
        outputTokens: 500,
        costUsd: 0.42,
      });

      const report = store.getTokenEfficiencyReport({ tenantId: payer.tenantId, userId: payer.id });
      const summary = store.getUsageSummary(payer.tenantId, payer.id);

      assert.equal(report.costUsd, 0.42);
      assert.equal(report.calls, 1);
      assert.equal(summary.month.costUsd, 0.42);
      assert.equal(report.totalTokens, 1_500);
    } finally {
      store.close();
    }
  });

  it("observability summary usage respects billing_user_id", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const payer = store.ensureOwner("777000778", "Payer");
      const member = store.createUser({ tenantId: payer.tenantId, displayName: "Member", role: "member" });
      store.recordUsage({
        tenantId: payer.tenantId,
        userId: member.id,
        billingUserId: payer.id,
        model: "deepseek-flash",
        inputTokens: 2_000,
        outputTokens: 1_000,
        costUsd: 0.84,
      });

      const summary = store.getObservabilitySummary(payer.tenantId, payer.id, {});
      assert.equal(summary.usage.calls, 1);
      assert.equal(summary.usage.costUsd, 0.84);
      assert.equal(summary.usage.totalTokens, 3_000);
    } finally {
      store.close();
    }
  });
});
