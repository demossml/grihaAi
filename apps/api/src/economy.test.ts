import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { createSecretaryRuntime } from "./app/index.js";
import { openSecretaryStore } from "@griha/secretary-data";
import { buildDialogueContext, estimateTokens, selectToolNames } from "./app/turns/context-builder.js";
import { compactConversation } from "./app/turns/compaction.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 9);
let home = "";
let runtime: ReturnType<typeof createSecretaryRuntime>;
let app: Hono;
let cookie = "";

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      Cookie: cookie,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-economy-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
  });
  const owner = store.ensureOwner(OWNER, "Owner");
  runtime.providers.create(owner, { kind: "mock", label: "Mock", models: { main: "mock" } });
  app = new Hono().route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

after(() => {
  runtime.store.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("economy dialogue mode", () => {
  it("builds bounded context: chat has no tools, auto switches to agent on actions", async () => {
    const owner = runtime.store.ensureOwner(OWNER, "Owner");
    const conv = runtime.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Economy" });
    process.env.GRIHA_CONTEXT_COMPACT_AFTER_MESSAGES = "8";
    for (let i = 0; i < 16; i++) {
      runtime.store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `Сообщение истории номер ${i}: ${"длинный текст ".repeat(20)}` });
    }
    runtime.store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "preference", text: "Пользователь любит краткие ответы про кофе", sourceChannel: "pwa" });
    const summarized = await compactConversation({ store: runtime.store, tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id });
    assert.equal(summarized.compacted, true);
    const state = runtime.store.getDialogueState(conv.id);
    assert.ok(state?.summary && state.summaryTokens > 0);
    const again = await compactConversation({ store: runtime.store, tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id });
    assert.equal(again.compacted, false);

    for (let i = 0; i < 9; i++) {
      runtime.store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: i === 0 ? "Новое сообщение после сводки" : `Дополнительное сообщение ${i}` });
    }
    const incremental = await compactConversation({ store: runtime.store, tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id });
    assert.equal(incremental.compacted, true);
    const incrementalState = runtime.store.getDialogueState(conv.id);
    assert.ok(incrementalState?.summary.includes("Новое сообщение после сводки"));
    assert.ok((incrementalState?.summary.length ?? 0) <= 4000);

    const turn = { id: "t_test", conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa" as const, status: "running" as const, idempotencyKey: "k", attempts: 1, createdAt: new Date().toISOString(), mode: "chat" as const };
    const chat = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Расскажи про кофе", requestedMode: "chat" });
    assert.equal(chat.mode, "chat");
    assert.deepEqual(chat.selectedToolNames, []);
    assert.ok(chat.messages.some((m) => m.content.includes("Пользователь любит краткие ответы")));
    assert.ok(chat.breakdown.totalEstimatedTokens <= 2500);
    assert.ok(chat.messages.length <= 12);
    assert.ok(chat.maxOutputTokens <= 300);

    const autoAgent = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Напомни завтра в 10 позвонить Ивану", requestedMode: "auto" });
    assert.equal(autoAgent.mode, "agent");
    assert.ok(autoAgent.selectedToolNames.includes("reminder_create"));
    assert.ok(autoAgent.selectedToolNames.length <= 14);
    assert.ok(autoAgent.maxOutputTokens <= 600);

    const autoChat = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Как дела?", requestedMode: "auto" });
    assert.equal(autoChat.mode, "chat");
    assert.deepEqual(autoChat.selectedToolNames, []);
    assert.equal(estimateTokens("abcd"), 1);
    const longChat = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "x".repeat(3000), requestedMode: "chat" });
    assert.ok(longChat.messages.some((m) => m.role === "user" && m.content.length <= 1001));
    assert.equal(longChat.maxOutputTokens, 300);
    const agentToolCount = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Создай задачу и напомни завтра", requestedMode: "agent" });
    assert.ok(agentToolCount.selectedToolNames.length <= 14);
    const agentChat = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Что у меня в списке задач?", requestedMode: "agent" });
    assert.ok(agentChat.selectedToolNames.includes("task_list"));
    assert.equal(agentChat.maxOutputTokens, 600);
    const httpChat = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Сделай HTTP запрос к https://app.67coffee.ru/api/health", requestedMode: "agent" });
    assert.ok(httpChat.selectedToolNames.includes("http_request"));
     const coffeeDigest = buildDialogueContext({ store: runtime.store, turn, user: owner, userMessage: "Собери сводку по кофейне", requestedMode: "auto" });
     assert.equal(coffeeDigest.mode, "agent");
     assert.ok(coffeeDigest.selectedToolNames.includes("http_request"));
     assert.ok(coffeeDigest.messages.some((message) => message.content.includes("https://app.67coffee.ru/health")));
     assert.ok(coffeeDigest.messages.some((message) => message.content.includes("/api/agent/v1")));
    const prioritized = selectToolNames("agent", "Создай задачу и сделай HTTP запрос к https://app.67coffee.ru/api/health", 2);
    assert.ok(prioritized.includes("http_request"));
    delete process.env.GRIHA_CONTEXT_COMPACT_AFTER_MESSAGES;
  });

  it("stores turn mode, records usage breakdown and enforces daily budget", async () => {
    const created = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Economy API" }) });
    const conv = ((await created.json()) as { conversation: { id: string } }).conversation;
    const sent = await authed(`/api/app/chat/${conv.id}/messages`, {
      method: "POST",
      headers: { "Idempotency-Key": "economy-chat-1" },
      body: JSON.stringify({ text: "Привет, Гриша", dialogueMode: "chat" }),
    });
    assert.equal(sent.status, 202);
    const { turnId } = (await sent.json()) as { turnId: string };
    assert.equal((await authed("/api/app/dev/tick", { method: "POST" })).status, 200);
    const turn = runtime.store.getTurn(turnId);
    assert.equal(turn?.status, "completed");
    assert.equal(turn?.mode, "chat");
    const events = runtime.store.listEvents(turnId, 0);
    const started = events.find((e) => e.type === "turn.started");
    assert.equal(started?.payload.mode, "chat");
    assert.equal(started?.payload.requestedMode, "chat");
    assert.deepEqual(started?.payload.selectedTools, []);
    const usage = await authed("/api/app/usage");
    assert.equal(usage.status, 200);
    const usageBody = (await usage.json()) as { usage: { today: { totalTokens: number; calls: number }; breakdown: { toolSchemaTokens: number } }; dailyTokenBudget: number };
    assert.ok(usageBody.usage.today.totalTokens > 0);
    assert.ok(usageBody.usage.today.calls >= 1);
    assert.equal(usageBody.usage.breakdown.toolSchemaTokens, 0);

    const budget = await authed("/api/app/me", { method: "PATCH", body: JSON.stringify({ dailyTokenBudget: 1 }) });
    assert.equal(budget.status, 200);
    const over = await authed(`/api/app/chat/${conv.id}/messages`, {
      method: "POST",
      headers: { "Idempotency-Key": "economy-chat-2" },
      body: JSON.stringify({ text: "Ещё вопрос", dialogueMode: "chat" }),
    });
    const overTurn = ((await over.json()) as { turnId: string }).turnId;
    assert.equal((await authed("/api/app/dev/tick", { method: "POST" })).status, 200);
    const msgs = runtime.store.listMessages(conv.id, { limit: 20 });
    assert.ok(msgs.some((m) => m.content.includes("Дневной лимит токенов")));
    const done = runtime.store.listEvents(overTurn, 0).find((e) => e.type === "done");
    assert.equal(done?.payload.budgetExceeded, true);
  });
});
