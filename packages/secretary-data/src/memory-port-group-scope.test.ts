import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, SqliteSecretaryMemoryPort, type SecretaryStore } from "./index.js";

describe("SqliteSecretaryMemoryPort group scope (MEM-1)", () => {
  let store: SecretaryStore;
  let tmpDir = "";
  let ownerId = "";
  let tenantId = "";
  let roomId = "";

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-mem-group-"));
    store = openSecretaryStore(path.join(tmpDir, "secretary.sqlite"));
    const owner = store.ensureOwner("777000666", "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    roomId = store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Комната", kind: "group" }).id;
  });

  after(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("group scope never returns personal memories without a source conversation", () => {
    store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "Мой личный пароль и сейф" });
    store.addMemory({ tenantId, userId: ownerId, kind: "decision", text: "В комнате решили: сейф у входа", sourceConversationId: roomId });

    const port = new SqliteSecretaryMemoryPort(store);
    const group = port.recallSync({
      scope: { tenantId, userId: ownerId, conversationId: roomId, scope: "group" },
      query: "сейф",
      limit: 10,
    });
    assert.equal(group.records.some((r) => r.text.includes("пароль")), false, "личный факт не должен утекать в комнату");
    assert.equal(group.records.some((r) => r.text.includes("сейф у входа")), true);

    const personal = port.recallSync({
      scope: { tenantId, userId: ownerId, conversationId: roomId, scope: "personal" },
      query: "сейф",
      limit: 10,
    });
    assert.equal(personal.records.some((r) => r.text.includes("пароль")), true);
  });
});
