import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { claimOneOffAutomation, createAutomation, processDueAutomations } from "./app/automations/service.js";

describe("W7-43 STR-4 one_off automations", () => {
  it("claims a one_off automation atomically before running it", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000043", "Owner");
      const runAt = "2026-01-01T00:00:00.000Z";
      const first = createAutomation(store, {
        tenantId: owner.tenantId,
        userId: owner.id,
        data: { name: "claim-once", triggerType: "one_off", trigger: { runAt }, recipe: { prompt: "Сделай раз" } },
      });
      const nextRunAt = String(first.next_run_at);
      assert.equal(claimOneOffAutomation(store, { automationId: String(first.id), tenantId: owner.tenantId, nextRunAt }), true);
      assert.equal(claimOneOffAutomation(store, { automationId: String(first.id), tenantId: owner.tenantId, nextRunAt }), false);

      const due = createAutomation(store, {
        tenantId: owner.tenantId,
        userId: owner.id,
        data: { name: "run-once", triggerType: "one_off", trigger: { runAt }, recipe: { prompt: "Сделай раз" } },
      });
      const now = new Date("2026-01-02T00:00:00.000Z");
      assert.equal(processDueAutomations(store, now), 1);
      assert.equal(store.listAutomationRuns(String(due.id), owner.tenantId).length, 1);
      assert.equal(processDueAutomations(store, now), 0);
      assert.equal(store.listAutomationRuns(String(due.id), owner.tenantId).length, 1);
    } finally {
      store.close();
    }
  });
});
