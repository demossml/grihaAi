import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { captureThreadScroll, restoreThreadScrollTop, isPinnedToBottom, planScrollAfterMutation, shouldShowNewMessagesPill, createStreamBuffer } from "./thread-scroll.js";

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

describe("thread scroll controller (W7)", () => {
  it("pins to the bottom synchronously when the reader is at the bottom", () => {
    assert.equal(isPinnedToBottom(1390, 2000, 600), true);
    assert.equal(isPinnedToBottom(1200, 2000, 600), false);
    const next = planScrollAfterMutation({ pinned: true, prevScrollTop: 1400, nextScrollHeight: 2200, nextClientHeight: 600 });
    assert.equal(next, 1600);
  });

  it("keeps the reading position via the anchor when content above grows", () => {
    const next = planScrollAfterMutation({
      pinned: false,
      prevScrollTop: 400,
      nextScrollHeight: 2200,
      nextClientHeight: 600,
      anchorBefore: { id: "m1", offsetTop: 500 },
      anchorAfter: { id: "m1", offsetTop: 620 },
    });
    assert.equal(next, 520);
  });

  it("does not touch scroll when heights are unchanged and clamps when the list shrinks", () => {
    assert.equal(
      planScrollAfterMutation({ pinned: false, prevScrollTop: 400, nextScrollHeight: 2000, nextClientHeight: 600, anchorBefore: { id: "m1", offsetTop: 500 }, anchorAfter: { id: "m1", offsetTop: 500 } }),
      null,
    );
    assert.equal(planScrollAfterMutation({ pinned: false, prevScrollTop: 900, nextScrollHeight: 800, nextClientHeight: 600 }), 200);
  });

  it("shows the new-messages pill only when the reader is away from the bottom", () => {
    assert.equal(shouldShowNewMessagesPill(false, 3, false), true);
    assert.equal(shouldShowNewMessagesPill(true, 3, false), false);
    assert.equal(shouldShowNewMessagesPill(false, 0, false), false);
    assert.equal(shouldShowNewMessagesPill(false, 3, true), false);
  });

  it("batches stream tokens into one flush per scheduled frame", async () => {
    const flushed: string[] = [];
    const queue: Array<() => void> = [];
    const pushToken = createStreamBuffer((c) => flushed.push(c), (cb) => queue.push(cb));
    pushToken("При");
    pushToken("вет");
    pushToken("!");
    assert.equal(flushed.length, 0);
    assert.equal(queue.length, 1);
    queue.shift()?.();
    assert.deepEqual(flushed, ["Привет!"]);
  });
  it("keeps the reader's anchor when content above grows by 120px (not pinned)", () => {
    const next = planScrollAfterMutation({
      pinned: false,
      prevScrollTop: 400,
      nextScrollHeight: 2000,
      nextClientHeight: 600,
      anchorBefore: { id: "m-17", offsetTop: -40 },
      anchorAfter: { id: "m-17", offsetTop: 80 },
    });
    assert.equal(next, 520);
  });

  it("does not touch scrollTop when the anchor did not move", () => {
    const next = planScrollAfterMutation({
      pinned: false,
      prevScrollTop: 400,
      nextScrollHeight: 2000,
      nextClientHeight: 600,
      anchorBefore: { id: "m-17", offsetTop: -40 },
      anchorAfter: { id: "m-17", offsetTop: -40 },
    });
    assert.equal(next, null);
  });
});
