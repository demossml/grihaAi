import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("message thread membership contract", () => {
  it("keeps assistant replies root-level when threadRootId is explicitly null", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000555", "Owner");
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        kind: "group",
        title: "Room",
      });
      const root = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Гриша, что ты умеешь?",
      });
      const answer = store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "Я умею отвечать в комнате.",
        replyToMessageId: root.id,
        threadRootId: null,
      });
      assert.equal(answer.replyToMessageId, root.id);
      assert.equal(answer.threadRootId, undefined);

      const timeline = store.listRoomMessages({ roomId: conv.id, rootOnly: true });
      assert.deepEqual(timeline.map((message) => message.id), [root.id, answer.id]);
      assert.equal(timeline[0]?.replyCount, 0);
      assert.deepEqual(store.listThreadRepliesForRoom(root.id), []);
    } finally {
      store.close();
    }
  });

  it("preserves user thread creation and explicit assistant thread replies", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000556", "Owner");
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        kind: "group",
        title: "Threads",
      });
      const root = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Корень",
      });
      const userReply = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Ответ в ветке",
        replyToMessageId: root.id,
      });
      assert.equal(userReply.threadRootId, root.id);

      const nested = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorId: owner.id,
        content: "Вложенный ответ",
        replyToMessageId: userReply.id,
      });
      assert.equal(nested.threadRootId, root.id);

      const assistant = store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "Ответ Гриши в ветке",
        replyToMessageId: nested.id,
        threadRootId: root.id,
      });
      assert.equal(assistant.threadRootId, root.id);
      assert.equal(assistant.replyToMessageId, nested.id);
      assert.deepEqual(
        store.listThreadRepliesForRoom(root.id).map((message) => message.id),
        [userReply.id, nested.id, assistant.id],
      );
      assert.deepEqual(
        store.listRoomMessages({ roomId: conv.id, rootOnly: true }).map((message) => message.id),
        [root.id],
      );
    } finally {
      store.close();
    }
  });

  it("persists stored authorName for users without authorId (e.g. Telegram bridge)", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000560", "Owner");
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        kind: "group",
        title: "Telegram",
      });
      const saved = store.appendMessage({
        conversationId: conv.id,
        role: "user",
        authorType: "telegram",
        authorName: "Гость из Telegram",
        content: "Привет из Telegram",
      });
      assert.equal(store.getMessage(saved.id)?.authorName, "Гость из Telegram");
      assert.equal(store.listRoomMessages({ roomId: conv.id, rootOnly: true })[0]?.authorName, "Гость из Telegram");
    } finally {
      store.close();
    }
  });

  it("normalizes nested threadRootId and rejects cross-conversation or empty roots", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000557", "Owner");
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        kind: "group",
        title: "A",
      });
      const other = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        kind: "group",
        title: "B",
      });
      const root = store.appendMessage({ conversationId: conv.id, role: "user", authorId: owner.id, content: "root" });
      const reply = store.appendMessage({ conversationId: conv.id, role: "user", authorId: owner.id, content: "reply", replyToMessageId: root.id });
      const normalized = store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "nested root normalized",
        threadRootId: reply.id,
      });
      assert.equal(normalized.threadRootId, root.id);

      const foreign = store.appendMessage({ conversationId: other.id, role: "user", authorId: owner.id, content: "foreign" });
      assert.throws(
        () => store.appendMessage({ conversationId: conv.id, role: "assistant", content: "bad", threadRootId: foreign.id }),
        /invalid_thread_root/,
      );
      assert.throws(
        () => store.appendMessage({ conversationId: conv.id, role: "assistant", content: "bad", threadRootId: "" }),
        /invalid_thread_root/,
      );
      assert.throws(
        () => store.appendMessage({ conversationId: conv.id, role: "assistant", content: "bad", replyToMessageId: foreign.id }),
        /invalid_reply_to_message/,
      );
    } finally {
      store.close();
    }
  });
});
