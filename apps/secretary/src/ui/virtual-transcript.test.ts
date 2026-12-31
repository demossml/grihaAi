import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeVirtualWindow, createVirtualTranscript, VIRTUAL_TRANSCRIPT_THRESHOLD } from "./virtual-transcript.js";

describe("virtual transcript", () => {
  const estimate = (): number => 100;

  it("handles empty list", () => {
    assert.deepEqual(computeVirtualWindow({ count: 0, estimateSize: estimate, viewportHeight: 600, scrollTop: 0 }), {
      startIndex: 0, endIndex: 0, totalSize: 0, offsetTop: 0,
    });
  });

  it("computes a window with overscan", () => {
    const win = computeVirtualWindow({ count: 100, estimateSize: estimate, viewportHeight: 600, scrollTop: 1000, overscan: 2 });
    assert.equal(win.totalSize, 10000);
    assert.ok(win.startIndex <= 10 && win.startIndex >= 8, `start ${win.startIndex}`);
    assert.ok(win.endIndex >= 16 && win.endIndex <= 20, `end ${win.endIndex}`);
    assert.equal(win.offsetTop, win.startIndex * 100);
  });

  it("clamps to list bounds", () => {
    const win = computeVirtualWindow({ count: 5, estimateSize: estimate, viewportHeight: 600, scrollTop: 0, overscan: 10 });
    assert.equal(win.startIndex, 0);
    assert.equal(win.endIndex, 5);
  });

  it("remembers measured sizes", () => {
    const v = createVirtualTranscript({ count: 10, estimateSize: estimate, overscan: 0 });
    v.resizeItem(0, 500);
    const win = v.update({ count: 10, viewportHeight: 200, scrollTop: 0 });
    assert.equal(win.totalSize, 500 + 9 * 100);
    assert.equal(win.endIndex, 2);
    v.destroy();
  });

  it("has a threshold for enabling", () => {
    assert.equal(VIRTUAL_TRANSCRIPT_THRESHOLD, 100);
  });
});
