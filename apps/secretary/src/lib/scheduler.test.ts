import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chunkedWork, yieldToMain } from "./scheduler.js";

describe("scheduler", () => {
  it("yields without throwing outside the browser", async () => {
    await yieldToMain("render-list");
  });

  it("processes all items in order", async () => {
    const seen: number[] = [];
    const ok = await chunkedWork([1, 2, 3, 4, 5, 6, 7], (item) => seen.push(item), { chunkSize: 3, budgetMs: 1000 });
    assert.equal(ok, true);
    assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7]);
  });

  it("stops when cancelled", async () => {
    let calls = 0;
    const ok = await chunkedWork([1, 2, 3, 4, 5], () => { calls += 1; }, { chunkSize: 2, budgetMs: 1000, isCancelled: () => calls >= 3 });
    assert.equal(ok, false);
    assert.equal(calls, 3);
  });

  it("handles empty input", async () => {
    assert.equal(await chunkedWork([], () => undefined), true);
  });
});
