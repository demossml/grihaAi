import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore, type SecretaryStore } from "./store.js";

describe("SecretaryStore memory RAG", () => {
  let store: SecretaryStore;
  let ownerId = "";
  let tenantId = "";
  let otherId = "";
  const previousDim = process.env.GRIHA_EMBEDDINGS_DIM;

  before(() => {
    process.env.GRIHA_EMBEDDINGS_DIM = "3";
    store = openSecretaryStore(":memory:");
    const owner = store.ensureOwner("777000111", "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    const other = store.createUser({ telegramId: "777000222", role: "member" });
    otherId = other.id;
  });

  after(() => {
    store.close();
    if (previousDim === undefined) delete process.env.GRIHA_EMBEDDINGS_DIM;
    else process.env.GRIHA_EMBEDDINGS_DIM = previousDim;
  });

  it("indexes vectors with sqlite-vec, isolates users and deletes on memory removal", () => {
    const coffee = store.addMemory({ tenantId, userId: ownerId, kind: "preference", text: "Любит кофе по утрам" });
    const tea = store.addMemory({ tenantId, userId: ownerId, kind: "preference", text: "Пьёт чай днём" });
    const unrelated = store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "Квантовая механика" });
    const foreign = store.addMemory({ tenantId, userId: otherId, kind: "preference", text: "Любит кофе" });
    store.saveMemoryEmbedding({ memoryId: coffee.id, tenantId, userId: ownerId, model: "test", vector: [1, 0, 0] });
    store.saveMemoryEmbedding({ memoryId: tea.id, tenantId, userId: ownerId, model: "test", vector: [0.8, 0.2, 0] });
    store.saveMemoryEmbedding({ memoryId: unrelated.id, tenantId, userId: ownerId, model: "test", vector: [0, 1, 0] });
    store.saveMemoryEmbedding({ memoryId: foreign.id, tenantId, userId: otherId, model: "test", vector: [1, 0, 0] });

    const hits = store.searchMemoryByVector({
      tenantId,
      userId: ownerId,
      queryVector: [1, 0, 0],
      model: "test",
      limit: 3,
      minScore: 0.5,
    });
    assert.equal(hits[0]?.item.id, coffee.id);
    assert.ok(hits.some((hit) => hit.item.id === tea.id));
    assert.ok(!hits.some((hit) => hit.item.id === foreign.id));
    assert.ok(!hits.some((hit) => hit.item.id === unrelated.id));

    const deleted = store.deleteMemory(coffee.id, tenantId, ownerId);
    assert.equal(deleted, true);
    const afterDelete = store.searchMemoryByVector({
      tenantId,
      userId: ownerId,
      queryVector: [1, 0, 0],
      model: "test",
      limit: 5,
      minScore: 0.1,
    });
    assert.ok(!afterDelete.some((hit) => hit.item.id === coffee.id));
  });

  it("invalidates stale embeddings when text changes and re-lists missing vectors", () => {
    const fresh = store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "Без индекса" });
    const missing = store.listMemoryWithoutEmbedding(tenantId, ownerId, "test", 20);
    assert.ok(missing.some((entry) => entry.id === fresh.id));
    const item = store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "Старый текст" });
    store.saveMemoryEmbedding({ memoryId: item.id, tenantId, userId: ownerId, model: "test", vector: [1, 0, 0] });
    const updated = store.updateMemory(item.id, tenantId, ownerId, { text: "Новый текст" });
    assert.equal(updated?.text, "Новый текст");
    const hits = store.searchMemoryByVector({
      tenantId,
      userId: ownerId,
      queryVector: [1, 0, 0],
      model: "test",
      limit: 10,
      minScore: 0,
    });
    assert.ok(!hits.some((hit) => hit.item.id === item.id));
    const missingAgain = store.listMemoryWithoutEmbedding(tenantId, ownerId, "test", 20);
    assert.ok(missingAgain.some((entry) => entry.id === item.id));
  });
});
