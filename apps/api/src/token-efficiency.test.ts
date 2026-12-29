import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { computePromptMetrics, resolveProviderRoleForTurn, tokenEfficiencyFlag, TOKEN_EFFICIENCY_FLAGS, stableHash } from "./app/turns/token-efficiency.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";
import { compactConversation } from "./app/turns/compaction.js";

describe("token efficiency metrics (stage 0)", () => {
  it("hashes stable system/tools separately from volatile context and history", () => {
    const tools = [{ name: "task_list" }];
    const base = computePromptMetrics(
      [
        { role: "system", content: "stable system" },
        { role: "system", content: "volatile: memory A" },
        { role: "user", content: "hello" },
      ],
      tools,
    );
    const otherVolatile = computePromptMetrics(
      [
        { role: "system", content: "stable system" },
        { role: "system", content: "volatile: memory B" },
        { role: "user", content: "hello" },
      ],
      tools,
    );
    const otherTools = computePromptMetrics(
      [
        { role: "system", content: "stable system" },
        { role: "system", content: "volatile: memory A" },
        { role: "user", content: "hello" },
      ],
      [{ name: "task_create" }],
    );
    assert.equal(base.systemHash, otherVolatile.systemHash);
    assert.equal(base.systemHash, otherTools.systemHash);
    assert.notEqual(base.volatileHash, otherVolatile.volatileHash);
    assert.notEqual(base.toolsHash, otherTools.toolsHash);
    assert.equal(base.historyHash, otherVolatile.historyHash);
    assert.equal(base.systemHash, stableHash("stable system"));
  });

  it("routes chat/vision/agent to the cheapest applicable model role", () => {
    assert.equal(resolveProviderRoleForTurn({ mode: "chat", hasImages: false }), "fast");
    assert.equal(resolveProviderRoleForTurn({ mode: "agent", hasImages: false }), "main");
    assert.equal(resolveProviderRoleForTurn({ mode: "chat", hasImages: true, visionModel: "vision-model" }), "vision");
    assert.equal(resolveProviderRoleForTurn({ mode: "agent", hasImages: true, kind: "deepseek" }), "vision");
  });

  it("supports rollback flags via env", () => {
    const previous = process.env[TOKEN_EFFICIENCY_FLAGS.promptCacheLayout];
    try {
      delete process.env[TOKEN_EFFICIENCY_FLAGS.promptCacheLayout];
      assert.equal(tokenEfficiencyFlag(TOKEN_EFFICIENCY_FLAGS.promptCacheLayout), true);
      process.env[TOKEN_EFFICIENCY_FLAGS.promptCacheLayout] = "0";
      assert.equal(tokenEfficiencyFlag(TOKEN_EFFICIENCY_FLAGS.promptCacheLayout), false);
      process.env[TOKEN_EFFICIENCY_FLAGS.promptCacheLayout] = "1";
      assert.equal(tokenEfficiencyFlag(TOKEN_EFFICIENCY_FLAGS.promptCacheLayout), true);
    } finally {
      if (previous === undefined) delete process.env[TOKEN_EFFICIENCY_FLAGS.promptCacheLayout];
      else process.env[TOKEN_EFFICIENCY_FLAGS.promptCacheLayout] = previous;
    }
  });

  it("moves volatile context to the tail and preserves previous turn context bytes", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900002", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Cache" });
      const turn1 = store.createTurn({
        conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "cache-1",
      }).turn;
      const ctx1 = buildDialogueContext({ store, turn: turn1, user: owner, userMessage: "Первый вопрос" });
      assert.equal(ctx1.messages[0]?.role, "system");
      const dynamic1 = ctx1.messages.find((m, i) => i > 0 && m.role === "system");
      assert.ok(dynamic1, "first turn must carry volatile context");
      assert.equal(ctx1.messages[1]?.role, "system");
      assert.equal(ctx1.messages.at(-1)?.role, "user");
      const firstPrefix = ctx1.messages.slice(0, 3);
      store.appendMessage({ conversationId: conv.id, turnId: turn1.id, role: "user", authorId: owner.id, content: "Первый вопрос" });
      store.appendMessage({ conversationId: conv.id, turnId: turn1.id, role: "assistant", content: "Первый ответ" });
      store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Новая память для второго turn" });

      const turn2 = store.createTurn({
        conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "cache-2",
      }).turn;
      const ctx2 = buildDialogueContext({ store, turn: turn2, user: owner, userMessage: "Второй вопрос" });
      assert.deepEqual(ctx2.messages[0], ctx1.messages[0], "stable system must be byte-identical");
      assert.deepEqual(
        ctx2.messages.slice(0, 3).map((m) => `${m.role}:${m.content}`),
        firstPrefix.map((m) => `${m.role}:${m.content}`),
        "previous dynamic + user must replay byte-identically as cached prefix",
      );
      assert.equal(ctx2.messages[1]?.role, "system", "stored volatile context precedes previous user message");
      assert.equal(ctx2.messages[2]?.role, "user");
      assert.equal(ctx2.messages[3]?.role, "assistant");
      const tailDynamic = ctx2.messages.at(-2);
      assert.equal(tailDynamic?.role, "system");
      assert.match(tailDynamic?.content ?? "", /Новая память для второго turn/);
      const hash1 = computePromptMetrics(ctx1.messages);
      const hash2 = computePromptMetrics(ctx2.messages.slice(0, 3));
      assert.equal(hash1.systemHash, hash2.systemHash);
      assert.equal(hash1.volatileHash, hash2.volatileHash);
    } finally {
      store.close();
    }
  });

  it("uses the compaction boundary in history and drops pre-summary messages", async () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900004", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Boundary" });
      for (let i = 0; i < 20; i++) {
        store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `Сообщение ${i}` });
      }
      assert.equal((await compactConversation({ store, tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id })).compacted, true);
      const state = store.getDialogueState(conv.id)!;
      assert.ok(state.lastSummarizedMessageId);
      const turn = store.createTurn({
        conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "boundary-1",
      }).turn;
      const ctx = buildDialogueContext({ store, turn, user: owner, userMessage: "Что дальше?" });
      const history = ctx.messages.filter((m) => m.role === "user" || m.role === "assistant");
      assert.ok(history.length <= 9, "history after summary must stay bounded (8 recent + current user)");
      assert.equal(history.some((m) => m.content === "Сообщение 0"), false, "pre-summary messages must not be replayed");
      assert.match(ctx.messages[0]?.content ?? "", /./);
      assert.ok(ctx.messages.some((m) => m.role === "system" && m.content.includes("Краткая сводка предыдущего диалога")));
    } finally {
      store.close();
    }
  });


  it("keeps history prefix stable when more turns arrive within the cache budget", async () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900006", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "StableHistory" });
      for (let i = 0; i < 16; i++) {
        store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `История ${i}` });
      }
      assert.equal((await compactConversation({ store, tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id })).compacted, true);
      const turn1 = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "stable-history-1" }).turn;
      const ctx1 = buildDialogueContext({ store, turn: turn1, user: owner, userMessage: "Вопрос 1" });
      store.appendMessage({ conversationId: conv.id, turnId: turn1.id, role: "user", authorId: owner.id, content: "Вопрос 1" });
      store.appendMessage({ conversationId: conv.id, turnId: turn1.id, role: "assistant", content: "Ответ 1" });
      const turn2 = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "stable-history-2" }).turn;
      const ctx2 = buildDialogueContext({ store, turn: turn2, user: owner, userMessage: "Вопрос 2" });
      const stablePrefix = ctx1.messages;
      const ctx2Text = ctx2.messages.map((m) => `${m.role}:${m.content}`);
      for (const message of stablePrefix) {
        assert.ok(ctx2Text.includes(`${message.role}:${message.content}`), `history prefix must remain: ${message.content.slice(0, 40)}`);
      }
    } finally {
      store.close();
    }
  });


  it("freezes the system head per conversation and appends instruction changes as tail deltas", async () => {
    const store = openSecretaryStore(":memory:");
    const prevLayout = process.env.GRIHA_PROMPT_CACHE_LAYOUT;
    try {
      delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      const owner = store.ensureOwner("777900008", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "FrozenHead" });
      // Initial turn is in PLAN mode, so the frozen head contains the plan rule.
      const planTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "head-plan", operationMode: "plan" }).turn;
      const ctxPlan = buildDialogueContext({ store, turn: planTurn, user: owner, userMessage: "Составь план", requestedMode: "agent" });
      assert.match(ctxPlan.messages[0]?.content ?? "", /Режим ПЛАНИРОВАНИЯ/);
      store.appendMessage({ conversationId: conv.id, turnId: planTurn.id, role: "user", authorId: owner.id, content: "Составь план" });
      store.appendMessage({ conversationId: conv.id, turnId: planTurn.id, role: "assistant", content: "План готов" });

      const actTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "head-act", operationMode: "act" }).turn;
      const ctxAct = buildDialogueContext({ store, turn: actTurn, user: owner, userMessage: "Выполняй", requestedMode: "agent" });
      assert.deepEqual(ctxAct.messages[0], ctxPlan.messages[0], "system head must stay byte-identical even after leaving plan mode");
      const delta = ctxAct.messages.find((m) => m.role === "system" && m.content.includes("Обновление системных инструкций"));
      assert.ok(delta, "changed instructions must be appended as a tail delta");
      assert.match(delta!.content, /режим планирования.*больше не применяются/i);
      // Delta is persisted with this turn's volatile context and replays as part of the prefix.
      store.appendMessage({ conversationId: conv.id, turnId: actTurn.id, role: "user", authorId: owner.id, content: "Выполняй" });
      store.appendMessage({ conversationId: conv.id, turnId: actTurn.id, role: "assistant", content: "Готово" });
      const nextTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "head-next", operationMode: "act" }).turn;
      const ctxNext = buildDialogueContext({ store, turn: nextTurn, user: owner, userMessage: "Что ещё?", requestedMode: "agent" });
      assert.deepEqual(ctxNext.messages.slice(0, ctxAct.messages.length), ctxAct.messages, "previous turn (including system delta) must replay byte-identically");

      // Compaction moves the boundary: the next attempt rebuilds the head from current instructions.
      const outcome = await compactConversation({ store, tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id, force: true });
      assert.equal(outcome.compacted, true);
      const afterCompact = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "head-after-compact", operationMode: "act" }).turn;
      const ctxAfter = buildDialogueContext({ store, turn: afterCompact, user: owner, userMessage: "Продолжаем", requestedMode: "agent" });
      assert.doesNotMatch(ctxAfter.messages[0]?.content ?? "", /Режим ПЛАНИРОВАНИЯ/, "head is rebuilt from current instructions after compaction");
      assert.equal(ctxAfter.messages.some((m) => m.content.includes("больше не применяются")), false, "old delta is gone after compaction reset");
    } finally {
      if (prevLayout === undefined) delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      else process.env.GRIHA_PROMPT_CACHE_LAYOUT = prevLayout;
      store.close();
    }
  });

  it("keeps post-compaction history strictly append-only when cache layout is enabled", async () => {
    const store = openSecretaryStore(":memory:");
    const prevLayout = process.env.GRIHA_PROMPT_CACHE_LAYOUT;
    const prevTokens = process.env.GRIHA_CONTEXT_HISTORY_MAX_TOKENS;
    const prevMessages = process.env.GRIHA_CONTEXT_MAX_HISTORY_MESSAGES;
    try {
      delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      process.env.GRIHA_CONTEXT_HISTORY_MAX_TOKENS = "10";
      process.env.GRIHA_CONTEXT_MAX_HISTORY_MESSAGES = "2";
      const owner = store.ensureOwner("777900009", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "AppendOnly" });
      for (let i = 0; i < 20; i++) {
        store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", content: `Сообщение ${i}` });
      }
      assert.equal((await compactConversation({ store, tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id })).compacted, true);
      const turn1 = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "append-1" }).turn;
      const ctx1 = buildDialogueContext({ store, turn: turn1, user: owner, userMessage: "Вопрос 1" });
      const history1 = ctx1.messages.filter((m) => m.role === "user" || m.role === "assistant");
      assert.equal(history1.length, 9, "all 8 post-boundary messages stay despite tiny token/message limits");
      store.appendMessage({ conversationId: conv.id, turnId: turn1.id, role: "user", authorId: owner.id, content: "Вопрос 1" });
      store.appendMessage({ conversationId: conv.id, turnId: turn1.id, role: "assistant", content: "Ответ 1" });
      const turn2 = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "append-2" }).turn;
      const ctx2 = buildDialogueContext({ store, turn: turn2, user: owner, userMessage: "Вопрос 2" });
      assert.deepEqual(ctx2.messages.slice(0, ctx1.messages.length), ctx1.messages, "append-only history keeps the whole previous prompt as prefix");

      // Rollback flag restores legacy bounded history.
      process.env.GRIHA_PROMPT_CACHE_LAYOUT = "0";
      const turn3 = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "append-3" }).turn;
      const ctx3 = buildDialogueContext({ store, turn: turn3, user: owner, userMessage: "Вопрос 3" });
      const history3 = ctx3.messages.filter((m) => m.role === "user" || m.role === "assistant");
      assert.ok(history3.length < history1.length + 2, "legacy mode still applies the bounded history window");
    } finally {
      if (prevLayout === undefined) delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      else process.env.GRIHA_PROMPT_CACHE_LAYOUT = prevLayout;
      if (prevTokens === undefined) delete process.env.GRIHA_CONTEXT_HISTORY_MAX_TOKENS;
      else process.env.GRIHA_CONTEXT_HISTORY_MAX_TOKENS = prevTokens;
      if (prevMessages === undefined) delete process.env.GRIHA_CONTEXT_MAX_HISTORY_MESSAGES;
      else process.env.GRIHA_CONTEXT_MAX_HISTORY_MESSAGES = prevMessages;
      store.close();
    }
  });

  it("carries a system delta forward when the turn with the change was never committed to history", () => {
    const store = openSecretaryStore(":memory:");
    const prevLayout = process.env.GRIHA_PROMPT_CACHE_LAYOUT;
    try {
      delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      const owner = store.ensureOwner("777900011", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "DeltaCarry" });
      const planTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "dc-plan", operationMode: "plan" }).turn;
      buildDialogueContext({ store, turn: planTurn, user: owner, userMessage: "План", requestedMode: "agent" });
      store.appendMessage({ conversationId: conv.id, turnId: planTurn.id, role: "user", authorId: owner.id, content: "План" });
      store.appendMessage({ conversationId: conv.id, turnId: planTurn.id, role: "assistant", content: "Ок" });
      // Act turn computes the delta but is cancelled/rejected: no user message is appended.
      const actTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "dc-act", operationMode: "act" }).turn;
      buildDialogueContext({ store, turn: actTurn, user: owner, userMessage: "Делай", requestedMode: "agent" });
      assert.match(store.getTurnPromptSystemDelta(actTurn.id, owner.tenantId) ?? "", /больше не применяются/);
      // Next turn must still receive the pending delta even though actTurn is absent from history.
      const nextTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "dc-next", operationMode: "act" }).turn;
      const ctx = buildDialogueContext({ store, turn: nextTurn, user: owner, userMessage: "Продолжим", requestedMode: "agent" });
      assert.ok(ctx.messages.some((m) => m.role === "system" && m.content.includes("Обновление системных инструкций") && m.content.includes("больше не применяются")));
    } finally {
      if (prevLayout === undefined) delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      else process.env.GRIHA_PROMPT_CACHE_LAYOUT = prevLayout;
      store.close();
    }
  });

  it("keeps system-instruction deltas when volatile prompt contexts are invalidated", () => {
    const store = openSecretaryStore(":memory:");
    const prevLayout = process.env.GRIHA_PROMPT_CACHE_LAYOUT;
    try {
      delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      const owner = store.ensureOwner("777900010", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "DeltaKeep" });
      const planTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "dk-plan", operationMode: "plan" }).turn;
      buildDialogueContext({ store, turn: planTurn, user: owner, userMessage: "План", requestedMode: "agent" });
      store.appendMessage({ conversationId: conv.id, turnId: planTurn.id, role: "user", authorId: owner.id, content: "План" });
      store.appendMessage({ conversationId: conv.id, turnId: planTurn.id, role: "assistant", content: "Ок" });
      const actTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "dk-act", operationMode: "act" }).turn;
      buildDialogueContext({ store, turn: actTurn, user: owner, userMessage: "Делай", requestedMode: "agent" });
      assert.match(store.getTurnPromptSystemDelta(actTurn.id, owner.tenantId) ?? "", /больше не применяются/);
      store.appendMessage({ conversationId: conv.id, turnId: actTurn.id, role: "user", authorId: owner.id, content: "Делай" });
      store.appendMessage({ conversationId: conv.id, turnId: actTurn.id, role: "assistant", content: "Сделано" });

      // Memory/secret change removes volatile replay contexts, but operational deltas survive.
      store.invalidatePromptContextsForUser(owner.id, owner.tenantId);
      assert.equal(store.getTurnPromptContext(actTurn.id, owner.tenantId), null);
      assert.match(store.getTurnPromptSystemDelta(actTurn.id, owner.tenantId) ?? "", /больше не применяются/);
      const nextTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "dk-next", operationMode: "act" }).turn;
      const ctx = buildDialogueContext({ store, turn: nextTurn, user: owner, userMessage: "Дальше", requestedMode: "agent" });
      assert.ok(ctx.messages.some((m) => m.role === "system" && m.content.includes("Обновление системных инструкций") && m.content.includes("больше не применяются")));
    } finally {
      if (prevLayout === undefined) delete process.env.GRIHA_PROMPT_CACHE_LAYOUT;
      else process.env.GRIHA_PROMPT_CACHE_LAYOUT = prevLayout;
      store.close();
    }
  });

  it("invalidates replayable prompt contexts when memory or secrets change", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900007", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Invalidate" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "invalidate-1" }).turn;
      store.setTurnPromptContext({ turnId: turn.id, tenantId: owner.tenantId, conversationId: conv.id, content: "old memory" });
      const memory = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Пользователь любит кофе" });
      assert.equal(store.getTurnPromptContext(turn.id, owner.tenantId), "old memory");
      store.deleteMemory(memory.id, owner.tenantId, owner.id);
      assert.equal(store.getTurnPromptContext(turn.id, owner.tenantId), null, "deleting memory must drop cached volatile prompt contexts");
    } finally {
      store.close();
    }
  });

  it("token efficiency report honours since and billing owner", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900010", "Owner");
      const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "777900011", displayName: "Emp", role: "employee" });
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, model: "old", inputTokens: 100, outputTokens: 10 });
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, model: "late", inputTokens: 200, outputTokens: 20 });
      store.recordUsage({ tenantId: owner.tenantId, userId: employee.id, billingUserId: owner.id, model: "group", inputTokens: 300, outputTokens: 30 });
      store.db.prepare(`UPDATE provider_usage SET created_at = '2020-01-01T00:00:00.000Z' WHERE model = 'old'`).run();
      store.db.prepare(`UPDATE provider_usage SET created_at = '2026-12-29T10:00:00.000Z' WHERE model IN ('late','group')`).run();
      const all = store.getTokenEfficiencyReport({ tenantId: owner.tenantId, userId: owner.id });
      assert.equal(all.calls, 3);
      assert.equal(all.inputTokens, 600);
      const since = store.getTokenEfficiencyReport({ tenantId: owner.tenantId, userId: owner.id, since: "2026-01-01T00:00:00.000Z" });
      assert.equal(since.calls, 2, "since keeps only late calls, including group spend billed to the owner");
      assert.equal(since.inputTokens, 500);
    } finally {
      store.close();
    }
  });

  it("persists cache hits/misses and reports cache efficiency", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900001", "Owner");
      store.recordUsage({
        tenantId: owner.tenantId,
        userId: owner.id,
        model: "deepseek-v4-pro",
        inputTokens: 100_000,
        cacheHitTokens: 80_000,
        cacheMissTokens: 20_000,
        outputTokens: 1_000,
        costUsd: 0.03,
        mode: "agent",
        systemHash: "sys1",
        toolsHash: "tools1",
        historyHash: "hist1",
        volatileHash: "vol1",
        toolCalls: 2,
        toolResultBytes: 4096,
        retryCount: 1,
      });
      store.recordUsage({
        tenantId: owner.tenantId,
        userId: owner.id,
        model: "deepseek-flash",
        inputTokens: 10_000,
        cacheHitTokens: 5_000,
        outputTokens: 500,
        costUsd: 0.002,
        mode: "chat",
      });
      const report = store.getTokenEfficiencyReport({ tenantId: owner.tenantId, userId: owner.id });
      assert.equal(report.calls, 2);
      assert.equal(report.inputTokens, 110_000);
      assert.equal(report.cacheHitTokens, 85_000);
      assert.equal(report.uncachedInputTokens, 25_000);
      assert.equal(report.outputTokens, 1_500);
      assert.equal(report.cacheHitRate, 85_000 / 110_000);
      assert.equal(report.avgUncachedInputTokens, 12_500);
      assert.equal(report.toolCalls, 2);
      assert.equal(report.toolResultBytes, 4096);
      assert.equal(report.retries, 1);
      assert.equal(report.byModel[0]?.model, "deepseek-v4-pro");
      assert.equal(report.byModel[0]?.cacheHitRate, 0.8);
    } finally {
      store.close();
    }
  });
});
