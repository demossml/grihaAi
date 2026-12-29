import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { buildDialogueContext } from "./app/turns/context-builder.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";
import type { Conversation, Turn, User } from "@griha/secretary-core";

const OWNER_TG = "777000111";

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

function textFetch(counter: { calls: number }): typeof fetch {
  return async () => {
    counter.calls++;
    return sse([{ choices: [{ delta: { content: "Ок." } }] }, { usage: { prompt_tokens: 30, completion_tokens: 5 } }]);
  };
}

function tempStore(nowFn?: () => Date): { home: string; store: ReturnType<typeof openSecretaryStore>; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-budgets-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"), nowFn);
  return {
    home,
    store,
    cleanup: () => {
      delete process.env.GRIHA_DEFAULT_EMPLOYEE_DAILY_TOKENS;
      delete process.env.GRIHA_GROUP_BILLING;
      delete process.env.DEEPSEEK_API_KEY;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("employee and chat budgets (R-09)", () => {
  it("rolls the budget day over at local midnight (Europe/Moscow), not UTC", () => {
    let current = new Date("2026-12-19T20:50:00.000Z"); // 23:50 MSK, 19 Dec
    const ctx = tempStore(() => current);
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      ctx.store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, inputTokens: 100, outputTokens: 0 });
      assert.equal(ctx.store.getUsageSummary(owner.tenantId, owner.id).today.totalTokens, 100);

      // 00:10 MSK on 20 Dec — still 19 Dec in UTC, but a new local day.
      current = new Date("2026-12-19T21:10:00.000Z");
      const afterMidnight = ctx.store.getUsageSummary(owner.tenantId, owner.id);
      assert.equal(afterMidnight.today.totalTokens, 0, "previous local day must not count as today");
      assert.equal(afterMidnight.month.totalTokens, 100, "same month still includes it");

      ctx.store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, inputTokens: 50, outputTokens: 0 });
      assert.equal(ctx.store.getUsageSummary(owner.tenantId, owner.id).today.totalTokens, 50);
    } finally {
      ctx.cleanup();
    }
  });

  it("gives employees a bounded default daily budget; owner stays unlimited", () => {
    const ctx = tempStore();
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      const employee = ctx.store.createUser({ tenantId: owner.tenantId, displayName: "Emp", role: "employee" });
      assert.equal(ctx.store.getDailyTokenBudget(owner.id), 0);
      assert.equal(ctx.store.getDailyTokenBudget(employee.id), 20_000);

      process.env.GRIHA_DEFAULT_EMPLOYEE_DAILY_TOKENS = "5000";
      const employee2 = ctx.store.createUser({ tenantId: owner.tenantId, displayName: "Emp2", role: "employee" });
      assert.equal(ctx.store.getDailyTokenBudget(employee2.id), 5000);
      const viewer = ctx.store.createUser({ tenantId: owner.tenantId, displayName: "Viewer", role: "viewer" });
      assert.equal(ctx.store.getDailyTokenBudget(viewer.id), 0);

      // invite-based onboarding uses the same default
      const invite = ctx.store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "employee" });
      const joined = ctx.store.redeemInvite(invite.code, "777000555", "Joined");
      assert.ok(joined);
      assert.equal(joined.role, "employee");
      assert.equal(ctx.store.getDailyTokenBudget(joined.id), 5000);
    } finally {
      ctx.cleanup();
    }
  });

  it("counts subagent usage against the chat budget when the job carries conversationId", async () => {
    const ctx = tempStore();
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 6), voiceDir: path.join(ctx.home, "voice") });
      const counter = { calls: 0 };
      const providers = new ProviderService(ctx.store, config, textFetch(counter));
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Team", tokenBudgetDaily: 100_000 });
      const job = ctx.store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "subagent", input: { prompt: "Кратко", conversationId: conv.id } });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getJob(job.id)?.status, "completed");
      assert.equal(counter.calls, 1);
      const chatUsage = ctx.store.getConversationUsageToday(owner.tenantId, conv.id);
      assert.equal(chatUsage, 35, "subagent usage must be visible to the chat budget");

      ctx.store.updateConversationSettings(conv.id, owner.tenantId, { tokenBudgetDaily: 1 });
      const blocked = ctx.store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "subagent", input: { prompt: "Ещё раз", conversationId: conv.id } });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getJob(blocked.id)?.status, "failed");
      assert.equal(ctx.store.getJob(blocked.id)?.error, "conversation_budget_exceeded");
      assert.equal(counter.calls, 1, "chat budget blocks the subagent before the provider call");
    } finally {
      ctx.cleanup();
    }
  });

  it("keeps the group dialogue context bounded like a personal chat", () => {
    const ctx = tempStore();
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Big group" });
      for (let i = 0; i < 40; i++) {
        ctx.store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `Сообщение ${i}: ${"длинный текст обсуждения ".repeat(30)}` });
      }
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "ctx-group" }).turn;
      const group = buildDialogueContext({ store: ctx.store, turn, user: owner, userMessage: "Как дела?" });
      const personalConv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Personal" });
      for (let i = 0; i < 40; i++) {
        ctx.store.appendMessage({ conversationId: personalConv.id, role: i % 2 === 0 ? "user" : "assistant", content: `Сообщение ${i}: ${"длинный текст обсуждения ".repeat(30)}` });
      }
      const personalTurn = ctx.store.createTurn({ conversationId: personalConv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "ctx-personal" }).turn;
      const personal = buildDialogueContext({ store: ctx.store, turn: personalTurn, user: owner, userMessage: "Как дела?" });
      const groupHistory = group.messages.filter((m) => m.role === "user" || m.role === "assistant").length;
      const personalHistory = personal.messages.filter((m) => m.role === "user" || m.role === "assistant").length;
      assert.ok(groupHistory <= 9, `group history must stay bounded, got ${groupHistory}`);
      assert.equal(groupHistory, personalHistory, "group uses the same history budget as personal");
      assert.ok(group.breakdown.recentMessagesTokens <= 900, `group recent tokens must stay within the 600 budget, got ${group.breakdown.recentMessagesTokens}`);
    } finally {
      ctx.cleanup();
    }
  });
});

describe("group chat billing owner (R-18)", () => {
  function prodSetup(): { ctx: ReturnType<typeof tempStore>; owner: User; employee: User; counter: { calls: number } } {
    const ctx = tempStore();
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.GRIHA_SHARED_PROVIDER;
    const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
    const employee = ctx.store.createUser({ tenantId: owner.tenantId, displayName: "Employee", role: "employee" });
    return { ctx, owner, employee, counter: { calls: 0 } };
  }

  it("answers in a group chat on the owner's provider even when the author has no provider (prod mode)", async () => {
    const { ctx, owner, employee, counter } = prodSetup();
    try {
      const config = resolveSecretaryConfig({ enabled: true, devMode: false, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 6), voiceDir: path.join(ctx.home, "voice") });
      const providers = new ProviderService(ctx.store, config, textFetch(counter));
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      assert.equal(providers.getRuntime(employee), null, "employee has no personal provider in prod");
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", aiMode: "mention_only", title: "Company", createdBy: owner.id });
      ctx.store.addConversationMember({ conversationId: conv.id, tenantId: owner.tenantId, userId: employee.id, role: "editor" });
      // personal budget is tiny: it must not block the group chat
      ctx.store.setDailyTokenBudget(employee.id, 1);
      ctx.store.recordUsage({ tenantId: owner.tenantId, userId: employee.id, conversationId: conv.id, billingUserId: owner.id, inputTokens: 10, outputTokens: 5 });

      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: employee.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "group-billing-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", authorId: employee.id, content: "Гриша, привет" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");
      assert.equal(counter.calls, 1, "group turn must reach the provider");
      const reply = ctx.store.listMessages(conv.id, { limit: 10 }).find((m) => m.role === "assistant");
      assert.equal(reply?.content, "Ок.");

      const db = (ctx.store as unknown as { db: { prepare: (sql: string) => { get: (...args: unknown[]) => Record<string, unknown> | undefined } } }).db;
      const row = db.prepare("SELECT * FROM provider_usage WHERE turn_id = ?").get(turn.id);
      assert.ok(row);
      assert.equal(row.user_id, employee.id, "usage keeps the author for traceability");
      assert.equal(row.billing_user_id, owner.id, "the chat owner pays");
      assert.equal(row.conversation_id, conv.id);

      // Personal chat is still limited by the employee's own budget.
      const personal = ctx.store.createConversation({ tenantId: owner.tenantId, userId: employee.id, channel: "pwa", title: "Personal" });
      const personalTurn = ctx.store.createTurn({ conversationId: personal.id, userId: employee.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "personal-budget-1" }).turn;
      ctx.store.appendMessage({ conversationId: personal.id, turnId: personalTurn.id, role: "user", authorId: employee.id, content: "Гриша, привет" });
      const callsBefore = counter.calls;
      assert.equal(await worker.tick(), true);
      assert.equal(counter.calls, callsBefore, "personal budget must block the personal chat before the provider");
      const blockedMsg = ctx.store.listMessages(personal.id, { limit: 10 }).find((m) => m.role === "assistant");
      assert.ok(blockedMsg?.content.includes("Дневной лимит токенов"));
    } finally {
      ctx.cleanup();
    }
  });

  it("personal daily budget ignores group spend billed to the owner", async () => {
    const { ctx, owner, employee, counter } = prodSetup();
    try {
      const config = resolveSecretaryConfig({ enabled: true, devMode: false, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 6), voiceDir: path.join(ctx.home, "voice") });
      const providers = new ProviderService(ctx.store, config, textFetch(counter));
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const group = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Group spend", createdBy: owner.id });
      ctx.store.recordUsage({
        tenantId: owner.tenantId,
        userId: employee.id,
        conversationId: group.id,
        billingUserId: owner.id,
        inputTokens: 10,
        outputTokens: 5,
      });
      assert.equal(ctx.store.getUsageSummary(owner.tenantId, owner.id, { personalOnly: true }).today.totalTokens, 0);
      assert.ok(ctx.store.getUsageSummary(owner.tenantId, owner.id).today.totalTokens > 0, "reports still include group spend billed to the owner");

      ctx.store.setDailyTokenBudget(owner.id, 1);
      const personal = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Owner personal" });
      const personalTurn: Turn = ctx.store.createTurn({ conversationId: personal.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "owner-personal-1" }).turn;
      const budgetBlocked = (worker as unknown as { budgetBlocked: (t: Turn, u: User, c: Conversation | null) => boolean }).budgetBlocked(personalTurn, owner, personal);
      assert.equal(budgetBlocked, false, "group spend billed to the owner must not block the personal chat");
    } finally {
      ctx.cleanup();
    }
  });

  it("enforces the group chat tokenBudgetDaily for every author", async () => {
    const { ctx, owner, employee, counter } = prodSetup();
    try {
      const config = resolveSecretaryConfig({ enabled: true, devMode: false, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 6), voiceDir: path.join(ctx.home, "voice") });
      const providers = new ProviderService(ctx.store, config, textFetch(counter));
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", aiMode: "mention_only", title: "Budgeted", tokenBudgetDaily: 5, createdBy: owner.id });
      ctx.store.addConversationMember({ conversationId: conv.id, tenantId: owner.tenantId, userId: employee.id, role: "editor" });
      ctx.store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id, inputTokens: 10, outputTokens: 0 });

      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: employee.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "group-budget-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", authorId: employee.id, content: "Гриша, привет" });
      assert.equal(await worker.tick(), true);
      assert.equal(counter.calls, 0);
      const done = ctx.store.listEvents(turn.id, 0).find((event) => event.type === "done");
      assert.equal(done?.payload.budgetExceeded, true);
      const reply = ctx.store.listMessages(conv.id, { limit: 10 }).find((m) => m.role === "assistant");
      assert.ok(reply?.content.includes("лимит токенов общего чата"));
    } finally {
      ctx.cleanup();
    }
  });
});
