import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TelegramApiExt } from "../../src/services/telegram/TelegramApiExt.js";
import {
  buildExpenseTable,
  renderRichToText,
  toRichPayload,
} from "../../src/services/telegram/TelegramRichRenderer.js";
import { TelegramStreamingService } from "../../src/services/telegram/TelegramStreamingService.js";
import { TelegramBridge } from "../../.pi/extensions/telegram-bot/TelegramBridge.js";
import type { TelegramSendExtra } from "../../.pi/extensions/telegram-bot/TelegramBridge.js";
import { TelegramBotController, type TelegramBotLike } from "../../.pi/extensions/telegram-bot/TelegramBotController.js";
import type { InlineButton } from "../../src/utils/telegram/session-files.js";

describe("TelegramApiExt", () => {
  it("sends drafts, rich messages and ephemeral messages through raw calls", async () => {
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    const ext = new TelegramApiExt(async (method, payload) => {
      calls.push({ method, payload });
      return { ok: true };
    });
    await ext.sendMessageDraft(10, 77, "черновик", { messageThreadId: 5, canStop: true });
    await ext.sendRichMessage(10, { html: "<p>ok</p>" }, { messageThreadId: 5 });
    await ext.sendEphemeralMessage(10, "секрет", { receiverUserId: 42, parseMode: "HTML" });
    await ext.setMySettings({ canReadAllGroupMessages: false });

    assert.equal(calls[0]?.method, "sendMessageDraft");
    assert.equal(calls[0]?.payload.draft_id, 77);
    assert.equal(calls[0]?.payload.can_stop, true);
    assert.equal(calls[1]?.method, "sendRichMessage");
    assert.deepEqual(calls[1]?.payload.rich_message, { html: "<p>ok</p>" });
    assert.equal(calls[2]?.method, "sendMessage");
    assert.equal(
      (calls[2]?.payload.ephemeral_message_parameters as { receiver_user_id?: number })?.receiver_user_id,
      42,
    );
    assert.equal(calls[2]?.payload.receiver_user_id, undefined);
    assert.equal(calls[3]?.method, "setMySettings");
    assert.equal(calls[3]?.payload.can_read_all_group_messages, false);
  });

  it("fails clearly when raw API is unavailable", async () => {
    const ext = new TelegramApiExt();
    await assert.rejects(() => ext.sendMessageDraft(1, 2, "x"), /raw Telegram API unavailable/);
  });
});

describe("TelegramRichRenderer", () => {
  it("renders structured tables/cards to safe HTML fallback", () => {
    const rich = buildExpenseTable("Расходы <неделя>", [
      { merchant: "Кофе & Co", amount: 1234.5, currency: "₽", date: "2026-12-17" },
    ]);
    const text = renderRichToText(rich);
    assert.match(text, /Расходы &lt;неделя&gt;/);
    assert.match(text, /Кофе &amp; Co/);
    assert.match(text, /1234\.50 ₽/);
    const payload = toRichPayload(rich);
    assert.equal(payload.version, undefined);
    assert.equal(typeof payload.html, "string");
    assert.match(String(payload.html), /<table>/);
    assert.match(String(payload.html), /Расходы &lt;неделя&gt;/);
  });
});

describe("TelegramStreamingService", () => {
  it("uses native drafts and falls back to the progress transport on native failure", async () => {
    const drafts: Array<{ chatId: number; draftId: number; text: string }> = [];
    const fallbackUpdates: string[] = [];
    let finishCalls = 0;
    let nativeShouldFail = false;
    const service = new TelegramStreamingService({
      native: {
        sendDraft: async (chatId, draftId, text) => {
          if (nativeShouldFail) throw new Error("unsupported");
          drafts.push({ chatId, draftId, text });
        },
      },
      fallback: {
        update: async (_chatId, _threadId, text) => {
          fallbackUpdates.push(text);
        },
        finish: async () => {
          finishCalls++;
        },
      },
      throttleMs: 0,
    });

    await service.update(10, "5", "первый");
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]?.text, "первый");

    nativeShouldFail = true;
    await service.update(10, "5", "второй");
    assert.equal(fallbackUpdates.at(-1), "второй");
    await service.update(10, "5", "третий");
    assert.equal(fallbackUpdates.at(-1), "третий");
    await service.finish(10, "5");
    assert.equal(finishCalls, 1);
  });

  it("stop finishes the stream and invokes onStop", async () => {
    const events: string[] = [];
    const service = new TelegramStreamingService({
      fallback: {
        update: async () => undefined,
        finish: async () => {
          events.push("finish");
        },
      },
      throttleMs: 0,
      onStop: async () => {
        events.push("stop");
      },
    });
    await service.update(1, undefined, "текст");
    await service.stop(1);
    assert.deepEqual(events, ["finish", "stop"]);
  });
});

describe("TelegramBridge ephemeral approvals", () => {
  it("marks group replies with inline buttons as ephemeral for the requester", async () => {
    const sent: Array<{ chatId: number; text: string; extra?: TelegramSendExtra }> = [];
    const bridge = new TelegramBridge(
      [42],
      async () => ({
        text: "Нужно подтверждение",
        inlineButtons: [[{ text: "Одобрить", callbackData: "approve:abc" }]],
      }),
      async (chatId, text, _file, extra) => {
        sent.push({ chatId, text, extra });
      },
      { prefilter: () => true, aclCheck: () => true },
    );
    await bridge.handleUpdate({
      updateId: 1,
      message: {
        from: { id: 42, firstName: "Анна" },
        chat: { id: -100, type: "supergroup", title: "Группа" },
        messageId: 7,
        text: "оплати счёт",
        groupConfigured: true,
      },
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.extra?.ephemeralReceiverUserId, 42);
  });

  it("does not mark ordinary group replies as ephemeral", async () => {
    const sent: Array<{ extra?: TelegramSendExtra }> = [];
    const bridge = new TelegramBridge(
      [42],
      async () => ({ text: "обычный ответ" }),
      async (_chatId, _text, _file, extra) => {
        sent.push({ extra });
      },
      { prefilter: () => true, aclCheck: () => true },
    );
    await bridge.handleUpdate({
      updateId: 2,
      message: {
        from: { id: 42, firstName: "Анна" },
        chat: { id: -100, type: "supergroup", title: "Группа" },
        messageId: 8,
        text: "привет",
        groupConfigured: true,
      },
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.extra?.ephemeralReceiverUserId, undefined);
  });
});

describe("TelegramBotController ephemeral delivery", () => {
  it("uses raw ephemeral sendMessage for group approval cards", async () => {
    const sent: Array<{ chatId: number; text: string; extra?: Record<string, unknown> }> = [];
    const rawCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    const buttons: InlineButton[][] = [[{ text: "Ок", callbackData: "approve:1" }]];
    let messageHandler: ((ctx: unknown) => unknown) | undefined;
    const bot: TelegramBotLike = {
      on: (filter, handler) => {
        if (filter === "message") messageHandler = handler as (ctx: unknown) => unknown;
      },
      start: async () => undefined,
      stop: async () => undefined,
      api: {
        sendMessage: async (chatId, text, extra) => {
          sent.push({ chatId, text, extra: extra as Record<string, unknown> | undefined });
          return { message_id: 1 };
        },
        sendDocument: async () => ({ message_id: 2 }),
        sendChatAction: async () => undefined,
        setMyCommands: async () => undefined,
        setMessageReaction: async () => undefined,
        getChatMember: async () => ({ status: "administrator" }),
        raw: async (method, payload) => {
          rawCalls.push({ method, payload });
          if (
            method === "sendMessage" &&
            (payload.ephemeral_message_parameters as { receiver_user_id?: number } | undefined)
              ?.receiver_user_id !== undefined
          ) {
            return { ok: true };
          }
          throw new Error("unsupported");
        },
      },
    };
    const controller = new TelegramBotController(
      async () => ({ text: "подтвердите", inlineButtons: buttons }),
      [123],
      () => bot,
      { getBotSelf: () => ({ id: 1, username: "griha_bot" }), getGroupConfigured: () => true },
    );
    controller.start("token");
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const ctx = {
      update: { update_id: 1 },
      message: {
        from: { id: 123, first_name: "Анна" },
        chat: { id: -100, type: "supergroup", title: "Рабочая" },
        text: "подтвердите",
        message_id: 10,
      },
    };
    assert.ok(messageHandler, "message handler should be registered");
    await messageHandler!(ctx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.ok(
      rawCalls.some(
        (c) =>
          c.method === "sendMessage" &&
          (c.payload.ephemeral_message_parameters as { receiver_user_id?: number } | undefined)
            ?.receiver_user_id === 123,
      ),
    );
    assert.equal(
      sent.some((s) => s.chatId === -100 && s.extra?.receiver_user_id === undefined),
      false,
      "ephemeral card must not be sent to the group",
    );
    await controller.stop();
  });
});
