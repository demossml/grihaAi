import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";
import { resolveInitialEventSeq } from "./routes/app/chat.js";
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

function tempStore(nowFn?: () => Date): { home: string; store: ReturnType<typeof openSecretaryStore>; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-reliability-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"), nowFn);
  return {
    home,
    store,
    cleanup: () => {
      delete process.env.GRIHA_STREAM_BATCH_MS;
      delete process.env.GRIHA_WORKER_CONCURRENCY;
      delete process.env.GRIHA_PROVIDER_TIMEOUT_MS;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

function workerSetup(nowFn?: () => Date): {
  ctx: ReturnType<typeof tempStore>;
  owner: User;
  config: ReturnType<typeof resolveSecretaryConfig>;
  makeWorker: (fetchImpl: typeof fetch) => { worker: TurnWorker; providers: ProviderService };
} {
  const ctx = tempStore(nowFn);
  const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
  const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 8), voiceDir: path.join(ctx.home, "voice") });
  return {
    ctx,
    owner,
    config,
    makeWorker: (fetchImpl) => {
      const providers = new ProviderService(ctx.store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      return { worker: new TurnWorker(ctx.store, providers, nowFn), providers };
    },
  };
}

describe("approval expiry in tick (R-10)", () => {
  it("finishes a waiting_approval turn when the approval TTL expires", async () => {
    let current = new Date("2026-12-19T10:00:00.000Z");
    const nowFn = () => current;
    const { ctx, owner, makeWorker } = workerSetup(nowFn);
    try {
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
        if ((body.messages ?? []).some((m) => m.role === "tool")) return sse([{ choices: [{ delta: { content: "ок" } }] }]);
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: "call_exp_1", function: { name: "task_create", arguments: JSON.stringify({ title: "Просроченная" }) } }],
                },
              },
            ],
          },
        ]);
      };
      const { worker } = makeWorker(fetchImpl);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Expiry" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "expiry-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай задачу просроченная" });
      ctx.store.setPermissionMode(owner.id, "strict");
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turn.id)?.status, "waiting_approval");
      const approval = ctx.store.listApprovals(owner.tenantId, owner.id, "pending")[0]!;
      assert.ok(approval);
      assert.ok(ctx.store.getPendingTool(turn.id));

      // 11 minutes later the approval is expired; a tick must finish the turn.
      current = new Date("2026-12-19T10:11:00.000Z");
      await worker.tick();
      assert.equal(ctx.store.getApproval(approval.id)?.status, "expired");
      assert.notEqual(ctx.store.getTurn(turn.id)?.status, "waiting_approval");
      assert.equal(ctx.store.getTurn(turn.id)?.status, "failed");
      assert.equal(ctx.store.getTurn(turn.id)?.error, "approval_expired");
      assert.equal(ctx.store.getPendingTool(turn.id), null);
      const events = ctx.store.listEvents(turn.id, 0);
      assert.ok(events.some((event) => event.type === "approval.expired"));
      const done = events.find((event) => event.type === "done");
      assert.equal(done?.payload.status, "failed");
      assert.equal(ctx.store.listTasks(owner.tenantId, owner.id).length, 0, "expired approval must not execute the tool");
      const msgs = ctx.store.listMessages(conv.id, { limit: 10 });
      assert.ok(msgs.some((m) => m.role === "assistant" && m.content.includes("Подтверждение истекло")));
    } finally {
      ctx.cleanup();
    }
  });
});

describe("SSE reconnect position (R-11)", () => {
  it("prefers Last-Event-ID over afterSeq=0 and keeps an explicit positive afterSeq", () => {
    assert.equal(resolveInitialEventSeq("0", "4"), 4);
    assert.equal(resolveInitialEventSeq(undefined, "4"), 4);
    assert.equal(resolveInitialEventSeq("0", undefined), 0);
    assert.equal(resolveInitialEventSeq("2", "4"), 4);
    assert.equal(resolveInitialEventSeq("7", "4"), 7);
    assert.equal(resolveInitialEventSeq("abc", "3"), 3);
    assert.equal(resolveInitialEventSeq("-5", "-2"), 0);
  });

  it("streams only events after Last-Event-ID when afterSeq=0 is passed", async () => {
    const ctx = tempStore();
    try {
      const store = ctx.store;
      const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 9) } });
      const app = new Hono().route("/api/app", runtime.routes);
      const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "SSE" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "sse-1" }).turn;
      for (const text of ["a", "b", "c", "d", "e"]) store.appendEvent(turn.id, "message.delta", { text });
      store.appendEvent(turn.id, "done", { status: "completed" });
      store.finishTurn(turn.id, "completed");

      const stream = await app.request(`/api/app/chat/turns/${turn.id}/stream?afterSeq=0`, { headers: { Cookie: cookie, "Last-Event-ID": "4" } });
      assert.equal(stream.status, 200);
      const body = await stream.text();
      const ids = [...body.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
      assert.deepEqual(ids, [5, 6], "only seq > 4 must be replayed");
      assert.ok(!body.includes("id: 1\n"));

      const explicit = await app.request(`/api/app/chat/turns/${turn.id}/stream?afterSeq=1`, { headers: { Cookie: cookie } });
      const explicitIds = [...(await explicit.text()).matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
      assert.deepEqual(explicitIds, [2, 3, 4, 5, 6]);
    } finally {
      ctx.cleanup();
    }
  });
});

describe("idempotent tool effects and leases (R-14)", () => {
  it("executes a duplicated tool_call_id once and replays the stored effect", async () => {
    const { ctx, owner, makeWorker } = workerSetup();
    try {
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
        if ((body.messages ?? []).some((m) => m.role === "tool")) return sse([{ choices: [{ delta: { content: "Готово." } }] }]);
        const call = { index: 0, id: "call_dup_1", function: { name: "task_create", arguments: JSON.stringify({ title: "Один раз" }) } };
        return sse([
          { choices: [{ delta: { tool_calls: [call, { ...call, index: 1 }] } }] },
          { usage: { prompt_tokens: 30, completion_tokens: 10 } },
        ]);
      };
      const { worker } = makeWorker(fetchImpl);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Dup" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "dup-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай задачу один раз" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");
      assert.equal(ctx.store.listTasks(owner.tenantId, owner.id).length, 1, "duplicate tool_call_id must not create a second task");
      const finished = ctx.store.listEvents(turn.id, 0).filter((event) => event.type === "tool.finished");
      assert.equal(finished.length, 2);
      assert.equal(finished[0]?.payload.replayed, undefined);
      assert.equal(finished[1]?.payload.replayed, true);
      const started = ctx.store.listEvents(turn.id, 0).filter((event) => event.type === "tool.started");
      assert.equal(started.length, 1);
      assert.equal(ctx.store.countToolEffects(turn.id), 1);
    } finally {
      ctx.cleanup();
    }
  });

  it("marks a stale turn with executed tools as interrupted instead of replaying side-effects", async () => {
    const { ctx, owner, makeWorker } = workerSetup();
    try {
      let calls = 0;
      const fetchImpl: typeof fetch = async (_input, init) => {
        calls++;
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
        if ((body.messages ?? []).some((m) => m.role === "tool")) return sse([{ choices: [{ delta: { content: "Готово." } }] }]);
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, id: "call_crash_1", function: { name: "task_create", arguments: JSON.stringify({ title: "После краша" }) } }],
                },
              },
            ],
          },
        ]);
      };
      const { worker } = makeWorker(fetchImpl);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Crash" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "crash-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай задачу после краша" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.listTasks(owner.tenantId, owner.id).length, 1);
      assert.equal(calls, 2, "call 1 produced the tool call, call 2 produced the final text");

      // Simulate a crash right after the tool batch: lease expired, turn still running.
      const db = (ctx.store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } } }).db;
      db.prepare("UPDATE turns SET status = 'running', lease_until = ?, error = NULL WHERE id = ?").run("2000-01-01T00:00:00.000Z", turn.id);
      await worker.tick();
      assert.equal(ctx.store.getTurn(turn.id)?.status, "interrupted");
      assert.equal(ctx.store.getTurn(turn.id)?.error, "interrupted_after_tool_effects");
      assert.equal(ctx.store.listTasks(owner.tenantId, owner.id).length, 1, "no duplicate task after restart");
      assert.equal(calls, 2, "provider is not paid again for the interrupted turn");
      const started = ctx.store.listEvents(turn.id, 0).filter((event) => event.type === "tool.started");
      assert.equal(started.length, 1);
    } finally {
      ctx.cleanup();
    }
  });

  it("keeps a long-running subagent job leased past the stale threshold", async () => {
    const { ctx, owner, makeWorker } = workerSetup();
    try {
      process.env.GRIHA_PROVIDER_TIMEOUT_MS = "150000";
      let leasesDuringRun: string[] = [];
      let jobId = "";
      const fetchImpl: typeof fetch = async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        const job = ctx.store.getJob(jobId);
        if (job?.leaseUntil) leasesDuringRun.push(job.leaseUntil);
        return sse([{ choices: [{ delta: { content: "ok" } }] }, { usage: { prompt_tokens: 5, completion_tokens: 2 } }]);
      };
      const { worker } = makeWorker(fetchImpl);
      const job = ctx.store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "subagent", input: { prompt: "Долгий" } });
      jobId = job.id;
      assert.equal(await worker.tick(), true);
      const finished = ctx.store.getJob(job.id)!;
      assert.equal(finished.status, "completed");
      assert.equal(leasesDuringRun.length, 1);
      const leaseAtRun = Date.parse(leasesDuringRun[0]!);
      assert.ok(leaseAtRun > Date.now() + 60_000, "job lease must cover provider timeout + 30s");

      // Direct heartbeat extends an about-to-expire lease so requeueStaleJobs skips it.
      const job2 = ctx.store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "subagent", input: { prompt: "Ещё" } });
      const claimed = ctx.store.claimNextJob("worker-x", 1000);
      assert.equal(claimed?.id, job2.id);
      ctx.store.heartbeatJob(job2.id, "worker-x", 120_000);
      assert.equal(ctx.store.requeueStaleJobs(), 0);
      assert.equal(ctx.store.getJob(job2.id)?.status, "running");
    } finally {
      ctx.cleanup();
    }
  });
});

describe("stream batching and worker concurrency (R-15)", () => {
  it("batches 300 delta chunks into a handful of events and avoids per-chunk turn reads", async () => {
    const { ctx, owner, makeWorker } = workerSetup();
    try {
      const chunks = Array.from({ length: 300 }, (_, i) => `w${i} `);
      const fetchImpl: typeof fetch = async () =>
        sse([
          ...chunks.map((text) => ({ choices: [{ delta: { content: text } }] })),
          { usage: { prompt_tokens: 40, completion_tokens: 300 } },
        ]);
      const { worker } = makeWorker(fetchImpl);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Batch" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "batch-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Расскажи подробно" });

      const originalGetTurn = ctx.store.getTurn.bind(ctx.store);
      let getTurnCalls = 0;
      (ctx.store as unknown as { getTurn: typeof ctx.store.getTurn }).getTurn = (id: string) => {
        getTurnCalls++;
        return originalGetTurn(id);
      };
      const started = Date.now();
      assert.equal(await worker.tick(), true);
      const elapsed = Date.now() - started;
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");
      const deltas = ctx.store.listEvents(turn.id, 0).filter((event) => event.type === "message.delta");
      assert.ok(deltas.length <= 10, `expected <= 10 batched delta events, got ${deltas.length}`);
      const joined = deltas.map((event) => String(event.payload.text ?? "")).join("");
      assert.equal(joined, chunks.join(""), "batched deltas must preserve the full text");
      assert.ok(getTurnCalls <= 10, `expected <= 10 turn reads for 300 chunks (not one per chunk), got ${getTurnCalls}`);
      assert.ok(elapsed < 2000, `stream processing must stay fast, took ${elapsed}ms`);
    } finally {
      ctx.cleanup();
    }
  });

  it("runs two queued turns concurrently in one tick", async () => {
    const { ctx, owner, makeWorker } = workerSetup();
    try {
      let inFlight = 0;
      let maxInFlight = 0;
      const fetchImpl: typeof fetch = async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 40));
        inFlight--;
        return sse([{ choices: [{ delta: { content: "Ок." } }] }, { usage: { prompt_tokens: 10, completion_tokens: 3 } }]);
      };
      const { worker } = makeWorker(fetchImpl);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Parallel" });
      const turnA = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "par-a" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turnA.id, role: "user", content: "Первый вопрос" });
      const turnB = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "par-b" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turnB.id, role: "user", content: "Второй вопрос" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turnA.id)?.status, "completed");
      assert.equal(ctx.store.getTurn(turnB.id)?.status, "completed");
      assert.ok(maxInFlight >= 2, `second turn must start before the first finishes (maxInFlight=${maxInFlight})`);
    } finally {
      ctx.cleanup();
    }
  });
});
