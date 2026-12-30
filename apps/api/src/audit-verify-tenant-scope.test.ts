import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";

describe("V4-20 trimmedFromId is tenant-scoped", () => {
  it("does not disclose a foreign tenant id when the first surviving row is foreign", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      store.appendAudit({ tenantId: "tenant-foreign", userId: "uf", action: "foreign.old" });
      now = new Date("2026-02-15T00:00:00.000Z");
      store.appendAudit({ tenantId: "tenant-foreign", userId: "uf", action: "foreign.surviving" });
      store.appendAudit({ tenantId: "tenant-own", userId: "uo", action: "own.surviving" });
      now = new Date("2026-03-10T00:00:00.000Z");
      const cleanup = store.cleanupRetention({ now, auditDays: 30 });
      assert.ok(cleanup.auditEvents >= 1);
      const own = store.verifyAuditChain({ tenantId: "tenant-own" });
      assert.equal(own.ok, true, JSON.stringify(own));
      assert.equal(own.trimmedFromId, null, "foreign surviving row id must not leak to another tenant");
      assert.equal(own.countsScope, "global", "F-02 / V4-20: global counters must be explicitly marked");
    } finally {
      store.close();
    }
  });
});
