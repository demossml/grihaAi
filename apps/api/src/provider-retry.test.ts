import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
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

function setup(): { home: string; store: ReturnType<typeof openSecretaryStore>; owner: User; config: ReturnType<typeof resolveSecretaryConfig>; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-retry-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const owner = store.ensureOwner(OWNER_TG, "Owner");
  const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 13), voiceDir: path.join(home, "voice") });
  return {
    home,
    store,
    owner,
    config,
    cleanup: () => {
      delete process.env.GRIHA_PROVIDER_RETRIES;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

function addTurn(ctx: ReturnType<typeof setup>, key: string): { turnId: string; conversationId: string } {
  const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "Retry" });
  const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: key }).turn;
  ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Как дела?" });
  return { turnId: turn.id, conversationId: conv.id };
}

describe("provider retry, backoff and cooldown (R-27)", () => {
  it("retries a 5xx before the first chunk and completes the turn", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls++;
        if (calls === 1) return new Response("upstream down", { status: 503 });
        return sse([{ choices: [{ delta: { content: "Ответ после ретрая." } }] }, { usage: { prompt_tokens: 20, completion_tokens: 5 } }]);
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const { turnId, conversationId } = addTurn(ctx, "retry-1");
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 2);
      assert.equal(ctx.store.getTurn(turnId)?.status, "completed");
      const reply = ctx.store.listMessages(conversationId, { limit: 10 }).find((m) => m.role === "assistant");
      assert.equal(reply?.content, "Ответ после ретрая.");
      const retryAudit = ctx.store.listAudit({ tenantId: ctx.owner.tenantId, limit: 50, action: "provider.retry" });
      assert.equal(retryAudit.length, 1);
      assert.equal(retryAudit[0]?.meta?.attempt, 1);
      // Only the successful call is billed.
      const db = (ctx.store as unknown as { db: { prepare: (sql: string) => { all: (...args: unknown[]) => Array<Record<string, unknown>> } } }).db;
      const rows = db.prepare("SELECT * FROM provider_usage WHERE turn_id = ?").all(turnId);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.input_tokens, 20);
    } finally {
      ctx.cleanup();
    }
  });

  it("persists a cooldown from 429 Retry-After and blocks calls until it expires (survives restart)", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls++;
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "60" } });
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      const created = providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const first = addTurn(ctx, "retry-429-a");
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 1, "429 with a long Retry-After is not retried within the request");
      assert.equal(ctx.store.getTurn(first.turnId)?.status, "failed");
      assert.equal(ctx.store.getTurn(first.turnId)?.error, "provider_rate_limited");
      const cooldown = ctx.store.getProviderCooldown(created.id);
      assert.ok(cooldown, "cooldown must be stored");
      assert.ok(Date.parse(cooldown!.until) > Date.now() + 30_000);
      const audit = ctx.store.listAudit({ tenantId: ctx.owner.tenantId, limit: 50, action: "provider.cooldown" });
      assert.equal(audit.length, 1);

      // Simulated restart: a brand-new ProviderService reads cooldown from SQLite.
      const providersAfterRestart = new ProviderService(ctx.store, ctx.config, fetchImpl);
      const workerAfterRestart = new TurnWorker(ctx.store, providersAfterRestart);
      const second = addTurn(ctx, "retry-429-b");
      assert.equal(await workerAfterRestart.tick(), true);
      assert.equal(calls, 1, "no provider request during cooldown");
      assert.equal(ctx.store.getTurn(second.turnId)?.status, "failed");
      assert.equal(ctx.store.getTurn(second.turnId)?.error, "provider_cooldown");
    } finally {
      ctx.cleanup();
    }
  });

  it("does not retry auth errors and does not retry after output started", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls++;
        return new Response(JSON.stringify({ error: "bad key" }), { status: 401 });
      };
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const authTurn = addTurn(ctx, "retry-auth");
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 1);
      assert.equal(ctx.store.getTurn(authTurn.turnId)?.status, "failed");

      // Stream that emits text and then breaks: must not be retried (no double billing).
      let streamCalls = 0;
      const encoder = new TextEncoder();
      const brokenFetch: typeof fetch = async () => {
        streamCalls++;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "начало" } }] })}\n\n`));
              // Fail AFTER the first chunk was delivered (mid-stream reset).
              setTimeout(() => controller.error(new Error("connection reset")), 20);
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      };
      // Disable the first (401) provider so getRuntime picks the broken-stream one.
      const db2 = (ctx.store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } } }).db;
      db2.prepare("UPDATE provider_configs SET enabled = 0 WHERE user_id = ?").run(ctx.owner.id);
      const providersBroken = new ProviderService(ctx.store, ctx.config, brokenFetch);
      providersBroken.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const workerBroken = new TurnWorker(ctx.store, providersBroken);
      const brokenTurn = addTurn(ctx, "retry-broken");
      assert.equal(await workerBroken.tick(), true);
      assert.equal(streamCalls, 1, "a started stream must not be retried");
      assert.equal(ctx.store.getTurn(brokenTurn.turnId)?.status, "failed");
      const db = (ctx.store as unknown as { db: { prepare: (sql: string) => { all: (...args: unknown[]) => Array<Record<string, unknown>> } } }).db;
      const rows = db.prepare("SELECT * FROM provider_usage WHERE turn_id = ?").all(brokenTurn.turnId);
      assert.equal(rows.length, 1, "partial stream still leaves a usage row");
    } finally {
      ctx.cleanup();
    }
  });

  it("honours GRIHA_PROVIDER_RETRIES=0 and caps retries at 2", async () => {
    const ctx = setup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls++;
        return new Response("down", { status: 502 });
      };
      process.env.GRIHA_PROVIDER_RETRIES = "0";
      const providers = new ProviderService(ctx.store, ctx.config, fetchImpl);
      providers.create(ctx.owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const turn = addTurn(ctx, "retry-off");
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 1);
      assert.equal(ctx.store.getTurn(turn.turnId)?.status, "failed");

      calls = 0;
      process.env.GRIHA_PROVIDER_RETRIES = "9";
      const turn2 = addTurn(ctx, "retry-cap");
      assert.equal(await worker.tick(), true);
      assert.equal(calls, 3, "1 initial attempt + max 2 retries");
      assert.equal(ctx.store.getTurn(turn2.turnId)?.status, "failed");
    } finally {
      ctx.cleanup();
    }
  });
});
