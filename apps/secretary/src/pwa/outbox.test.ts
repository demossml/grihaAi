import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { OUTBOX_KEY, readOutbox, writeOutbox, type OutboxItem, type OutboxStorage } from "./outbox.js";

function memoryStorage(initial: Record<string, string> = {}): OutboxStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("outbox persistence", () => {
  it("round-trips valid items with reply and attachments", () => {
    const storage = memoryStorage();
    const items: OutboxItem[] = [
      {
        id: "o1",
        text: "hello",
        conversationId: "c1",
        activeRoomId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        replyTo: { id: "m1", preview: "prev" },
        attachments: [{ id: "a1", name: "file.txt" }],
      },
    ];
    writeOutbox(items, storage);
    assert.deepEqual(readOutbox(storage), items);
  });

  it("drops malformed optional fields and entries without failing", () => {
    const storage = memoryStorage({
      [`${OUTBOX_KEY}:anon`]: JSON.stringify([
        {
          id: "o1",
          text: "ok",
          conversationId: null,
          activeRoomId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          replyTo: { id: 42 },
          attachments: "not-an-array",
        },
        { id: "bad", text: 123 },
        null,
        {
          id: "o2",
          text: "ok2",
          conversationId: "c2",
          activeRoomId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          attachments: [{ id: "a1", name: "x" }, { id: 5, name: "bad" }],
        },
      ]),
    });
    const items = readOutbox(storage);
    assert.equal(items.length, 2);
    assert.equal(items[0]?.replyTo, undefined);
    assert.deepEqual(items[0]?.attachments, []);
    assert.deepEqual(items[1]?.attachments, [{ id: "a1", name: "x" }]);
  });

  it("returns empty array for corrupt JSON", () => {
    const storage = memoryStorage({ [`${OUTBOX_KEY}:anon`]: "{" });
    assert.deepEqual(readOutbox(storage), []);
  });
});
