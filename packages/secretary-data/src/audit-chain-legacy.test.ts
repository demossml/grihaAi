import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("V4-17 legacy audit rows opt-in", () => {
  it("legacy rows fail closed by default and pass with allowLegacy or env opt-in", () => {
    const store = openSecretaryStore(":memory:");
    const prev = process.env.GRIHA_AUDIT_ALLOW_LEGACY;
    try {
      delete process.env.GRIHA_AUDIT_ALLOW_LEGACY;
      const owner = store.ensureOwner("777004301", "Owner");
      store.db
        .prepare(`INSERT INTO audit_events (tenant_id, user_id, action, created_at) VALUES (?, ?, ?, ?)`)
        .run(owner.tenantId, owner.id, "audit.legacy", "2026-01-01T00:00:00.000Z");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.new" });
      const strict = store.verifyAuditChain();
      assert.equal(strict.ok, false);
      assert.equal(strict.legacy, true);
      assert.equal(strict.legacyRows, 1);
      assert.equal(strict.brokenAt, null);

      const relaxed = store.verifyAuditChain({ allowLegacy: true });
      assert.equal(relaxed.ok, true);
      assert.equal(relaxed.legacyRows, 1);
      assert.equal(relaxed.legacy, true);

      process.env.GRIHA_AUDIT_ALLOW_LEGACY = "1";
      assert.equal(store.verifyAuditChain().ok, true);
    } finally {
      if (prev === undefined) delete process.env.GRIHA_AUDIT_ALLOW_LEGACY;
      else process.env.GRIHA_AUDIT_ALLOW_LEGACY = prev;
      store.close();
    }
  });

  it("a gap after the chain started is still broken with allowLegacy", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777004302", "Owner");
      store.db
        .prepare(`INSERT INTO audit_events (tenant_id, user_id, action, created_at) VALUES (?, ?, ?, ?)`)
        .run(owner.tenantId, owner.id, "audit.legacy", "2026-01-01T00:00:00.000Z");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.one" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.two" });
      store.db.prepare(`UPDATE audit_events SET action = 'tampered' WHERE action = 'audit.one'`).run();
      const result = store.verifyAuditChain({ allowLegacy: true });
      assert.equal(result.ok, false);
      assert.notEqual(result.brokenAt, null);
    } finally {
      store.close();
    }
  });
});
