import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777000999";

describe("PWA follow-up tool inheritance", () => {
  it("keeps http_request for follow-ups after an API request and drops it for small talk", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER, "Owner");
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        title: "Coffee follow-up",
      });
      const turn = (key: string) =>
        store.createTurn({
          conversationId: conv.id,
          userId: owner.id,
          tenantId: owner.tenantId,
          channel: "pwa",
          idempotencyKey: key,
        }).turn;

      const first = buildDialogueContext({
        store,
        turn: turn("followup-1"),
        user: owner,
        userMessage: "Привет Ты можешь проверить проблемы с api?",
        requestedMode: "auto",
      });
      assert.equal(first.mode, "agent");
      assert.ok(first.selectedToolNames.includes("http_request"));

      store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "Да, могу проверить API 6.7 Coffee.",
      });

      const follow = buildDialogueContext({
        store,
        turn: turn("followup-2"),
        user: owner,
        userMessage: "Запроси что-нибудь сам",
        requestedMode: "auto",
      });
      assert.equal(follow.mode, "agent");
      assert.ok(follow.selectedToolNames.includes("http_request"));
      assert.ok(
        follow.messages.some((message) => message.content.includes("https://app.67coffee.ru/health")),
        "coffee API reference stays available for follow-up turns",
      );

      const follow2 = buildDialogueContext({
        store,
        turn: turn("followup-3"),
        user: owner,
        userMessage: "отправил Почему не отвечаешь",
        requestedMode: "auto",
      });
      assert.equal(follow2.mode, "agent");
      assert.ok(follow2.selectedToolNames.includes("http_request"));

      store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "За какой период нужен отчёт по точке «Багратиона» — за сегодня, за месяц или другой диапазон?",
      });
      const clarification = buildDialogueContext({
        store,
        turn: turn("followup-4"),
        user: owner,
        userMessage: "сегодня",
        requestedMode: "auto",
      });
      assert.equal(clarification.mode, "agent");
      assert.ok(clarification.selectedToolNames.includes("http_request"));

      const status = buildDialogueContext({
        store,
        turn: turn("followup-5"),
        user: owner,
        userMessage: "где отчёт",
        requestedMode: "auto",
      });
      assert.equal(status.mode, "agent");
      assert.ok(status.selectedToolNames.includes("http_request"));

      const chat = buildDialogueContext({
        store,
        turn: turn("followup-6"),
        user: owner,
        userMessage: "Как дела?",
        requestedMode: "auto",
      });
      assert.equal(chat.mode, "chat");
      assert.deepEqual(chat.selectedToolNames, []);

      const forcedChat = buildDialogueContext({
        store,
        turn: turn("followup-7"),
        user: owner,
        userMessage: "Запроси что-нибудь сам",
        requestedMode: "chat",
      });
      assert.equal(forcedChat.mode, "chat");
      assert.deepEqual(forcedChat.selectedToolNames, []);
    } finally {
      store.close();
    }
  });

  it("routes Telegram CLI setup and code follow-up through PWA context", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner(OWNER, "Owner");
      const conv = store.createConversation({
        tenantId: owner.tenantId,
        userId: owner.id,
        channel: "pwa",
        title: "TGCLI setup",
      });
      const turn = (key: string) =>
        store.createTurn({
          conversationId: conv.id,
          userId: owner.id,
          tenantId: owner.tenantId,
          channel: "pwa",
          idempotencyKey: key,
        }).turn;

      const first = buildDialogueContext({
        store,
        turn: turn("tgcli-1"),
        user: owner,
        userMessage: "Гриша, подключи Telegram CLI",
        requestedMode: "auto",
      });
      assert.equal(first.mode, "agent");
      assert.ok(first.selectedToolNames.includes("tgcli_auth_start"));
      assert.ok(first.selectedToolNames.includes("tgcli_status"));
      const systemText = first.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n");
      assert.ok(systemText.includes("my.telegram.org"), "system prompt contains setup instructions");
      assert.ok(systemText.includes("API development tools"), "system prompt contains API development tools step");
      assert.ok(systemText.includes("терминал"), "system prompt forbids terminal instructions");

      store.appendMessage({
        conversationId: conv.id,
        role: "assistant",
        content: "Код отправлен в Telegram. Пришли код в чат?",
      });
      const code = buildDialogueContext({
        store,
        turn: turn("tgcli-2"),
        user: owner,
        userMessage: "12345",
        requestedMode: "auto",
      });
      assert.equal(code.mode, "agent");
      assert.ok(code.selectedToolNames.includes("tgcli_auth_code"));
    } finally {
      store.close();
    }
  });
});
