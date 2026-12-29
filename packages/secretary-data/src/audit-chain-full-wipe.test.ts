import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

function metaValue(store: ReturnType<typeof openSecretaryStore>, key: string): string | undefined {
  const row = store.db.prepare(`SELECT value FROM schema_meta WHERE key = ?`).get(key) as { value?: string } | undefined;
  return row?.value;
}

describe("audit chain full wipe by retention (V4-04 / D16-A)", () => {
  it("verifies after retention removed every audit row and a new event was appended", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("7770200", "Owner");
      for (const action of ["audit.one", "audit.two", "audit.three"]) {
        store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action });
      }
      now = new Date("2026-06-01T00:00:00.000Z");
      const result = store.cleanupRetention({ now, auditDays: 30 });
      assert.equal(result.auditEvents, 3);

      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.new-era" });
      const verified = store.verifyAuditChain();
      assert.equal(verified.ok, true, "chain restarts cleanly from the first new-era row");
      assert.equal(verified.checked, 1);
    } finally {
      store.close();
    }
  });

  it("resets anchor and head when the whole chain is wiped", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("7770201", "Owner");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.one" });
      assert.ok(metaValue(store, "audit.chain.anchor") === undefined || metaValue(store, "audit.chain.anchor") !== null);
      now = new Date("2026-06-01T00:00:00.000Z");
      store.cleanupRetention({ now, auditDays: 30 });
      assert.equal(metaValue(store, "audit.chain.anchor"), undefined, "anchor is cleared on a full wipe");
      assert.equal(metaValue(store, "audit.chain.head"), undefined, "head is cleared on a full wipe");
      assert.equal(metaValue(store, "audit.chain.generation"), "1");

      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.next" });
      now = new Date("2026-12-01T00:00:00.000Z");
      store.cleanupRetention({ now, auditDays: 30 });
      assert.equal(metaValue(store, "audit.chain.generation"), "2");
      assert.equal(store.verifyAuditChain().ok, true);
    } finally {
      store.close();
    }
  });

  it("keeps the partial-cleanup behaviour", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("7770202", "Owner");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.old.one" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.old.two" });
      now = new Date("2026-05-31T00:00:00.000Z");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.recent" });
      now = new Date("2026-06-01T00:00:00.000Z");
      const removed = store.cleanupRetention({ now, auditDays: 30 });
      assert.equal(removed.auditEvents, 2);
      assert.ok(metaValue(store, "audit.chain.anchor"), "partial cleanup keeps an anchor");
      assert.equal(metaValue(store, "audit.chain.generation"), undefined, "no new era on a partial cleanup");
      const verified = store.verifyAuditChain();
      assert.equal(verified.ok, true);
      assert.equal(verified.checked, 1);
    } finally {
      store.close();
    }
  });
});
