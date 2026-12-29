import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { captureThreadScroll, restoreThreadScrollTop } from "./thread-scroll.js";

const metrics = (scrollTop: number, scrollHeight = 2000, clientHeight = 600) => ({ scrollTop, scrollHeight, clientHeight });

describe("thread scroll restore (PWA-02)", () => {
  it("keeps the scroll position for a reader who is not at the bottom", () => {
    const saved = captureThreadScroll(metrics(420), false);
    assert.equal(saved, 420);
    assert.equal(restoreThreadScrollTop(saved, metrics(0)), 420);
  });

  it("clamps the restored position to the new list height", () => {
    assert.equal(restoreThreadScrollTop(900, metrics(0, 800, 600)), 200);
    assert.equal(restoreThreadScrollTop(900, metrics(0, 500, 600)), 0);
  });

  it("does not restore anything when the reader was pinned to the bottom", () => {
    assert.equal(captureThreadScroll(metrics(1400), true), null);
    assert.equal(captureThreadScroll(null, false), null);
    assert.equal(restoreThreadScrollTop(null, metrics(0)), null);
  });
});
