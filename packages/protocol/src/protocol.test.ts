import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isAppRpcRequest, isDurableEventType, SeqCursorBuffer, type SessionEventEnvelope } from "./index.js";

function event(seq: number, durable = true): SessionEventEnvelope {
  return { conversationId: "conv-1", seq, type: "message.created", payload: { seq }, createdAt: new Date(seq * 1000).toISOString(), eventLogId: "conv-1", durable };
}

describe("protocol seq cursor buffer", () => {
  it("applies contiguous events and drains buffered successors", () => {
    const buffer = new SeqCursorBuffer("conv-1", 0);
    assert.deepEqual(buffer.push(event(1)).applied.map((item) => item.seq), [1]);
    const gap = buffer.push(event(3));
    assert.deepEqual(gap.applied, []);
    assert.deepEqual(gap.gap, { expected: 2, received: 3 });
    const filled = buffer.push(event(2));
    assert.deepEqual(filled.applied.map((item) => item.seq), [2, 3]);
    assert.equal(buffer.cursor.seq, 3);
    assert.equal(buffer.pendingCount, 0);
  });

  it("ignores duplicates and transient events do not move cursor", () => {
    const buffer = new SeqCursorBuffer("conv-1", 2);
    assert.deepEqual(buffer.push(event(2)).applied, []);
    assert.deepEqual(buffer.push(event(0, false)).applied.map((item) => item.seq), [0]);
    assert.equal(buffer.cursor.seq, 2);
    assert.equal(isDurableEventType("message.delta"), false);
    assert.equal(isDurableEventType("message.created"), true);
  });

  it("reports missing sequence numbers and advances on snapshot replay", () => {
    const buffer = new SeqCursorBuffer("conv-1", 0);
    buffer.push(event(4));
    assert.deepEqual(buffer.missingSeqs(), [1, 2, 3]);
    buffer.advanceTo(4);
    assert.equal(buffer.cursor.seq, 4);
    assert.equal(buffer.pendingCount, 0);
  });

  it("validates json-rpc envelopes", () => {
    assert.equal(isAppRpcRequest({ jsonrpc: "2.0", id: 1, method: "session/new" }), true);
    assert.equal(isAppRpcRequest({ jsonrpc: "1.0", id: 1, method: "x" }), false);
  });
});
