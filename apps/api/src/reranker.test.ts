import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore, SqliteSecretaryMemoryPort } from "@griha/secretary-data";

const OWNER = "777500042";

describe("G5-27 reranker", () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  let store: ReturnType<typeof openSecretaryStore>;
  let port: SqliteSecretaryMemoryPort;
  let tenantId = "";
  let ownerId = "";

  before(() => {
    store = openSecretaryStore(":memory:");
    const owner = store.ensureOwner(OWNER, "Owner");
    tenantId = owner.tenantId;
    ownerId = owner.id;
    store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "кофе утром бодрит", importance: 0.9 });
    store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "кофе вечером мешает спать", importance: 0.5 });
    store.setUserRerankSettings(ownerId, { endpoint: "http://rerank.local/rerank", model: "test-rerank" });
    port = new SqliteSecretaryMemoryPort(store);
  });

  after(() => {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    store.close();
  });

  it("reranks according to provider", async () => {
    process.env.GRIHA_RERANK_PROVIDER = "1";
    const called = { url: "", body: {} as Record<string, unknown> };
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      called.url = String(url);
      called.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ results: [{ index: 1, relevance_score: 0.99 }, { index: 0, relevance_score: 0.01 }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const result = await port.recall({ scope: { tenantId, userId: ownerId }, query: "кофе", limit: 5 });
    assert.equal(called.url, "http://rerank.local/rerank");
    assert.equal(called.body.model, "test-rerank");
    assert.equal(called.body.top_n, 2);
    assert.equal(result.records.length, 2);
    assert.match(result.records[0]?.text ?? "", /вечером/);
    assert.match(result.records[1]?.text ?? "", /утром/);
  });

  it("falls back on timeout/error", async () => {
    process.env.GRIHA_RERANK_PROVIDER = "1";
    globalThis.fetch = (async () => { throw new Error("timeout"); }) as typeof fetch;
    const fallback = await port.recall({ scope: { tenantId, userId: ownerId }, query: "кофе", limit: 5 });
    const baseline = port.recallSync({ scope: { tenantId, userId: ownerId }, query: "кофе", limit: 5 });
    assert.deepEqual(fallback.records.map((record) => record.id), baseline.records.map((record) => record.id));
    globalThis.fetch = (async () => new Response("bad", { status: 500 })) as typeof fetch;
    const httpFallback = await port.recall({ scope: { tenantId, userId: ownerId }, query: "кофе", limit: 5 });
    assert.deepEqual(httpFallback.records.map((record) => record.id), baseline.records.map((record) => record.id));
  });

  it("is disabled by default", async () => {
    delete process.env.GRIHA_RERANK_PROVIDER;
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch;
    const result = await port.recall({ scope: { tenantId, userId: ownerId }, query: "кофе", limit: 5 });
    assert.equal(calls, 0);
    assert.match(result.records[0]?.text ?? "", /утром/);
  });

  it("recallSync ignores reranker", () => {
    process.env.GRIHA_RERANK_PROVIDER = "1";
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch;
    const result = port.recallSync({ scope: { tenantId, userId: ownerId }, query: "кофе", limit: 5 });
    assert.equal(calls, 0);
    assert.match(result.records[0]?.text ?? "", /утром/);
  });
});
