import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("SQLite FTS memory and knowledge", () => {
  it("finds memory and knowledge through FTS5 queries", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000901", "Owner");
      const memory = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Пользователь любит кофе по утрам" });
      assert.equal(store.listMemory(owner.tenantId, owner.id, "кофе").some((item) => item.id === memory.id), true);
      assert.equal(store.searchMemoryByWords({ tenantId: owner.tenantId, userId: owner.id, words: ["кофе"] }).some((item) => item.id === memory.id), true);
      const doc = store.saveKnowledge({ tenantId: owner.tenantId, userId: owner.id, name: "coffee-api", tags: ["67coffee"], content: "GET /sales/sellers возвращает продажи." });
      assert.equal(store.searchKnowledge(owner.tenantId, owner.id, "продажи").some((item) => item.id === doc.id), true);
      store.deleteKnowledge(doc.id, owner.tenantId, owner.id);
      assert.equal(store.searchKnowledge(owner.tenantId, owner.id, "продажи").some((item) => item.id === doc.id), false);
    } finally {
      store.close();
    }
  });
});
