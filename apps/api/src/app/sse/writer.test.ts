import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSseWriter, formatSseEvent, sseResponseHeaders, sseWriterOptionsFromEnv } from "./writer.js";

describe("sse writer", () => {
  it("formats events as SSE frames", () => {
    assert.equal(formatSseEvent({ type: "turn.delta", data: { text: "hi" } }), 'event: turn.delta\ndata: {"text":"hi"}\n\n');
    assert.equal(formatSseEvent({ type: "ping", data: "x" }), "event: ping\ndata: x\n\n");
  });

  it("reads thresholds from env", () => {
    assert.deepEqual(sseWriterOptionsFromEnv({}), { maxQueue: 1000, slowClientMs: 10000 });
    assert.deepEqual(sseWriterOptionsFromEnv({ GRIHA_SSE_MAX_QUEUE: "5", GRIHA_SSE_SLOW_MS: "100" }), { maxQueue: 5, slowClientMs: 100 });
  });

  it("delivers events in order to a fast consumer", async () => {
    const frames: string[] = [];
    const writer = createSseWriter((frame) => { frames.push(frame); });
    assert.equal(writer.write({ type: "a", data: 1 }), true);
    assert.equal(writer.write({ type: "b", data: 2 }), true);
    await writer.drain();
    assert.equal(frames.length, 2);
    assert.match(frames[0] ?? "", /event: a/);
    assert.match(frames[1] ?? "", /event: b/);
    assert.equal(writer.queued, 0);
  });

  it("drops oldest events and reports backpressure when queue overflows", async () => {
    const holder: { release: (() => void) | null } = { release: null };
    const frames: string[] = [];
    const writer = createSseWriter((frame) => {
      frames.push(frame);
      if (frames.length === 1) return new Promise<void>((resolve) => { holder.release = resolve; });
      return undefined;
    }, { maxQueue: 2, slowClientMs: 10_000 });
    writer.write({ type: "first", data: 0 });
    writer.write({ type: "second", data: 1 });
    writer.write({ type: "third", data: 2 });
    const ok = writer.write({ type: "fourth", data: 3 });
    assert.equal(ok, false);
    assert.ok(writer.dropped >= 1);
    holder.release?.();
    await writer.drain();
    assert.equal(writer.closed, false);
  });

  it("closes the writer after a slow consumer exceeds the timeout", async () => {
    let now = 0;
    const writer = createSseWriter(() => { throw new Error("socket closed"); }, { maxQueue: 10, slowClientMs: 50, now: () => now });
    writer.write({ type: "a", data: 1 });
    now = 60;
    writer.write({ type: "b", data: 2 });
    await writer.drain();
    assert.equal(writer.closed, true);
    assert.equal(writer.write({ type: "c", data: 3 }), false);
  });

  it("exposes SSE headers", () => {
    assert.equal(sseResponseHeaders()["Content-Type"], "text/event-stream; charset=utf-8");
  });
});
