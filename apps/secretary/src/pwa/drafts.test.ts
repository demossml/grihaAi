import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { draftKey, readDraft, removeDraft, writeDraft, type DraftStorage } from "./drafts.js";

function memoryStorage(): DraftStorage & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("composer drafts", () => {
  it("keeps drafts per room/chat/new and clears empty text", () => {
    const storage = memoryStorage();
    assert.equal(draftKey("c1", null), "chat:c1");
    assert.equal(draftKey("r1", "r1"), "room:r1");
    assert.equal(draftKey(null, null), "new");
    writeDraft("chat:c1", "hello", storage);
    writeDraft("room:r1", "world", storage);
    assert.equal(readDraft("chat:c1", storage), "hello");
    assert.equal(readDraft("room:r1", storage), "world");
    writeDraft("chat:c1", "   ", storage);
    assert.equal(readDraft("chat:c1", storage), "");
  });

  it("removes drafts without touching others and survives corrupt storage", () => {
    const storage = memoryStorage();
    writeDraft("chat:c1", "hello", storage);
    writeDraft("chat:c2", "other", storage);
    removeDraft("chat:c1", storage);
    assert.equal(readDraft("chat:c1", storage), "");
    assert.equal(readDraft("chat:c2", storage), "other");
    storage.data["griha_secretary_drafts_v1:anon"] = "{broken";
    assert.equal(readDraft("chat:c2", storage), "");
  });
});
