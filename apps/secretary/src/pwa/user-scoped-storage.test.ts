import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { draftKey, readDraft, setDraftsUser, writeDraft } from "./drafts.js";
import { readOutbox, setOutboxUser, writeOutbox, type OutboxItem } from "./outbox.js";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    keys: () => [...map.keys()],
  };
}

const item: OutboxItem = { id: "o1", text: "queued", conversationId: null, activeRoomId: null, createdAt: "2026-01-01T00:00:00.000Z", attachments: [] };

describe("W6-14 FU-A-06 user-scoped localStorage", () => {
  it("binds drafts and outbox to the current user", () => {
    const storage = memoryStorage();
    setDraftsUser("u1");
    writeDraft(draftKey("c1", null), "draft of u1", storage);
    assert.equal(readDraft(draftKey("c1", null), storage), "draft of u1");
    assert.ok(storage.keys().some((key) => key.includes("u1")));

    setDraftsUser("u2");
    assert.equal(readDraft(draftKey("c1", null), storage), "");
    writeDraft(draftKey("c1", null), "draft of u2", storage);
    setDraftsUser("u1");
    assert.equal(readDraft(draftKey("c1", null), storage), "draft of u1");

    setOutboxUser("u1");
    writeOutbox([item], storage);
    setOutboxUser("u2");
    assert.equal(readOutbox(storage).length, 0);
    setOutboxUser("u1");
    assert.equal(readOutbox(storage).length, 1);
  });
});
