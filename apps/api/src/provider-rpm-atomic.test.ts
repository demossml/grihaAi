import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";

describe("V4-15 atomic provider RPM slots", () => {
  it("acquires and releases slots atomically without exceeding the limit", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777004201", "Owner");
      const config = resolveSecretaryConfig({ masterKey: Buffer.alloc(32, 21), enabled: false, devMode: false });
      const service = new ProviderService(store, config);
      const provider = service.create(owner, { kind: "deepseek", apiKey: "sk-test", limits: { rpm: 2 } });
      const now = new Date("2026-12-30T10:00:00.000Z");
      const first = store.acquireProviderRpmSlot(provider.id, 2, now);
      const second = store.acquireProviderRpmSlot(provider.id, 2, now);
      assert.equal(first.ok, true);
      assert.equal(second.ok, true);
      const third = store.acquireProviderRpmSlot(provider.id, 2, now);
      assert.equal(third.ok, false);

      // Освобождение своего слота не должно трогать чужой.
      store.releaseProviderRpmHit(second.slotId);
      assert.equal(store.countProviderRpmHits(provider.id, new Date(now.getTime() - 60_000).toISOString()), 1);
      const fourth = store.acquireProviderRpmSlot(provider.id, 2, now);
      assert.equal(fourth.ok, true);
      store.releaseProviderRpmHit(first.slotId);
      store.releaseProviderRpmHit(fourth.slotId);
      assert.equal(store.countProviderRpmHits(provider.id, new Date(now.getTime() - 60_000).toISOString()), 0);
    } finally {
      store.close();
    }
  });

  it("service releases only its own slot on failure and keeps sequential limits", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777004202", "Owner");
      const config = resolveSecretaryConfig({ masterKey: Buffer.alloc(32, 22), enabled: false, devMode: false });
      const service = new ProviderService(store, config);
      const provider = service.create(owner, { kind: "deepseek", apiKey: "sk-test", limits: { rpm: 1 } });
      const acquired = service.checkLimitsWithSlot(owner, provider);
      assert.equal(acquired.error, null);
      assert.ok(typeof acquired.slotId === "number");
      assert.equal(service.checkLimitsWithSlot(owner, provider).error, "provider_rpm_limit_exceeded");
      service.releaseRpmSlot(acquired.slotId!);
      assert.equal(service.checkLimits(owner, provider), null);
    } finally {
      store.close();
    }
  });
});
