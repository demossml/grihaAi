import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore, type SecretaryStore } from "./store.js";

describe("SecretaryStore memory RAG", () => {
  let store: SecretaryStore;
  let ownerId = "";
  let tenantId = "";
  let otherId = "";
  const previousDim = process.env.GRIHA_EMBEDDINGS_DIM;
  const previousFallback = process.env.GRIHA_VECTOR_FALLBACK_LIMIT;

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
    if (previousFallback === undefined) delete process.env.GRIHA_VECTOR_FALLBACK_LIMIT;
    else process.env.GRIHA_VECTOR_FALLBACK_LIMIT = previousFallback;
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

describe("vector index fallback behaviour (R-16)", () => {
  it("uses the sqlite-vec index as authoritative and reports drift instead of scanning everything", () => {
    process.env.GRIHA_EMBEDDINGS_DIM = "3";
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000333", "Owner");
      const item = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Вектор в индексе" });
      store.saveMemoryEmbedding({ memoryId: item.id, tenantId: owner.tenantId, userId: owner.id, model: "test", vector: [1, 0, 0] });
      const status = store.vectorIndexStatus();
      assert.equal(status.vecEnabled, true);
      assert.equal(status.driftCount, 0);

      // A blob that exists only in memory_embeddings (not in memory_vec) must NOT be
      // picked up by a full-table fallback scan while the vec index is healthy.
      const blobOnly = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Только blob" });
      const db = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } } }).db;
      const vector = new Float32Array([1, 0, 0]);
      db.prepare(
        `INSERT INTO memory_embeddings (memory_id, tenant_id, user_id, model, dim, vector_blob, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(blobOnly.id, owner.tenantId, owner.id, "test", 3, Buffer.from(vector.buffer), new Date().toISOString());
      assert.equal(store.vectorIndexStatus().driftCount, 1, "drift is surfaced for /ready/logs");

      const hits = store.searchMemoryByVector({ tenantId: owner.tenantId, userId: owner.id, queryVector: [1, 0, 0], model: "test", limit: 5, minScore: 0.5 });
      assert.deepEqual(hits.map((hit) => hit.item.id), [item.id]);
      assert.ok(!hits.some((hit) => hit.item.id === blobOnly.id), "healthy vec index must not trigger a full blob scan");
    } finally {
      store.close();
    }
  });

  it("uses a bounded cosine fallback when sqlite-vec is unavailable, sync and async", async () => {
    process.env.GRIHA_EMBEDDINGS_DIM = "3";
    process.env.GRIHA_VECTOR_FALLBACK_LIMIT = "3";
    const store = openSecretaryStore(":memory:");
    try {
      (store as unknown as { vecEnabled: boolean }).vecEnabled = false;
      const owner = store.ensureOwner("777000444", "Owner");
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) {
        const item = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: `Факт ${i}` });
        store.saveMemoryEmbedding({ memoryId: item.id, tenantId: owner.tenantId, userId: owner.id, model: "test", vector: [1, 0, 0] });
        ids.push(item.id);
      }
      const syncHits = store.searchMemoryByVector({ tenantId: owner.tenantId, userId: owner.id, queryVector: [1, 0, 0], model: "test", limit: 10, minScore: 0.5 });
      assert.ok(syncHits.length > 0);
      assert.ok(syncHits.length <= 3, "fallback scans at most GRIHA_VECTOR_FALLBACK_LIMIT rows");
      assert.equal(store.vectorIndexStatus().vecEnabled, false);

      const asyncHits = await store.searchMemoryByVectorAsync({ tenantId: owner.tenantId, userId: owner.id, queryVector: [1, 0, 0], model: "test", limit: 10, minScore: 0.5 });
      assert.deepEqual(asyncHits.map((hit) => hit.item.id), syncHits.map((hit) => hit.item.id));
    } finally {
      store.close();
    }
  });
});
