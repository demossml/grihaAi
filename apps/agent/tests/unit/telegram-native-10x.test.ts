import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { TelegramApiExt } from "../../src/services/telegram/TelegramApiExt.js";
import {
  TelegramWidgetService,
  assertWidgetHtml,
  type TelegramWidgetState,
} from "../../src/services/telegram/TelegramWidgetService.js";
import { renderWidget } from "../../src/services/telegram/TelegramWidgetTemplates.js";
import {
  buildButtonsRow,
  renderRichHtml,
  toRichPayload,
} from "../../src/services/telegram/TelegramRichRenderer.js";
import { TelegramSettingsService, runTelegramSettingsCommand } from "../../src/services/telegram/TelegramSettingsService.js";
import { TelegramPollService } from "../../src/services/telegram/TelegramPollService.js";
import {
  BusinessResponder,
  GuestResponder,
  ManagedBotPool,
  buildCommunityDigest,
} from "../../src/services/telegram/TelegramModesRuntime.js";
import {
  BusinessModeService,
  CommunitiesService,
  GuestModeService,
  ManagedBotService,
} from "../../src/services/telegram/TelegramModesService.js";
import { GroupMemoryService } from "../../src/services/memory/GroupMemoryService.js";
import { TokenVault } from "../../src/services/connectors/TokenVault.js";
import { TelegramStreamingService } from "../../src/services/telegram/TelegramStreamingService.js";
import { TelegramBotController, type TelegramBotLike } from "../../.pi/extensions/telegram-bot/TelegramBotController.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-10x-"));
  dirs.push(dir);
  return dir;
}

describe("TelegramApiExt 10.x", () => {
  it("sends widgets, widget queries, rich drafts, polls and business/guest replies", async () => {
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    const ext = new TelegramApiExt(async (method, payload) => {
      calls.push({ method, payload });
      if (method === "sendWidget") return { message_id: 100, widget: { id: "w1" } };
      if (method === "sendSharedWidget") return { message_id: 101, widget: { id: "w1" } };
      if (method === "sendPoll") return { message_id: 102, poll: { id: "p1" } };
      if (method === "getMe") {
        return {
          id: 1,
          username: "griha_bot",
          active_usernames: ["griha_bot"],
          has_topics_enabled: true,
          has_topic_sidebar: true,
        };
      }
      return true;
    });

    const widget = await ext.sendWidget(10, "<h3>hi</h3>", {
      caption: "Hi",
      allowQueries: true,
      chatData: '{"v":1}',
      width: 300,
    });
    assert.deepEqual(widget, { messageId: 100, widgetId: "w1" });
    assert.equal(calls[0]?.payload.chat_data, '{"v":1}');
    assert.equal(calls[0]?.payload.allow_queries, true);

    await ext.sendSharedWidget(10, "w1", { chatData: "{}" });
    await ext.answerWidgetQuery("q1", '{"ok":true}');
    await ext.editMessageWidgetData(10, 100, { chatData: '{"rev":2}' });
    await ext.editSharedWidgetData("w1", { publicData: "{}", cacheTime: 10 });
    await ext.sendRichMessageDraft(10, 5, { html: "<p>x</p>" }, { canStop: true, keepOnStop: true });
    await ext.sendEphemeralMessage(10, "secret", {
      receiverUserId: 42,
      callbackQueryId: "cq1",
      replaceCallbackQueryMessage: true,
    });
    await ext.editEphemeralMessageText(10, 42, 7, "new");
    await ext.editEphemeralMessageReplyMarkup(10, 42, 7, { inline_keyboard: [] });
    await ext.deleteEphemeralMessage(10, 42, 7);
    const poll = await ext.sendPoll(10, {
      question: "Q?",
      options: ["A", "B"],
      isAnonymous: false,
      allowsRevoting: true,
    });
    assert.deepEqual(poll, { messageId: 102, pollId: "p1" });
    await ext.setMySettings({ hasTopicsEnabled: true, callbackQueryMode: "auto" });
    await ext.sendBusinessMessage(10, "bc1", "hello");
    await ext.answerGuestQuery("gq1", {
      type: "article",
      id: "g1",
      title: "Answer",
      input_message_content: { message_text: "hello" },
    });
    await ext.deleteMessageReaction(10, 100);
    await ext.deleteAllMessageReactions(10, 100);
    await ext.sendLivePhoto(10, "p", "lp");

    const byMethod = (name: string) => calls.find((call) => call.method === name);
    assert.equal(byMethod("sendSharedWidget")?.payload.widget_id, "w1");
    assert.equal(byMethod("answerWidgetQuery")?.payload.widget_query_id, "q1");
    assert.equal(byMethod("editMessageWidgetData")?.payload.chat_data, '{"rev":2}');
    assert.equal(byMethod("editSharedWidgetData")?.payload.cache_time, 10);
    assert.equal(byMethod("sendRichMessageDraft")?.payload.can_stop, true);
    const ephemeral = byMethod("sendMessage")?.payload;
    assert.deepEqual(ephemeral?.ephemeral_message_parameters, {
      receiver_user_id: 42,
      callback_query_id: "cq1",
      replace_callback_query_message: true,
    });
    assert.equal(ephemeral?.receiver_user_id, undefined);
    assert.equal(byMethod("editEphemeralMessageText")?.payload.ephemeral_message_id, 7);
    assert.equal(byMethod("deleteEphemeralMessage")?.payload.ephemeral_message_id, 7);
    assert.equal(byMethod("sendPoll")?.payload.is_anonymous, false);
    assert.equal(byMethod("sendPoll")?.payload.allows_revoting, true);
    assert.equal(byMethod("setMySettings")?.payload.has_topics_enabled, true);
    assert.equal(byMethod("setMySettings")?.payload.callback_query_mode, "auto");
    assert.ok(
      calls.some(
        (call) =>
          call.method === "sendMessage" && call.payload.business_connection_id === "bc1",
      ),
    );
    assert.equal(byMethod("answerGuestQuery")?.payload.guest_query_id, "gq1");
    assert.equal(byMethod("sendLivePhoto")?.payload.live_photo, "lp");
  });

  it("getBotFullInfo parses BotFullInfo and fails clearly without raw", async () => {
    const ext = new TelegramApiExt(async () => ({
      id: 7,
      username: "b",
      active_usernames: ["b", "b2"],
      has_topics_enabled: true,
      has_topic_sidebar: true,
    }));
    const info = await ext.getBotFullInfo();
    assert.equal(info.has_topic_sidebar, true);
    await assert.rejects(() => new TelegramApiExt().sendWidget(1, "x"), /raw Telegram API unavailable/);
  });
});

describe("Telegram widgets", () => {
  it("keeps every template within the HTML and zlib limits", () => {
    const states: TelegramWidgetState[] = [
      {
        v: 1,
        kind: "finance",
        rev: 1,
        total: 100,
        budget: 500,
        currency: "RUB",
        categories: [{ name: "Кафе", amount: 100 }],
      },
      {
        v: 1,
        kind: "approval",
        rev: 1,
        items: [{ id: "a1", title: "pay invoice", status: "pending" }],
      },
      {
        v: 1,
        kind: "receipt",
        rev: 1,
        items: [{ id: "r1", merchant: "Shop", amount: 10, status: "needs_review" }],
      },
      {
        v: 1,
        kind: "group_status",
        rev: 1,
        groups: [{ title: "Team", messages: 5 }],
        queue: 0,
        handoffs: 1,
      },
    ];
    for (const state of states) {
      const rendered = renderWidget(state.kind, state);
      assert.ok(rendered.caption.length > 0);
      assert.doesNotThrow(() => assertWidgetHtml(rendered.html));
    }
  });

  it("stores state, answers queries and updates chat_data after a valid approval action", async () => {
    const dir = tmpDir();
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    let editShouldFail = false;
    const service = new TelegramWidgetService({
      dbPath: path.join(dir, "widgets.sqlite"),
      rawCall: async (method, payload) => {
        calls.push({ method, payload });
        if (method === "sendWidget") return { message_id: 42, widget: {} };
        if (method === "editMessageWidgetData" && editShouldFail) throw new Error("edit failed");
        return true;
      },
      onAction: (input) => {
        if (input.kind === "approval" && input.action === "approve") {
          return {
            state: {
              v: 1,
              kind: "approval",
              rev: input.state.rev + 1,
              items: [{ id: input.arg ?? "", title: "pay", status: "approved" }],
            },
            result: { ok: true },
          };
        }
        return { result: { ok: true } };
      },
    });
    const state: TelegramWidgetState = {
      v: 1,
      kind: "approval",
      rev: 1,
      items: [{ id: "a1", title: "pay", status: "pending" }],
    };
    const sent = await service.sendWidget(10, "42", state);
    assert.equal(sent.messageId, 42);
    assert.equal(calls[0]?.payload.allow_queries, true);

    await service.handleQuery({
      id: "q1",
      userId: "42",
      chatId: "10",
      chatType: "private",
      messageId: "42",
      data: "approve:a1",
    });
    const answer = calls.find((c) => c.method === "answerWidgetQuery");
    const edit = calls.find((c) => c.method === "editMessageWidgetData");
    assert.ok(answer);
    assert.equal(answer?.payload.widget_query_id, "q1");
    assert.ok(edit);
    const chatData = JSON.parse(String(edit?.payload.chat_data)) as TelegramWidgetState;
    assert.equal(chatData.kind, "approval");
    assert.equal(chatData.rev, 2);

    // duplicate query id: no second state edit
    const before = calls.filter((c) => c.method === "editMessageWidgetData").length;
    await service.handleQuery({
      id: "q1",
      userId: "42",
      chatId: "10",
      chatType: "private",
      messageId: "42",
      data: "approve:a1",
    });
    assert.equal(calls.filter((c) => c.method === "editMessageWidgetData").length, before);

    // edit failure: answer is still sent, state is not advanced in DB
    editShouldFail = true;
    await service.handleQuery({
      id: "q2",
      userId: "42",
      chatId: "10",
      chatType: "private",
      messageId: "42",
      data: "approve:a1",
    });
    assert.ok(calls.some((c) => c.method === "answerWidgetQuery" && c.payload.widget_query_id === "q2"));
    service.close();
  });

  it("rejects foreign users, groups and missing widgets with an answer", async () => {
    const dir = tmpDir();
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    const service = new TelegramWidgetService({
      dbPath: path.join(dir, "widgets.sqlite"),
      rawCall: async (method, payload) => {
        calls.push({ method, payload });
        if (method === "sendWidget") return { message_id: 5, widget: {} };
        return true;
      },
    });
    await service.sendWidget(10, "42", {
      v: 1,
      kind: "finance",
      rev: 1,
      total: 1,
      categories: [],
    });
    await service.handleQuery({
      id: "q-foreign",
      userId: "99",
      chatId: "10",
      chatType: "private",
      messageId: "5",
      data: "refresh",
    });
    await service.handleQuery({
      id: "q-group",
      userId: "42",
      chatId: "-100",
      chatType: "group",
      messageId: "5",
      data: "refresh",
    });
    await service.handleQuery({
      id: "q-missing",
      userId: "42",
      chatId: "10",
      chatType: "private",
      messageId: "404",
      data: "refresh",
    });
    const answers = calls.filter((c) => c.method === "answerWidgetQuery");
    assert.equal(answers.length, 3);
    assert.match(String(answers[0]?.payload.data), /WIDGET_FORBIDDEN/);
    assert.match(String(answers[1]?.payload.data), /WIDGET_PRIVATE_ONLY/);
    assert.match(String(answers[2]?.payload.data), /WIDGET_NOT_FOUND/);
    service.close();
  });
});

describe("Rich messages v2", () => {
  it("renders valid InputRichMessage HTML with buttons and details", () => {
    const rich = buildButtonsRow(
      [[{ type: "callback_data", text: "Одобрить", data: "approve:1" }]],
      "Отчёт",
    );
    rich.blocks.push({
      type: "details",
      summary: "Детали",
      blocks: [{ type: "table", headers: ["A"], rows: [["1"]] }],
    });
    const html = renderRichHtml(rich);
    assert.match(html, /<tg-button type="callback_data" data="approve:1">Одобрить<\/tg-button>/);
    assert.match(html, /<details><summary>Детали<\/summary><table>/);
    assert.deepEqual(Object.keys(toRichPayload(rich)), ["html"]);
  });
});

describe("Settings service", () => {
  it("reads BotFullInfo, applies partial settings and returns botinvite link", async () => {
    const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    let topics = false;
    const raw = async (method: string, payload: Record<string, unknown>) => {
      calls.push({ method, payload });
      if (method === "setMySettings" && typeof payload.has_topics_enabled === "boolean") {
        topics = payload.has_topics_enabled;
      }
      if (method === "getMe") {
        return {
          id: 1,
          username: "griha_bot",
          has_topics_enabled: topics,
          has_topic_sidebar: topics,
          can_read_all_group_messages: false,
        };
      }
      return true;
    };
    const service = new TelegramSettingsService(() => raw);
    const info = await service.getInfo();
    assert.equal(info.username, "griha_bot");
    assert.equal(info.hasTopicsEnabled, false);
    const result = await runTelegramSettingsCommand(service, "topics on");
    assert.match(result.reply, /on/);
    const settingsCall = calls.find((c) => c.method === "setMySettings");
    assert.equal(settingsCall?.payload.has_topics_enabled, true);
    assert.equal(settingsCall?.payload.has_topic_sidebar, true);
    assert.equal(await service.inviteLink(), "https://t.me/botinvite/griha_bot");
  });
});

describe("Polls service", () => {
  it("sends a poll, records answers and computes results", async () => {
    const dir = tmpDir();
    const calls: Array<Record<string, unknown>> = [];
    const service = new TelegramPollService(
      () => async (_method: string, payload: Record<string, unknown>) => {
        calls.push(payload);
        return { message_id: 77, poll: { id: "poll-1" } };
      },
      { dbPath: path.join(dir, "polls.sqlite") },
    );
    const sent = await service.sendPoll(-100, {
      question: "Где обедаем?",
      options: ["Кафе", "Офис"],
      isAnonymous: false,
    });
    assert.equal(sent.pollId, "poll-1");
    assert.equal(calls[0]?.is_anonymous, false);
    service.recordAnswer({ pollId: "poll-1", userId: "42", optionIds: [1] });
    service.recordAnswer({ pollId: "poll-1", userId: "43", optionIds: [0, 1] });
    const results = service.getResults("poll-1");
    assert.equal(results.totalVotes, 2);
    assert.equal(results.byOption["1"], 2);
    assert.equal(results.byOption["0"], 1);
    service.close();
  });
});

describe("Streaming stop and rich drafts", () => {
  it("passes can_stop/keep_on_stop to native drafts and handles stopped_message_generation", async () => {
    const draftCalls: Array<{ draftId: number; text: string; opts?: Record<string, unknown> }> = [];
    const richCalls: Array<Record<string, unknown>> = [];
    let stopped = false;
    const service = new TelegramStreamingService({
      native: {
        sendDraft: async (_chatId, draftId, text, _threadId, opts) => {
          draftCalls.push({ draftId, text, ...(opts ? { opts: { ...opts } } : {}) });
        },
        sendRichDraft: async (_chatId, _draftId, rich) => {
          richCalls.push(rich);
        },
      },
      fallback: {
        update: async () => undefined,
        finish: async () => undefined,
      },
      throttleMs: 0,
      onStop: async () => {
        stopped = true;
      },
    });
    await service.update(10, undefined, "частичный", "private");
    assert.equal(draftCalls.length, 1);
    assert.equal(draftCalls[0]?.opts?.canStop, true);
    assert.equal(draftCalls[0]?.opts?.keepOnStop, true);
    const handled = await service.handleStoppedGeneration({
      chatId: 10,
      draftId: draftCalls[0]!.draftId,
    });
    assert.equal(handled, true);
    assert.equal(stopped, true);

    await service.updateRich(
      10,
      undefined,
      { title: "Отчёт", blocks: [{ type: "paragraph", text: "текст" }] },
      "private",
    );
    assert.equal(richCalls.length, 1);
    assert.match(String(richCalls[0]?.html), /Отчёт/);

    await service.update(10, undefined, "групповой", "group");
    assert.equal(draftCalls.length, 1, "group chats must not call native drafts");
  });
});

describe("Controller 10.x update routing", () => {
  it("routes widget_query and stopped_message_generation to handlers", async () => {
    const handlers = new Map<string, (ctx: unknown) => unknown>();
    const middlewares: Array<(ctx: unknown, next?: () => Promise<unknown>) => unknown> = [];
    const bot: TelegramBotLike = {
      on: (filter, handler) => {
        handlers.set(filter, handler as (ctx: unknown) => unknown);
      },
      use: (middleware) => {
        middlewares.push(middleware);
      },
      start: async () => undefined,
      stop: async () => undefined,
      api: {
        sendMessage: async () => ({ message_id: 1 }),
        sendDocument: async () => ({ message_id: 2 }),
        sendChatAction: async () => undefined,
        setMyCommands: async () => undefined,
        setMessageReaction: async () => undefined,
        getChatMember: async () => ({ status: "member" }),
      },
    };
    const widgetEvents: unknown[] = [];
    const stopEvents: unknown[] = [];
    const controller = new TelegramBotController(
      async () => ({ text: "ok" }),
      [42],
      () => bot,
      {
        onWidgetQuery: (event) => {
          widgetEvents.push(event);
        },
        onStoppedGeneration: (event) => {
          stopEvents.push(event);
        },
        getBotSelf: () => ({ id: 1, username: "griha_bot" }),
      },
    );
    controller.start("token");
    for (let i = 0; i < 10; i++) await Promise.resolve();

    assert.equal(handlers.has("widget_query"), false, "unsupported L1 filter must not be registered");
    assert.equal(handlers.has("community_chat_added"), false);
    assert.equal(handlers.has("community_chat_removed"), false);
    assert.ok(handlers.has("message:community_chat_added"));
    assert.ok(handlers.has("message:community_chat_removed"));
    assert.equal(middlewares.length, 1);
    await middlewares[0]!({
      update: {
        widget_query: {
          id: "q1",
          from: { id: 42 },
          chat: { id: 42, type: "private" },
          message_id: 9,
          data: "refresh",
        },
      },
    });
    const stopHandler = handlers.get("stopped_message_generation");
    assert.ok(stopHandler);
    stopHandler!({
      update: {
        stopped_message_generation: {
          chat: { id: 42 },
          draft_id: 123,
        },
      },
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(widgetEvents.length, 1);
    assert.equal(stopEvents.length, 1);
    await controller.stop();
  });
});

describe("Live modes runtime", () => {
  it("BusinessResponder replies within the 24h window and records metadata", async () => {
    const dir = tmpDir();
    const business = new BusinessModeService(path.join(dir, "business.sqlite"));
    business.handleConnection({
      businessConnectionId: "bc1",
      userId: "owner",
      canReply: true,
      canReadMessages: true,
    });
    const sent: string[] = [];
    const responder = new BusinessResponder({
      business,
      runAgent: async () => "Ответ клиенту",
      send: async (_chatId, _connectionId, text) => {
        sent.push(text);
      },
    });
    const result = await responder.handle({
      businessConnectionId: "bc1",
      chatId: "99",
      userId: "customer",
      text: "Вопрос",
    });
    assert.equal(result.replied, true);
    assert.deepEqual(sent, ["Ответ клиенту"]);
    business.close();
  });

  it("GuestResponder answers without persistence and rate-limits", async () => {
    const dir = tmpDir();
    const guest = new GuestModeService(path.join(dir, "guest.sqlite"), () => new Date(), 1);
    const replies: string[] = [];
    const responder = new GuestResponder({
      guest,
      runAgent: async (input) => `Ответ: ${input.text}`,
    });
    const first = await responder.handle({
      userId: "u1",
      chatId: "-1",
      text: "привет",
      reply: async (text) => {
        replies.push(text);
      },
    });
    assert.equal(first.replied, true);
    const second = await responder.handle({
      userId: "u1",
      chatId: "-1",
      text: "ещё",
      reply: async (text) => {
        replies.push(text);
      },
    });
    assert.equal(second.replied, false);
    assert.equal(second.reason, "rate_limited");
    assert.deepEqual(replies, ["Ответ: привет"]);
    guest.close();
  });

  it("builds a community digest from shared memory", () => {
    const dir = tmpDir();
    const communities = new CommunitiesService(path.join(dir, "communities.sqlite"));
    communities.handleChatAdded({ communityId: "c1", chatId: "-1", title: "A" });
    communities.handleChatAdded({ communityId: "c1", chatId: "-2", title: "B" });
    const memory = new GroupMemoryService(path.join(dir, "memory.sqlite"));
    memory.observeMessage({ chatId: "-1", messageId: "1", text: "Решили: запускаем отчёт" });
    const digest = buildCommunityDigest(communities, memory, "-1");
    assert.ok(digest);
    assert.equal(digest.communityId, "c1");
    assert.match(digest.text, /запускаем отчёт/);
    memory.close();
    communities.close();
  });

  it("ManagedBotService encrypts tokens with TokenVault and ManagedBotPool starts/stops tenants", async () => {
    const dir = tmpDir();
    const vault = new TokenVault(randomBytes(32));
    const managed = new ManagedBotService(path.join(dir, "managed.sqlite"), undefined, vault);
    managed.register({ tenantId: "t1", token: "123:secret", displayName: "Tenant 1" });
    assert.equal(managed.getToken("t1"), "123:secret");
    assert.equal(JSON.stringify(managed.list()).includes("secret"), false);

    const started: string[] = [];
    const stopped: string[] = [];
    const pool = new ManagedBotPool({
      managed,
      createController: (tenantId, token) => {
        assert.equal(token, "123:secret");
        return {
          start: async () => {
            started.push(tenantId);
          },
          stop: async () => {
            stopped.push(tenantId);
          },
          isRunning: () => started.includes(tenantId),
        };
      },
    });
    await pool.start();
    assert.deepEqual(pool.runningTenants(), ["t1"]);
    assert.deepEqual(started, ["t1"]);
    managed.disable("t1");
    await pool.reloadTenant("t1");
    assert.deepEqual(pool.runningTenants(), []);
    assert.deepEqual(stopped, ["t1"]);
    managed.close();
  });
});
