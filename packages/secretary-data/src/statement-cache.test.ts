import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createStatementCache } from "./statement-cache.js";

describe("statement cache", () => {
  it("reuses prepared statements for the same sql", () => {
    const cache = createStatementCache<{ finalize(): void }>(10);
    let prepared = 0;
    const prepare = (): { finalize(): void } => { prepared += 1; return { finalize() {} }; };
    const a = cache.get("SELECT 1", prepare);
    const b = cache.get("SELECT 1", prepare);
    assert.equal(a, b);
    assert.equal(prepared, 1);
    assert.deepEqual(cache.stats(), { hits: 1, misses: 1, evictions: 0 });
  });

  it("evicts the least recently used statement and finalizes it", () => {
    const cache = createStatementCache<{ finalize(): void }>(2);
    const finalized: string[] = [];
    const prepare = (sql: string) => ({ finalize: () => { finalized.push(sql); } });
    cache.get("a", prepare);
    cache.get("b", prepare);
    cache.get("a", prepare);
    cache.get("c", prepare);
    assert.equal(cache.size(), 2);
    assert.deepEqual(finalized, ["b"]);
    assert.equal(cache.stats().evictions, 1);
  });

  it("clear finalizes everything", () => {
    const cache = createStatementCache<{ finalize(): void }>(10);
    let finalized = 0;
    cache.get("x", () => ({ finalize: () => { finalized += 1; } }));
    cache.clear();
    assert.equal(cache.size(), 0);
    assert.equal(finalized, 1);
  });
});
