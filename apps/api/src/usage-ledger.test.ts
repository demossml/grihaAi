import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { estimateCostUsd } from "@griha/providers";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";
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

function slowSse(texts: string[], delayMs: number): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        for (const text of texts) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

interface RecordedRequest {
  model?: string;
  max_tokens?: number;
  tools?: unknown[];
  messages?: Array<{ role?: string; content?: string }>;
}

function setup(): {
  home: string;
  store: ReturnType<typeof openSecretaryStore>;
  owner: User;
  config: ReturnType<typeof resolveSecretaryConfig>;
  cleanup: () => void;
} {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-ledger-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const owner = store.ensureOwner(OWNER_TG, "Owner");
  const config = resolveSecretaryConfig({ devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 5), voiceDir: path.join(home, "voice") });
  return {
    home,
    store,
    owner,
    config,
    cleanup: () => {
      delete process.env.GRIHA_SHARED_PROVIDER;
      delete process.env.GRIHA_MIGRATE_LEGACY_MODELS;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

function usageRows(store: ReturnType<typeof openSecretaryStore>, tenantId: string, where: { turnId?: string; jobId?: string } = {}): Array<Record<string, unknown>> {
  const db = (store as unknown as { db: { prepare: (sql: string) => { all: (...args: unknown[]) => Array<Record<string, unknown>> } } }).db;
  if (where.turnId) return db.prepare("SELECT * FROM provider_usage WHERE tenant_id = ? AND turn_id = ? ORDER BY id").all(tenantId, where.turnId);
  if (where.jobId) return db.prepare("SELECT * FROM provider_usage WHERE tenant_id = ? AND job_id = ? ORDER BY id").all(tenantId, where.jobId);
  return db.prepare("SELECT * FROM provider_usage WHERE tenant_id = ? ORDER BY id").all(tenantId);
}

describe("unified provider call: usage ledger, limits, cost (R-05, R-06, R-07)", () => {
  it("records usage and cost for a normal turn, with the configured model in the payload", async () => {
    const ctx = setup();
    try {
      const requests: RecordedRequest[] = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        requests.push(JSON.parse(String(init?.body ?? "{}")) as RecordedRequest);
        return sse([
          { choices: [{ delta: { content: "Привет!" } }] },
          { usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 40 } },
        ]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      const provider = providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Ledger" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "ledger-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Как дела?" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");

      assert.equal(requests.length, 1);
      // chat mode uses the cheaper model by default
      assert.equal(requests[0]?.model, "deepseek-flash");
      assert.equal(requests[0]?.max_tokens, 300);
      assert.equal(provider.models.fast, "deepseek-flash");
      assert.notEqual(provider.models.fast, provider.models.main);

      const rows = usageRows(ctx.store, ctx.owner.tenantId, { turnId: turn.id });
      assert.equal(rows.length, 1);
      const row = rows[0]!;
      assert.equal(row.model, "deepseek-flash");
      assert.equal(row.input_tokens, 100);
      assert.equal(row.output_tokens, 20);
      assert.equal(row.cache_hit_tokens, 40);
      assert.equal(row.conversation_id, conv.id);
      assert.equal(row.estimated, 0);
      assert.equal(row.estimate_method, "provider_usage");
      assert.equal(row.cost_usd, estimateCostUsd("deepseek-flash", { inputTokens: 100, outputTokens: 20, cacheHitTokens: 40 }));
      assert.ok(Number(row.cost_usd) > 0);
    } finally {
      ctx.cleanup();
    }
  });

  it("uses deepseek-v4-pro for agent turns and enforces the monthly cost limit before the call (R-07)", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const requests: RecordedRequest[] = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        calls++;
        requests.push(JSON.parse(String(init?.body ?? "{}")) as RecordedRequest);
        return sse([{ choices: [{ delta: { content: "Сделано." } }] }, { usage: { prompt_tokens: 500, completion_tokens: 30 } }]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Agent" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "ledger-agent" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Покажи список задач" });
      assert.equal(await worker.tick(), true);
      assert.equal(requests[0]?.model, "deepseek-v4-pro");
      const summary = ctx.store.getUsageSummary(ctx.owner.tenantId, ctx.owner.id);
      assert.ok(summary.month.costUsd > 0, "month cost must be alive after usage recording");
      const rows = usageRows(ctx.store, ctx.owner.tenantId, { turnId: turn.id });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.model, "deepseek-v4-pro");

      // Monthly cost limit blocks the next call before the provider is hit.
      const providerConfig = ctx.store.listProviders(ctx.owner.tenantId, ctx.owner.id)[0]!;
      const updated = ctx.store.updateProvider(providerConfig.id, { limits: { monthlyCostUsd: 0.000001 } });
      assert.ok(updated);
      const callsBefore = calls;
      const turn2 = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "ledger-agent-2" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn2.id, role: "user", content: "Как дела?" });
      assert.equal(await worker.tick(), true);
      assert.equal(calls, callsBefore, "provider must not be called when the cost limit is exceeded");
      assert.equal(ctx.store.getTurn(turn2.id)?.status, "failed");
      assert.equal(ctx.store.getTurn(turn2.id)?.error, "provider_monthly_cost_limit_exceeded");
      assert.equal(providers.checkLimits(ctx.owner, ctx.store.listProviders(ctx.owner.tenantId, ctx.owner.id)[0]!), "provider_monthly_cost_limit_exceeded");
    } finally {
      ctx.cleanup();
    }
  });

  it("records usage for subagent jobs with bounded maxTokens and job attribution (R-06)", async () => {
    const ctx = setup();
    try {
      const requests: RecordedRequest[] = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        requests.push(JSON.parse(String(init?.body ?? "{}")) as RecordedRequest);
        return sse([{ choices: [{ delta: { content: "Краткий итог." } }] }, { usage: { prompt_tokens: 80, completion_tokens: 12 } }]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const job = ctx.store.createJob({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, kind: "subagent", input: { prompt: "Суммируй три пункта" } });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getJob(job.id)?.status, "completed");
      assert.equal(requests.length, 1);
      assert.equal(requests[0]?.model, "deepseek-flash");
      assert.ok((requests[0]?.max_tokens ?? 0) > 0 && (requests[0]?.max_tokens ?? 0) <= 800, "subagent must send a bounded max_tokens");
      const rows = usageRows(ctx.store, ctx.owner.tenantId, { jobId: job.id });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.input_tokens, 80);
      assert.equal(rows[0]?.output_tokens, 12);
      assert.equal(rows[0]?.model, "deepseek-flash");
      assert.equal(rows[0]?.conversation_id, null);
      assert.ok(Number(rows[0]?.cost_usd) > 0);
    } finally {
      ctx.cleanup();
    }
  });

  it("records usage for a cancelled stream (no usage chunk => estimated row)", async () => {
    const ctx = setup();
    try {
      const fetchImpl: typeof fetch = async () => slowSse(["Часть ", "ответа ", "и ещё"], 30);
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Cancel" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "ledger-cancel" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Расскажи историю" });
      const tick = worker.tick();
      await new Promise((resolve) => setTimeout(resolve, 45));
      ctx.store.cancelTurn(turn.id);
      await tick;
      assert.equal(ctx.store.getTurn(turn.id)?.status, "cancelled");
      const rows = usageRows(ctx.store, ctx.owner.tenantId, { turnId: turn.id });
      assert.equal(rows.length, 1, "cancel must still leave one usage row");
      assert.ok(Number(rows[0]?.input_tokens) > 0);
      assert.ok(Number(rows[0]?.output_tokens) > 0);
      assert.equal(rows[0]?.estimated, 1);
      assert.equal(rows[0]?.estimate_method, "payload_estimate");
    } finally {
      ctx.cleanup();
    }
  });

  it("records both LLM calls of an approval turn (first call + resumed call)", async () => {
    const ctx = setup();
    try {
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as RecordedRequest;
        const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
        if (hasToolResult) {
          return sse([{ choices: [{ delta: { content: "Готово: задача создана." } }] }, { usage: { prompt_tokens: 120, completion_tokens: 15 } }]);
        }
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: "call_ledger_1", function: { name: "task_create", arguments: JSON.stringify({ title: "Проверить отчёт" }) } }],
                },
              },
            ],
          },
          { usage: { prompt_tokens: 90, completion_tokens: 10 } },
        ]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Approval usage" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "ledger-approval" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай задачу проверить отчёт" });
      ctx.store.setPermissionMode(ctx.owner.id, "strict");
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turn.id)?.status, "waiting_approval");
      assert.equal(usageRows(ctx.store, ctx.owner.tenantId, { turnId: turn.id }).length, 1, "first call must be recorded before waiting");
      const approval = ctx.store.listApprovals(ctx.owner.tenantId, ctx.owner.id, "pending")[0]!;
      ctx.store.decideApproval(approval.id, ctx.owner.tenantId, ctx.owner.id, "approve", "ok", ctx.owner.id);
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");
      const rows = usageRows(ctx.store, ctx.owner.tenantId, { turnId: turn.id });
      assert.equal(rows.length, 2);
      const totalInput = rows.reduce((sum, r) => sum + Number(r.input_tokens), 0);
      const totalOutput = rows.reduce((sum, r) => sum + Number(r.output_tokens), 0);
      assert.equal(totalInput, 210);
      assert.equal(totalOutput, 25);
      const summary = ctx.store.getUsageSummary(ctx.owner.tenantId, ctx.owner.id);
      assert.equal(summary.today.totalTokens >= 235, true);
    } finally {
      ctx.cleanup();
    }
  });

  it("fails a subagent job when the daily budget is exhausted and never calls the provider", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls++;
        return sse([{ choices: [{ delta: { content: "no" } }] }]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      ctx.store.setDailyTokenBudget(ctx.owner.id, 1);
      ctx.store.recordUsage({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, inputTokens: 100, outputTokens: 100 });
      const worker = new TurnWorker(ctx.store, providers);
      const job = ctx.store.createJob({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, kind: "subagent", input: { prompt: "Проверь" } });
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 0);
      assert.equal(ctx.store.getJob(job.id)?.status, "failed");
      assert.equal(JSON.stringify(ctx.store.getJob(job.id)?.error), JSON.stringify("daily_budget_exceeded"));
    } finally {
      ctx.cleanup();
    }
  });

  it("migrates legacy deepseek model configs only with the flag and warns otherwise (R-05)", () => {
    const ctx = setup();
    try {
      ctx.store.createProvider({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        kind: "deepseek",
        apiKeyEncrypted: undefined,
        models: { main: "deepseek-chat", fast: "deepseek-chat", reasoning: "deepseek-reasoner" },
        enabled: true,
      });
      const providers = new ProviderService(ctx.store, ctx.config);

      // warning path (default)
      const listed = providers.list(ctx.owner);
      assert.deepEqual(listed[0]?.legacyModels?.sort(), ["deepseek-chat", "deepseek-reasoner"]);
      const runtime = providers.getRuntime(ctx.owner);
      assert.equal(runtime?.config.models.main, "deepseek-chat", "without the flag the config is untouched");
      assert.ok(ctx.store.listAudit({ tenantId: ctx.owner.tenantId, limit: 50, action: "provider.models.legacy_warning" }).length === 1);
      providers.getRuntime(ctx.owner);
      assert.equal(ctx.store.listAudit({ tenantId: ctx.owner.tenantId, limit: 50, action: "provider.models.legacy_warning" }).length, 1, "only one warning per provider");

      // migration path
      process.env.GRIHA_MIGRATE_LEGACY_MODELS = "1";
      const migrated = providers.getRuntime(ctx.owner);
      assert.equal(migrated?.config.models.main, "deepseek-v4-pro");
      assert.equal(migrated?.config.models.fast, "deepseek-flash");
      assert.equal(migrated?.config.models.reasoning, "deepseek-v4-pro");
      const stored = ctx.store.listProviders(ctx.owner.tenantId, ctx.owner.id)[0]!;
      assert.equal(stored.models.main, "deepseek-v4-pro");
      assert.equal(stored.models.fast, "deepseek-flash");
      assert.equal(providers.list(ctx.owner)[0]?.legacyModels, undefined);
      assert.equal(ctx.store.listAudit({ tenantId: ctx.owner.tenantId, limit: 50, action: "provider.models.migrated" }).length, 1);
    } finally {
      ctx.cleanup();
    }
  });
});

describe("usage ingest endpoint for Telegram runtime (R-08)", () => {
  it("accepts bearer-authenticated rows, computes cost and is disabled without a token", async () => {
    const { Hono } = await import("hono");
    const { createSecretaryRuntime } = await import("./app/index.js");
    const ctx = setup();
    try {
      const runtime = createSecretaryRuntime({ store: ctx.store, config: { devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 5) } });
      const app = new Hono().route("/api/app", runtime.routes);

      // disabled by default
      delete process.env.GRIHA_USAGE_INGEST_TOKEN;
      delete process.env.GRIHA_USAGE_INGEST_TENANT_ID;
      const disabled = await app.request("/api/app/usage/record", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer whatever" },
        body: JSON.stringify({ model: "deepseek-flash", inputTokens: 10, outputTokens: 5 }),
      });
      assert.equal(disabled.status, 404);

      process.env.GRIHA_USAGE_INGEST_TOKEN = "ingest-secret-token";
      process.env.GRIHA_USAGE_INGEST_TENANT_ID = ctx.owner.tenantId;
      const payload = { source: "telegram", model: "deepseek-flash", inputTokens: 1000, outputTokens: 500, cacheHitTokens: 200, telegramId: OWNER_TG };
      const unauthorized = await app.request("/api/app/usage/record", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
        body: JSON.stringify(payload),
      });
      assert.equal(unauthorized.status, 401);

      const ok = await app.request("/api/app/usage/record", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer ingest-secret-token" },
        body: JSON.stringify(payload),
      });
      assert.equal(ok.status, 200);
      const okBody = (await ok.json()) as { ok: boolean; costUsd: number };
      assert.equal(okBody.ok, true);
      assert.equal(okBody.costUsd, estimateCostUsd("deepseek-flash", { inputTokens: 1000, outputTokens: 500, cacheHitTokens: 200 }));
      const summary = ctx.store.getUsageSummary(ctx.owner.tenantId, ctx.owner.id);
      assert.equal(summary.today.totalTokens, 1500);
      assert.ok(summary.month.costUsd > 0);
      const rows = usageRows(ctx.store, ctx.owner.tenantId);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.mode, "ingest:telegram");
      assert.equal(rows[0]?.cache_hit_tokens, 200);
      const audit = ctx.store.listAudit({ tenantId: ctx.owner.tenantId, limit: 20, action: "usage.ingest" });
      assert.equal(audit.length, 1);

      const unknownUser = await app.request("/api/app/usage/record", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer ingest-secret-token" },
        body: JSON.stringify({ ...payload, telegramId: "000000000" }),
      });
      assert.equal(unknownUser.status, 404);
    } finally {
      delete process.env.GRIHA_USAGE_INGEST_TOKEN;
      delete process.env.GRIHA_USAGE_INGEST_TENANT_ID;
      ctx.cleanup();
    }
  });

  it("provider RPM limit is shared across service instances and frees its own slot on failure", () => {
    const ctx = setup();
    try {
      const service1 = new ProviderService(ctx.store, ctx.config);
      const service2 = new ProviderService(ctx.store, ctx.config);
      const cfg = service1.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test", limits: { rpm: 1 } });
      const acquired = service1.checkLimitsWithSlot(ctx.owner, cfg);
      assert.equal(acquired.error, null);
      assert.ok(typeof acquired.slotId === "number");
      assert.equal(service2.checkLimits(ctx.owner, cfg), "provider_rpm_limit_exceeded");
      service1.releaseRpmSlot(acquired.slotId!);
      assert.equal(service2.checkLimits(ctx.owner, cfg), null);
    } finally {
      ctx.cleanup();
    }
  });
});
