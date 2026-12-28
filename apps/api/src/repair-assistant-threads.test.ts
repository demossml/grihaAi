import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { openSecretaryStore } from "@griha/secretary-data";
import {
  applyAssistantThreadRepair,
  planAssistantThreadRepair,
} from "./app/maintenance/repair-assistant-threads.js";

describe("repair assistant room threads", () => {
  it("moves only corrupted root-level assistant replies out of threads and is idempotent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-repair-threads-"));
    const dbPath = path.join(dir, "secretary.sqlite");
    const store = openSecretaryStore(dbPath);
    let corruptedRootId = "";
    let corruptedTurnId = "";
    let genuineThreadId = "";
    let rootId = "";
    let threadRootId = "";
    try {
      const owner = store.ensureOwner("777000558", "Owner");
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        kind: "group",
        title: "General",
      });
      rootId = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Гриша, что ты умеешь?",
      }).id;
      corruptedRootId = store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "Старый сломанный ответ",
        replyToMessageId: rootId,
      }).id;
      assert.equal(store.getMessage(corruptedRootId)?.threadRootId, rootId);

      threadRootId = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Обсуждение",
      }).id;
      const userThreadReply = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Ответ в ветке",
        replyToMessageId: threadRootId,
      });
      genuineThreadId = store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "Корректный ответ в ветке",
        replyToMessageId: userThreadReply.id,
      }).id;
      assert.equal(store.getMessage(genuineThreadId)?.threadRootId, threadRootId);

      const rootTurn = store.createTurn({
        conversationId: conv.id,
        userId: owner.id,
        tenantId: owner.tenantId,
        channel: "pwa",
        idempotencyKey: "root-turn",
      }).turn;
      const turnRoot = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        turnId: rootTurn.id,
        content: "Ещё один корневой запрос",
      });
      corruptedTurnId = store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        turnId: rootTurn.id,
        content: "Старый сломанный ответ с turn",
        replyToMessageId: turnRoot.id,
      }).id;
      assert.equal(store.getMessage(corruptedTurnId)?.threadRootId, turnRoot.id);

      const threadTurn = store.createTurn({
        conversationId: conv.id,
        userId: owner.id,
        tenantId: owner.tenantId,
        channel: "pwa",
        idempotencyKey: "thread-turn",
        threadRootId,
      }).turn;
      const threadUser = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        turnId: threadTurn.id,
        content: "Гриша, ответь в ветке",
        replyToMessageId: threadRootId,
      });
      const threadAssistant = store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        turnId: threadTurn.id,
        content: "Правильный ответ в ветке",
        replyToMessageId: threadUser.id,
      });
      assert.equal(threadAssistant.threadRootId, threadRootId);
    } finally {
      store.close();
    }

    const db = new BetterSqlite3(dbPath, { fileMustExist: true });
    try {
      const plan = planAssistantThreadRepair(db);
      assert.equal(plan.count, 2);
      assert.deepEqual(plan.message_ids.sort(), [corruptedRootId, corruptedTurnId].sort());

      const first = applyAssistantThreadRepair(db);
      assert.equal(first.updated, 2);
      assert.equal(first.remaining, 0);
      const repaired = db.prepare("SELECT thread_root_id FROM messages WHERE id = ?").get(corruptedRootId) as { thread_root_id?: string | null };
      assert.equal(repaired.thread_root_id ?? null, null);
      const genuine = db.prepare("SELECT thread_root_id FROM messages WHERE id = ?").get(genuineThreadId) as { thread_root_id?: string | null };
      assert.equal(genuine.thread_root_id, threadRootId);
      const rootRows = db
        .prepare("SELECT id FROM messages WHERE conversation_id = (SELECT conversation_id FROM messages WHERE id = ?) AND thread_root_id IS NULL")
        .all(rootId) as Array<{ id?: string }>;
      assert.ok(rootRows.some((row) => row.id === corruptedRootId));

      const second = applyAssistantThreadRepair(db);
      assert.equal(second.updated, 0);
      assert.equal(second.remaining, 0);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
