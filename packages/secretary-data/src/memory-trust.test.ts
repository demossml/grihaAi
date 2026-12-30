import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("G5-02 store memory trust fields", () => {
  it("defaults to trusted and persists explicit trust metadata", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777510001", "Owner");
      const trusted = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Доверенный факт store" });
      const unverified = store.addMemory({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "fact",
        text: "Непроверенный факт store",
        trust: "unverified",
        trustReason: "auto_capture_group",
        status: "candidate",
      });
      assert.equal(trusted.trust, "trusted");
      assert.equal(unverified.trust, "unverified");
      assert.equal(unverified.trustReason, "auto_capture_group");
      assert.equal(store.getMemory(unverified.id)?.trust, "unverified");
    } finally {
      store.close();
    }
  });
});
