import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeBackoffMs, ReconnectSupervisor } from "./backoff.js";
import { isNewerCursor, MemoryClientCache } from "./cache.js";
import { GrihaSyncClient } from "./sync-client.js";
import type { ConversationSnapshot, JoinEvent, SyncTransport } from "./types.js";

const conversation = {
  id: "c1",
  title: "Test",
  channel: "pwa",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function snapshot(seq = 1): ConversationSnapshot {
  return {
    conversation,
    messages: [
      { id: "m1", role: "assistant", content: "Hello", createdAt: "2026-01-01T00:00:00.000Z" },
    ],
    cursor: { seq, eventLogId: "c1" },
    serverTime: "2026-01-01T00:00:00.000Z",
  };
}

describe("client runtime backoff", () => {
  it("is capped and deterministic with injected jitter", () => {
    assert.equal(computeBackoffMs(0, { baseMs: 500, maxMs: 2000 }, () => 0), 250);
    assert.equal(computeBackoffMs(1, { baseMs: 500, maxMs: 2000 }, () => 0), 500);
    assert.equal(computeBackoffMs(10, { baseMs: 500, maxMs: 2000 }, () => 1), 2000);
  });

  it("keeps retry ownership in the supervisor and resets after health", async () => {
    let attempts = 0;
    const supervisor = new ReconnectSupervisor({
      baseMs: 100,
      maxMs: 100,
      rand: () => 1,
      onAttempt: async () => {
        attempts += 1;
        if (attempts < 2) throw new Error("offline");
      },
    });
    assert.equal(await supervisor.runAttempt(), false);
    supervisor.reset();
    assert.equal(await supervisor.runAttempt(), true);
    supervisor.stop();
  });
});

describe("client runtime cache", () => {
  it("rejects stale schema versions and compares cursors by eventLogId", () => {
    const cache = new MemoryClientCache();
    cache.set({ environmentId: "env", key: "k", schemaVersion: 1, value: { x: 1 }, savedAt: "now" });
    assert.deepEqual(cache.get<{ x: number }>("env", "k", 1)?.value, { x: 1 });
    assert.equal(cache.get("env", "k", 2), undefined);
    assert.equal(isNewerCursor({ seq: 2, eventLogId: "log-a" }, { seq: 2, eventLogId: "log-b" }), true);
    assert.equal(isNewerCursor({ seq: 1, eventLogId: "log-b" }, { seq: 2, eventLogId: "log-b" }), false);
  });
});

describe("GrihaSyncClient", () => {
  it("opens cached snapshots, applies deltas, and dedupes idempotent sends", async () => {
    const cache = new MemoryClientCache();
    let sends = 0;
    const transport: SyncTransport = {
      async snapshot() {
        return snapshot(1);
      },
      async stream() {
        return;
      },
      async sendMessage() {
        sends += 1;
        return { turnId: "t1", idempotent: false };
      },
      async cancelTurn() {},
    };
    const client = new GrihaSyncClient({ environmentId: "env", transport, cache });
    const first = await client.openConversation("c1");
    assert.equal(first.cursor.seq, 1);
    assert.equal(client.getCachedSnapshot("c1")?.messages.length, 1);

    const event: JoinEvent = {
      conversationId: "c1",
      seq: 2,
      eventLogId: "c1",
      type: "message.created",
      createdAt: "2026-01-01T00:00:01.000Z",
      payload: { message: { id: "m2", role: "user", content: "Hi", createdAt: "2026-01-01T00:00:01.000Z" } },
    };
    client.applyEvent("c1", event);
    client.applyEvent("c1", event);
    assert.equal(client.getCachedSnapshot("c1")?.messages.length, 2);
    assert.equal(client.getCachedSnapshot("c1")?.cursor.seq, 2);

    const a = await client.sendMessage({ conversationId: "c1", text: "Hi", idempotencyKey: "key-1" });
    const b = await client.sendMessage({ conversationId: "c1", text: "Hi", idempotencyKey: "key-1" });
    assert.equal(a.state, "acked");
    assert.equal(b.id, a.id);
    assert.equal(sends, 1);
    client.dispose();
  });
});
