import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, SqliteSecretaryMemoryPort, type SecretaryStore } from "./index.js";

describe("SqliteSecretaryMemoryPort", () => {
  let store: SecretaryStore;
  let tmpDir = "";
  let ownerId = "";
  let tenantId = "";
  let personalConversationId = "";
  let groupConversationId = "";

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-memory-port-"));
    store = openSecretaryStore(path.join(tmpDir, "secretary.sqlite"));
    const owner = store.ensureOwner("777001111", "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    personalConversationId = store.createConversation({
      tenantId,
      userId: ownerId,
      channel: "pwa",
      title: "Personal",
    }).id;
    groupConversationId = store.createConversation({
      tenantId,
      userId: ownerId,
      channel: "pwa",
      title: "Group",
      kind: "group",
    }).id;
  });

  after(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("separates personal and group recall by conversation scope", () => {
    store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "preference",
      text: "Любит кофе по утрам",
      sourceConversationId: personalConversationId,
    });
    store.addMemory({
      tenantId,
      userId: ownerId,
      kind: "decision",
      text: "В группе решили пить кофе в 11",
      sourceConversationId: groupConversationId,
    });
    const port = new SqliteSecretaryMemoryPort(store);
    const personal = port.recallSync({
      scope: { tenantId, userId: ownerId, conversationId: personalConversationId, scope: "personal" },
      query: "кофе",
      limit: 10,
    });
    assert.ok(personal.records.some((item) => item.text.includes("утрам")));
    assert.equal(personal.records.some((item) => item.text.includes("11")), false);
    const group = port.recallSync({
      scope: { tenantId, userId: ownerId, conversationId: groupConversationId, scope: "group" },
      query: "кофе",
      limit: 10,
    });
    assert.ok(group.records.some((item) => item.text.includes("11")));
    assert.equal(group.records.some((item) => item.text.includes("утрам")), false);
    const missingGroupId = port.recallSync({
      scope: { tenantId, userId: ownerId, scope: "group" },
      query: "кофе",
    });
    assert.equal(missingGroupId.records.length, 0);
  });

  it("escapes LIKE wildcards when searching episodic memories", () => {
    const user = store.createUser({ tenantId, telegramId: "777001112", displayName: "Like User", role: "employee" });
    store.createEpisodicMemory({
      tenantId,
      userId: user.id,
      title: "кот Вася",
      summary: "любит 1000 рублей",
      facts: ["кот"],
      citations: [],
      contentHash: "like-wildcard-1",
    });
    assert.equal(store.searchEpisodicMemories({ tenantId, userId: user.id, query: "%" }).length, 0);
    assert.equal(store.searchEpisodicMemories({ tenantId, userId: user.id, query: "_" }).length, 0);
    assert.equal(store.searchEpisodicMemories({ tenantId, userId: user.id, query: "кот" }).length, 1);
    assert.equal(store.searchEpisodicMemories({ tenantId, userId: user.id, query: "100%" }).length, 0);
  });

  it("deduplicates remember, respects limit/maxChars and supports async recall/forget", async () => {
    const port = new SqliteSecretaryMemoryPort(store);
    const scope = { tenantId, userId: ownerId, conversationId: personalConversationId, scope: "personal" as const };
    const first = await port.remember({ scope, kind: "fact", text: "Любит чай с бергамотом", sourceMessageId: "msg-1" });
    const second = await port.remember({ scope, kind: "fact", text: "  любит чай с бергамотом " });
    assert.equal(first.id, second.id);
    const recalled = await port.recall({ scope, query: "бергамот", limit: 1, maxChars: 80 });
    assert.equal(recalled.records.length, 1);
    assert.equal(recalled.records[0]?.sourceMessageId, "msg-1");
    assert.ok(recalled.totalChars <= 80);
    assert.equal(await port.forget(scope, first.id), true);
    assert.equal(await port.forget(scope, first.id), false);
    const afterDelete = await port.recall({ scope, query: "бергамот" });
    assert.equal(afterDelete.records.some((item) => item.id === first.id), false);
  });
});
