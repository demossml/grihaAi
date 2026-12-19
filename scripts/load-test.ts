/**
 * R-46: in-process load harness (no network, no production traffic).
 *
 * Usage: npx tsx scripts/load-test.ts [--out docs/audit/load-report-2026-12-19.json]
 *
 * Measures p50/p95 for the hot paths (message append/list, turn events, context build,
 * turn pipeline with a mock provider, 50 concurrent SSE subscribers, provider failure)
 * on seeded data: 1000 messages, 1000 memories, 100 tasks, 100 reminders.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "../apps/api/src/app/index.js";
import { resolveSecretaryConfig } from "../apps/api/src/app/config.js";
import { ProviderService } from "../apps/api/src/app/providers/service.js";
import { TurnWorker } from "../apps/api/src/app/turns/worker.js";
import { buildDialogueContext } from "../apps/api/src/app/turns/context-builder.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWNER_TG = "777000111";

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index]! * 100) / 100;
}

interface BenchResult {
  name: string;
  iterations: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

async function measure(name: string, iterations: number, fn: (i: number) => Promise<void> | void): Promise<BenchResult> {
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const started = performance.now();
    await fn(i);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  return { name, iterations, p50Ms: percentile(samples, 50), p95Ms: percentile(samples, 95), maxMs: percentile(samples, 100) };
}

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

async function main(): Promise<void> {
  const outIndex = process.argv.indexOf("--out");
  const outPath = outIndex > 0 && process.argv[outIndex + 1] ? path.resolve(process.argv[outIndex + 1]) : path.join(ROOT, "docs", "audit", "load-report-2026-12-19.json");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-load-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const results: BenchResult[] = [];
  try {
    const owner = store.ensureOwner(OWNER_TG, "Owner");
    const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Load" });
    // Seed: 1000 messages, 1000 memories, 100 tasks, 100 reminders.
    for (let i = 0; i < 1000; i++) {
      store.appendMessage({ conversationId: conv.id, role: i % 2 === 0 ? "user" : "assistant", authorId: i % 2 === 0 ? owner.id : undefined, content: `Сообщение номер ${i}: краткий текст про работу и планы на день` });
    }
    for (let i = 0; i < 1000; i++) {
      store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: `Факт ${i} про проекты и предпочтения пользователя` });
    }
    for (let i = 0; i < 100; i++) {
      store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: `Задача ${i}`, source: "chat" });
      store.createReminder({ tenantId: owner.tenantId, userId: owner.id, createdBy: owner.id, text: `Напоминание ${i}`, schedule: { kind: "once", at: "2030-01-01T00:00:00.000Z" }, nextRunAt: "2030-01-01T00:00:00.000Z" });
    }

    results.push(await measure("appendMessage", 200, (i) => {
      store.appendMessage({ conversationId: conv.id, role: "user", authorId: owner.id, content: `append ${i}` });
    }));
    results.push(await measure("listMessages(limit 60)", 200, () => {
      store.listMessages(conv.id, { limit: 60 });
    }));
    const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "load-events" }).turn;
    results.push(await measure("appendEvent", 300, (i) => {
      store.appendEvent(turn.id, "message.delta", { text: `chunk ${i}` });
    }));
    const lastSeq = store.listEvents(turn.id, 0).at(-1)?.seq ?? 0;
    results.push(await measure("listEvents(afterSeq)", 300, () => {
      store.listEvents(turn.id, lastSeq - 10);
    }));
    // Close the benchmark turn so it does not sit in the queue for later ticks.
    store.finishTurn(turn.id, "completed");
    results.push(await measure("buildDialogueContext (1000 memories)", 50, async (i) => {
      const t = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: `load-ctx-${i}` }).turn;
      buildDialogueContext({ store, turn: t, user: owner, userMessage: "Что ты знаешь про проекты и планы?" });
      store.finishTurn(t.id, "completed");
    }));

    // Turn pipeline with a mock provider (200 tokens per call).
    const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 131), voiceDir: path.join(home, "voice") });
    const fetchImpl: typeof fetch = async () => sse([{ choices: [{ delta: { content: "Mock-ответ для нагрузочного теста." } }] }, { usage: { prompt_tokens: 150, completion_tokens: 30 } }]);
    const providers = new ProviderService(store, config, fetchImpl);
    providers.create(owner, { kind: "deepseek", apiKey: "sk-load" });
    const worker = new TurnWorker(store, providers);
    results.push(await measure("turn pipeline (mock provider)", 20, async (i) => {
      const t = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: `load-turn-${i}` }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: t.id, role: "user", authorId: owner.id, content: "Привет" });
      await worker.tick();
    }));

    // 50 concurrent SSE subscribers on one turn; append an event and measure fan-out latency.
    const sseTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "load-sse" }).turn;
    store.appendEvent(sseTurn.id, "turn.queued", {});
    // Per-user connection limit is 5 by default; raise it for this in-process load run (read when routes are created).
    process.env.GRIHA_APP_MAX_SSE_PER_USER = "60";
    const runtime2 = createSecretaryRuntime({ store, config });
    const app2 = new Hono().route("/api/app", runtime2.routes);
    const login2 = await app2.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const cookie2 = (login2.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const subscribers = 50;
    const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
    const waiters: Array<Promise<string>> = [];
    const decoder = new TextDecoder();
    for (let i = 0; i < subscribers; i++) {
      const res = await app2.request(`/api/app/chat/turns/${sseTurn.id}/stream`, { headers: { Cookie: cookie2 } });
      if (res.status !== 200) throw new Error(`SSE subscriber ${i} failed: ${res.status}`);
      const reader = res.body!.getReader();
      readers.push(reader);
      waiters.push(
        (async () => {
          let buffer = "";
          const deadline = Date.now() + 5_000;
          while (Date.now() < deadline) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            if (buffer.includes("message.delta") && buffer.includes("fanout-marker")) return buffer;
          }
          return buffer;
        })(),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    const fanoutStarted = performance.now();
    store.appendEvent(sseTurn.id, "message.delta", { text: "fanout-marker" });
    const delivered = await Promise.all(waiters);
    const fanoutMs = Math.round((performance.now() - fanoutStarted) * 100) / 100;
    const received = delivered.filter((text) => text.includes("fanout-marker")).length;
    results.push({ name: `SSE fan-out to ${subscribers} subscribers`, iterations: subscribers, p50Ms: fanoutMs, p95Ms: fanoutMs, maxMs: fanoutMs });
    for (const reader of readers) await reader.cancel().catch(() => undefined);
    // The SSE fixture turn is only for fan-out; close it so the chaos worker claims the chaos turns.
    store.finishTurn(sseTurn.id, "completed");

    // Chaos: provider failure (503) — worker survives, turn fails quickly, next turn works.
    let failing = true;
    const chaosProviders = new ProviderService(store, config, async () => (failing ? new Response("down", { status: 503 }) : sse([{ choices: [{ delta: { content: "после сбоя" } }] }, { usage: { prompt_tokens: 10, completion_tokens: 3 } }])));
    chaosProviders.create(owner, { kind: "openai_compatible", baseUrl: "https://chaos.example", apiKey: "k" });
    const chaosWorker = new TurnWorker(store, chaosProviders);
    const chaosStarted = performance.now();
    const failingTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "chaos-1" }).turn;
    store.appendMessage({ conversationId: conv.id, turnId: failingTurn.id, role: "user", authorId: owner.id, content: "привет" });
    await chaosWorker.tick();
    const failingStatus = store.getTurn(failingTurn.id)?.status;
    failing = false;
    const recoveredTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "chaos-2" }).turn;
    store.appendMessage({ conversationId: conv.id, turnId: recoveredTurn.id, role: "user", authorId: owner.id, content: "привет" });
    await chaosWorker.tick();
    const chaosMs = Math.round((performance.now() - chaosStarted) * 100) / 100;

    const report = {
      generatedAt: new Date().toISOString(),
      environment: { node: process.version, platform: process.platform, cpus: os.cpus().length },
      dataset: { messages: 1000, memories: 1000, tasks: 100, reminders: 100 },
      benchmarks: results,
      sseFanout: { subscribers, received, latencyMs: fanoutMs },
      chaos: { providerFailureTurnStatus: failingStatus, recoveredTurnStatus: store.getTurn(recoveredTurn.id)?.status, durationMs: chaosMs },
      restore: { drill: "see scripts/restore-drill.ts (npx tsx scripts/restore-drill.ts)" },
    };
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log("benchmark                          iters    p50ms    p95ms    maxms");
    for (const r of results) {
      console.log(`${r.name.padEnd(34)} ${String(r.iterations).padStart(5)} ${String(r.p50Ms).padStart(8)} ${String(r.p95Ms).padStart(8)} ${String(r.maxMs).padStart(8)}`);
    }
    console.log(`sse fanout: ${received}/${subscribers} delivered in ${fanoutMs} ms`);
    console.log(`chaos: failing turn=${failingStatus}, recovered turn=${store.getTurn(recoveredTurn.id)?.status}`);
    console.log(`report: ${outPath}`);
    if (delivered.some((text) => !text.includes("fanout-marker"))) {
      console.error("sse fanout: not every subscriber received the event");
      process.exitCode = 1;
    }
  } finally {
    store.close();
    delete process.env.GRISH_AI_HOME;
    delete process.env.GRIHA_APP_MAX_SSE_PER_USER;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

void main();
