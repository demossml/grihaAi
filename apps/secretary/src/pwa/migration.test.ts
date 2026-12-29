import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { setDraftsUser, readDraft, writeDraft, type DraftStorage } from "./drafts.js";
import { OUTBOX_KEY, setOutboxUser, readOutbox, writeOutbox, type OutboxStorage, type OutboxItem } from "./outbox.js";

function storage(initial: Record<string, string> = {}): DraftStorage & OutboxStorage & { data: Record<string, string>; removed: string[] } {
  const data = { ...initial };
  const removed: string[] = [];
  return {
    data,
    removed,
    getItem: (key) => (key in data ? data[key]! : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      removed.push(key);
      delete data[key];
    },
  };
}

describe("V4-12 / D19 legacy drafts & outbox migration", () => {
  it("migrates legacy drafts key and keeps data", () => {
    setDraftsUser("u1");
    const s = storage({ griha_secretary_drafts_v1: JSON.stringify({ "chat:c1": "legacy draft" }) });
    assert.equal(readDraft("chat:c1", s), "legacy draft");
    assert.deepEqual(s.removed, ["griha_secretary_drafts_v1"]);
    assert.equal(s.data["griha_secretary_drafts_v1"], undefined);
    assert.ok(s.data["griha_secretary_drafts_v1:u1"]);
    assert.equal(readDraft("chat:c1", s), "legacy draft", "migration is idempotent");
  });

  it("keeps the legacy key until the user context is known", () => {
    setDraftsUser("");
    const s = storage({ griha_secretary_drafts_v1: JSON.stringify({ "chat:c1": "before login" }) });
    assert.equal(readDraft("chat:c1", s), "", "anonymous read must not consume legacy data");
    assert.ok(s.data["griha_secretary_drafts_v1"], "legacy key survives anonymous read");
    setDraftsUser("u1");
    assert.equal(readDraft("chat:c1", s), "before login");
    assert.equal(s.data["griha_secretary_drafts_v1"], undefined);
  });

  it("does not overwrite existing new-key data", () => {
    setDraftsUser("u1");
    const s = storage({
      griha_secretary_drafts_v1: JSON.stringify({ "chat:c1": "old" }),
      "griha_secretary_drafts_v1:u1": JSON.stringify({ "chat:c1": "new" }),
    });
    assert.equal(readDraft("chat:c1", s), "new");
    assert.equal(s.data["griha_secretary_drafts_v1"], undefined);
  });

  it("migrates legacy outbox key", () => {
    setOutboxUser("u1");
    const items: OutboxItem[] = [
      { id: "o1", text: "queued", conversationId: null, activeRoomId: null, createdAt: "2026-01-01T00:00:00.000Z", attachments: [] },
    ];
    const s = storage({ [OUTBOX_KEY]: JSON.stringify(items) });
    assert.deepEqual(readOutbox(s), items);
    assert.equal(s.data[OUTBOX_KEY], undefined);
    assert.ok(s.data[`${OUTBOX_KEY}:u1`]);
    writeOutbox(items, s);
    assert.deepEqual(readOutbox(s), items);
  });
});
