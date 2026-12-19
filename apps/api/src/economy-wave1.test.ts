import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { estimateTokens } from "./app/turns/context-builder.js";
import { estimateInputTokens, estimateImageTokens } from "./app/turns/provider-call.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";
import type { ChatMessage } from "@griha/providers";
import type { User } from "@griha/secretary-core";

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

interface Setup {
  home: string;
  store: ReturnType<typeof openSecretaryStore>;
  owner: User;
  config: ReturnType<typeof resolveSecretaryConfig>;
  cleanup: () => void;
}

function setup(nowFn?: () => Date): Setup {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-wave1-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"), nowFn);
  const owner = store.ensureOwner(OWNER_TG, "Owner");
  const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 11), voiceDir: path.join(home, "voice") });
  return {
    home,
    store,
    owner,
    config,
    cleanup: () => {
      delete process.env.GRIHA_VISION_MAX_TURN_BYTES;
      delete process.env.GRIHA_VISION_MAX_IMAGE_BYTES;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

function usageRows(store: ReturnType<typeof openSecretaryStore>, tenantId: string): Array<Record<string, unknown>> {
  const db = (store as unknown as { db: { prepare: (sql: string) => { all: (...args: unknown[]) => Array<Record<string, unknown>> } } }).db;
  return db.prepare("SELECT * FROM provider_usage WHERE tenant_id = ? ORDER BY id").all(tenantId);
}

describe("token estimation (R-20)", () => {
  it("uses a conservative coefficient for Cyrillic and counts the full payload", () => {
    // 30 Cyrillic chars -> 10 tokens (3 chars/token), not 8 (chars/4).
    assert.equal(estimateTokens("а".repeat(30)), 10);
    // 40 Latin chars -> 10 tokens.
    assert.equal(estimateTokens("a".repeat(40)), 10);
    assert.equal(estimateTokens(""), 1);

    const base: ChatMessage[] = [{ role: "user", content: "Привет" }];
    const withToolResult: ChatMessage[] = [
      ...base,
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "task_list", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", name: "task_list", content: JSON.stringify({ ok: true, tasks: Array.from({ length: 20 }, (_, i) => ({ title: `Задача номер ${i}` })) }) },
    ];
    const tools = [{ type: "function" as const, function: { name: "task_create", description: "Создать задачу", parameters: { type: "object", properties: { title: { type: "string" } } } } }];
    const baseEstimate = estimateInputTokens(base, undefined);
    const fullEstimate = estimateInputTokens(withToolResult, tools);
    assert.ok(fullEstimate > baseEstimate * 3, "tool schemas and tool results must be part of the estimate");

    const withImages: ChatMessage[] = [{ role: "user", content: "смотри", images: [{ dataUrl: "data:image/png;base64,AAAA" }] }];
    assert.equal(estimateImageTokens(withImages), 1100);
    assert.equal(estimateImageTokens([{ role: "user", content: "x", images: [{ dataUrl: "data:image/png;base64,AAAA", detail: "low" }] }]), 300);
    assert.ok(estimateInputTokens(withImages, undefined) >= 1100);
  });

  it("marks rows with estimate_method and separates breakdown windows (R-19/R-20)", () => {
    let current = new Date("2026-12-05T12:00:00.000Z");
    const ctx = setup(() => current);
    try {
      ctx.store.recordUsage({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, model: "deepseek-flash", inputTokens: 10, outputTokens: 5, contextTokens: 1000, estimated: false, estimateMethod: "provider_usage" });
      current = new Date("2026-12-19T12:00:00.000Z");
      ctx.store.recordUsage({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, model: "deepseek-flash", inputTokens: 10, outputTokens: 5, contextTokens: 10, estimated: true, estimateMethod: "payload_estimate" });

      const summary = ctx.store.getUsageSummary(ctx.owner.tenantId, ctx.owner.id);
      assert.equal(summary.today.totalTokens, 15);
      assert.equal(summary.month.totalTokens, 30);
      assert.equal(summary.breakdown.contextTokens, 10, "today breakdown = today's rows only");
      assert.equal(summary.breakdownMonth.contextTokens, 1010, "month breakdown includes earlier rows of the same month");
      const rows = usageRows(ctx.store, ctx.owner.tenantId);
      assert.equal(rows[0]?.estimate_method, "provider_usage");
      assert.equal(rows[0]?.estimated, 0);
      assert.equal(rows[1]?.estimate_method, "payload_estimate");
      assert.equal(rows[1]?.estimated, 1);
    } finally {
      ctx.cleanup();
    }
  });
});

describe("vision attachments: dedupe, cache, limits (R-21)", () => {
  it("sends the current message once, caches image data URLs and respects the per-turn byte budget", async () => {
    const ctx = setup();
    try {
      const captured: Array<Array<{ role?: string; content?: unknown; images?: unknown[] }>> = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages: Array<{ role?: string; content?: unknown; images?: unknown[] }> };
        captured.push(body.messages);
        return sse([{ choices: [{ delta: { content: "Вижу." } }] }, { usage: { prompt_tokens: 1200, completion_tokens: 4 } }]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);

      const imgPath = path.join(ctx.home, "pic.png");
      fs.writeFileSync(imgPath, Buffer.alloc(2048, 7));
      const attachment = ctx.store.createAttachment({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        name: "pic.png",
        mime: "image/png",
        kind: "image",
        sizeBytes: 2048,
        path: imgPath,
      });
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Vision" });

      const originalReadFile = fs.promises.readFile;
      let readFileCalls = 0;
      (fs.promises as unknown as { readFile: typeof fs.promises.readFile }).readFile = ((...args: Parameters<typeof fs.promises.readFile>) => {
        readFileCalls++;
        return originalReadFile(...args);
      }) as typeof fs.promises.readFile;
      try {
        // Turn 1: message + image attachment.
        const turnA = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "vision-1" }).turn;
        ctx.store.appendMessage({
          conversationId: conv.id, turnId: turnA.id, role: "user", authorId: ctx.owner.id, content: "Что на картинке?",
          attachments: [{ id: attachment.id, kind: "image", mime: "image/png", url: `/api/app/attachments/${attachment.id}`, name: "pic.png", sizeBytes: 2048 }],
        });
        assert.equal(await worker.tick(), true);
        assert.equal(ctx.store.getTurn(turnA.id)?.status, "completed");
        const first = captured[0]!;
        const userMessages = first.filter((m) => m.role === "user");
        assert.equal(userMessages.length, 1, "current message with attachment must not be duplicated in history");
        assert.ok(JSON.stringify(userMessages[0]?.content ?? "").includes("image_url"), "image goes to the provider as image_url");
        assert.equal(readFileCalls, 1);

        // Turn 2: the same attachment is served from the in-memory cache.
        const turnB = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "vision-2" }).turn;
        ctx.store.appendMessage({
          conversationId: conv.id, turnId: turnB.id, role: "user", authorId: ctx.owner.id, content: "А теперь?",
          attachments: [{ id: attachment.id, kind: "image", mime: "image/png", url: `/api/app/attachments/${attachment.id}`, name: "pic.png", sizeBytes: 2048 }],
        });
        assert.equal(await worker.tick(), true);
        assert.equal(readFileCalls, 1, "second turn must reuse the cached data URL, not re-read the file");
        const second = captured[1]!;
        assert.equal(second.filter((m) => m.role === "user").length, 2, "history has the previous user message + the current one");
        assert.ok(JSON.stringify(second.at(-1)?.content ?? "").includes("image_url"));

        // Turn 3: per-turn byte limit exceeded -> image is not attached (metadata only).
        process.env.GRIHA_VISION_MAX_TURN_BYTES = "100";
        const turnC = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "vision-3" }).turn;
        ctx.store.appendMessage({
          conversationId: conv.id, turnId: turnC.id, role: "user", authorId: ctx.owner.id, content: "Ещё раз",
          attachments: [{ id: attachment.id, kind: "image", mime: "image/png", url: `/api/app/attachments/${attachment.id}`, name: "pic.png", sizeBytes: 2048 }],
        });
        assert.equal(await worker.tick(), true);
        const third = captured[2]!;
        assert.equal(JSON.stringify(third.at(-1)?.content ?? "").includes("image_url"), false, "byte budget must cap the image payload");
        assert.ok(JSON.stringify(third.at(-1)?.content ?? "").includes("pic.png"), "attachment metadata is still mentioned");
      } finally {
        (fs.promises as unknown as { readFile: typeof fs.promises.readFile }).readFile = originalReadFile;
      }
    } finally {
      ctx.cleanup();
    }
  });
});

describe("budget reservations per iteration (R-22)", () => {
  it("reserves atomically and releases reservations", () => {
    const ctx = setup();
    try {
      const first = ctx.store.reserveBudget({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, scope: "personal", budget: 1000, tokens: 600 });
      assert.ok(first);
      const second = ctx.store.reserveBudget({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, scope: "personal", budget: 1000, tokens: 600 });
      assert.equal(second, null, "reservations of concurrent workers must not exceed the budget");
      const fits = ctx.store.reserveBudget({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, scope: "personal", budget: 1000, tokens: 300 });
      assert.ok(fits);
      ctx.store.releaseBudgetReservation(first!.id);
      assert.ok(ctx.store.reserveBudget({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, scope: "personal", budget: 1000, tokens: 600 }));
    } finally {
      ctx.cleanup();
    }
  });

  it("stops before the first iteration when the estimate does not fit the remaining budget", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls++;
        return sse([{ choices: [{ delta: { content: "не должно случиться" } }] }]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      ctx.store.setDailyTokenBudget(ctx.owner.id, 100);
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Reserve" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "reserve-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай задачу проверить резерв" });
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 0, "the reservation must block the provider call");
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");
      const done = ctx.store.listEvents(turn.id, 0).find((event) => event.type === "done");
      assert.equal(done?.payload.budgetExceeded, true);
      const reply = ctx.store.listMessages(conv.id, { limit: 10 }).find((m) => m.role === "assistant");
      assert.ok(reply?.content.includes("Дневной лимит токенов"));
    } finally {
      ctx.cleanup();
    }
  });

  it("stops an agent loop before the second iteration when the reserve no longer fits", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async (_input, init) => {
        calls++;
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
        const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
        if (hasToolResult) return sse([{ choices: [{ delta: { content: "второй вызов" } }] }, { usage: { prompt_tokens: 10, completion_tokens: 2 } }]);
        return sse([
          {
            choices: [
              { delta: { tool_calls: [{ index: 0, id: "call_res_1", function: { name: "task_create", arguments: JSON.stringify({ title: "В рамках бюджета" }) } }] } },
            ],
          },
          // 4800 tokens on the first iteration; the reserve for iteration 2 will not fit 5000.
          { usage: { prompt_tokens: 4600, completion_tokens: 200 } },
        ]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      ctx.store.setDailyTokenBudget(ctx.owner.id, 5000);
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Reserve loop" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "reserve-2" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай задачу в рамках бюджета" });
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 1, "second iteration must not call the provider");
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");
      assert.equal(ctx.store.listTasks(ctx.owner.tenantId, ctx.owner.id).length, 1, "the tool call from iteration 1 still ran");
      const done = ctx.store.listEvents(turn.id, 0).find((event) => event.type === "done");
      assert.equal(done?.payload.budgetExceeded, true);
      assert.equal(ctx.store.getUsageSummary(ctx.owner.tenantId, ctx.owner.id).today.totalTokens <= 5000, true);
    } finally {
      ctx.cleanup();
    }
  });
});
