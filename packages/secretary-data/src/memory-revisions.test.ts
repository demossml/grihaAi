import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("G5-03 memory item revisions", () => {
  it("writes revision on create", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777520001", "Owner");
      const item = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Первичный факт" });
      const revisions = store.listMemoryItemRevisions(item.id, owner.tenantId);
      assert.equal(revisions.length, 1);
      assert.equal(revisions[0]?.version, 1);
      assert.equal(revisions[0]?.text, "Первичный факт");
      assert.equal(revisions[0]?.kind, "fact");
    } finally {
      store.close();
    }
  });

  it("writes revision on update", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777520002", "Owner");
      const item = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Факт до изменения" });
      store.updateMemory(item.id, owner.tenantId, owner.id, { text: "Факт после изменения", importance: 0.9 });
      const revisions = store.listMemoryItemRevisions(item.id, owner.tenantId);
      assert.equal(revisions.length, 2);
      assert.equal(revisions[1]?.version, 2);
      assert.equal(revisions[1]?.text, "Факт после изменения");
      assert.equal(revisions[1]?.importance, 0.9);
    } finally {
      store.close();
    }
  });

  it("restore creates a new revision and restores fields", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777520003", "Owner");
      const item = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "preference", text: "Исходный текст", importance: 0.4 });
      store.updateMemory(item.id, owner.tenantId, owner.id, { text: "Изменённый текст", kind: "fact", importance: 0.85 });
      const restored = store.restoreMemoryItemRevision(item.id, 1, owner.tenantId, owner.id, owner.id);
      assert.ok(restored);
      assert.equal(restored?.text, "Исходный текст");
      assert.equal(restored?.kind, "preference");
      assert.equal(restored?.importance, 0.4);
      const revisions = store.listMemoryItemRevisions(item.id, owner.tenantId);
      assert.equal(revisions.length, 3);
      assert.equal(revisions[2]?.version, 3);
      assert.equal(revisions[2]?.text, "Исходный текст");
    } finally {
      store.close();
    }
  });

  it("revisions are tenant-scoped", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777520004", "Owner");
      const item = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Тенантский факт" });
      assert.equal(store.listMemoryItemRevisions(item.id, "tenant-foreign").length, 0);
      assert.equal(store.restoreMemoryItemRevision(item.id, 1, "tenant-foreign", owner.id, owner.id), null);
    } finally {
      store.close();
    }
  });
});
