import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { createAppWithRuntime } from "./index.js";
import type { SecretaryRuntime } from "./app/index.js";
import { BrowserService } from "./app/browser/browser-service.js";
import { createKernelStoreAdapters } from "@griha/secretary-data";
import { ArtifactStore, BudgetService } from "@griha/agent-kernel";
import { BrowserPolicyError, BrowserWorker, type BrowserActor, type BrowserDriver } from "@griha/browser-worker";

const OWNER = "777000999";
const MASTER = Buffer.alloc(32, 9);
const NOW = new Date("2026-12-26T12:00:00.000Z");

let home = "";
let app: Hono;
let runtime: SecretaryRuntime;
let ownerCookie = "";
let providerCalls = 0;

function cookieFrom(res: Response): string {
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function request(pathname: string, init: RequestInit = {}, cookie = ownerCookie): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Cookie: cookie,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
    },
  });
}

async function json<T>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`invalid_json:${res.status}:${text.slice(0, 300)}`);
  }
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

const fakeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.endsWith("/models")) {
    return new Response(JSON.stringify({ data: [{ id: "deepseek-chat" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  providerCalls += 1;
  const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string; content?: unknown }> };
  const messages = body.messages ?? [];
  const hasToolResult = messages.some((message) => message.role === "tool");
  const lastUser = [...messages].reverse().find((message) => message.role === "user")?.content;
  const lastText = typeof lastUser === "string" ? lastUser : JSON.stringify(lastUser ?? "");
  if (lastText.includes("создай задачу all-on") && !hasToolResult) {
    return sse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_all_on_task",
                  function: { name: "task_create", arguments: JSON.stringify({ title: "All-on задача" }) },
                },
              ],
            },
          },
        ],
      },
      { usage: { prompt_tokens: 42, completion_tokens: 8 } },
    ]);
  }
  return sse([
    { choices: [{ delta: { content: "All-on ответ от Гриши" } }] },
    { usage: { prompt_tokens: 40, completion_tokens: 10 } },
  ]);
};

async function tick(): Promise<boolean> {
  const res = await request("/api/app/dev/tick", { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  return (await json<{ processed: boolean }>(res)).processed;
}

async function waitForAssistant(conversationId: string, needle: string): Promise<{ role: string; content: string }> {
  for (let i = 0; i < 8; i += 1) {
    await tick();
    const res = await request(`/api/app/chat/${conversationId}/messages`);
    assert.equal(res.status, 200);
    const body = await json<{ messages: Array<{ role: string; content: string }> }>(res);
    const assistant = body.messages.find((message) => message.role === "assistant" && message.content.includes(needle));
    if (assistant) return assistant;
  }
  throw new Error(`assistant_reply_not_found:${needle}`);
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-all-on-"));
  process.env.GRISH_AI_HOME = home;
  process.env.GRIHA_KERNEL_MODE = "enforce";
  process.env.GRIHA_TOOL_REGISTRY_MODE = "canonical";
  process.env.GRIHA_RUN_GRAPH_MODE = "enforce";
  process.env.GRIHA_MEMORY_V2_MODE = "enforce";
  process.env.GRIHA_SUBAGENT_KERNEL_MODE = "canonical";
  process.env.GRIHA_BROWSER_WORKER = "enforce";
  process.env.GRIHA_ACTION_CENTER = "1";
  process.env.GRIHA_BROWSER_ALLOWED_DOMAINS = "example.com";
  const created = createAppWithRuntime({
    apiKey: "test-key",
    secretary: {
      fetchImpl: fakeFetch,
      transcribe: async () => "напомни завтра",
      config: {
        enabled: true,
        devMode: true,
        ownerTelegramId: OWNER,
        masterKey: MASTER,
        voiceDir: path.join(home, "voice"),
        attachmentsDir: path.join(home, "attachments"),
      },
    },
  });
  assert.ok(created.secretaryRuntime);
  app = created.app;
  runtime = created.secretaryRuntime;
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  ownerCookie = cookieFrom(login);

  const provider = await request("/api/app/providers", {
    method: "POST",
    body: JSON.stringify({
      kind: "deepseek",
      label: "All-on fake provider",
      baseUrl: "https://api.deepseek.com",
      models: { main: "deepseek-chat", fast: "deepseek-chat" },
      apiKey: "sk-all-on-test",
    }),
  });
  assert.equal(provider.status, 200);
  const providerBody = await json<{ provider: { id: string } }>(provider);
  const activate = await request(`/api/app/providers/${providerBody.provider.id}/activate`, { method: "POST", body: "{}" });
  assert.equal(activate.status, 200);
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  delete process.env.GRIHA_KERNEL_MODE;
  delete process.env.GRIHA_TOOL_REGISTRY_MODE;
  delete process.env.GRIHA_RUN_GRAPH_MODE;
  delete process.env.GRIHA_MEMORY_V2_MODE;
  delete process.env.GRIHA_SUBAGENT_KERNEL_MODE;
  delete process.env.GRIHA_BROWSER_WORKER;
  delete process.env.GRIHA_ACTION_CENTER;
  delete process.env.GRIHA_BROWSER_ALLOWED_DOMAINS;
  runtime?.store.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("all-on acceptance: every kernel flag enabled at once", () => {
  it("boots with all flags on and exposes the real feature state in /meta", async () => {
    const meta = await app.request("/api/app/meta");
    assert.equal(meta.status, 200);
    const body = await json<{ features: Record<string, unknown>; ok: boolean }>(meta);
    assert.equal(body.ok, true);
    assert.equal(body.features.actionCenter, true);
    assert.equal(body.features.agentKernel, true);
    assert.equal(body.features.kernelMode, "enforce");
    assert.equal(body.features.toolRegistryMode, "canonical");
    assert.equal(body.features.runGraphMode, "enforce");
    assert.equal(body.features.memoryV2Mode, "enforce");
    assert.equal(body.features.subagentKernelMode, "canonical");
    assert.equal(body.features.browserWorker, "enforce");
    const health = runtime.store.healthCheck();
    assert.equal(health.ok, true);
    assert.equal(runtime.kernel.registry.resolve("browser_read").ok, true);
  });

  it("runs a normal chat turn with the provider and deduplicates a repeated request", async () => {
    const convRes = await request("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "All-on chat" }) });
    assert.equal(convRes.status, 200);
    const conv = await json<{ conversation: { id: string } }>(convRes);
    const key = "all-on-chat-1";
    const send = await request(`/api/app/chat/${conv.conversation.id}/messages`, {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: JSON.stringify({ text: "Привет, Гриша", mode: "chat" }),
    });
    assert.equal(send.status, 202);
    const sendBody = await json<{ turnId: string; idempotent: boolean }>(send);
    const repeated = await request(`/api/app/chat/${conv.conversation.id}/messages`, {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: JSON.stringify({ text: "Привет, Гриша", mode: "chat" }),
    });
    assert.equal(repeated.status, 202);
    const repeatedBody = await json<{ turnId: string; idempotent: boolean }>(repeated);
    assert.equal(repeatedBody.turnId, sendBody.turnId);
    assert.equal(repeatedBody.idempotent, true);
    const assistant = await waitForAssistant(conv.conversation.id, "All-on ответ от Гриши");
    assert.match(assistant.content, /All-on ответ от Гриши/);
    const messages = await request(`/api/app/chat/${conv.conversation.id}/messages`);
    const messageBody = await json<{ messages: Array<{ role: string; content: string }> }>(messages);
    assert.equal(messageBody.messages.filter((message) => message.role === "assistant" && message.content.includes("All-on ответ от Гриши")).length, 1);
  });

  it("executes a real tool turn through the canonical registry and persists the task", async () => {
    const convRes = await request("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "All-on tool" }) });
    assert.equal(convRes.status, 200);
    const conv = await json<{ conversation: { id: string } }>(convRes);
    const send = await request(`/api/app/chat/${conv.conversation.id}/messages`, {
      method: "POST",
      headers: { "Idempotency-Key": "all-on-tool-1" },
      body: JSON.stringify({ text: "создай задачу all-on", mode: "agent" }),
    });
    assert.equal(send.status, 202);
    await waitForAssistant(conv.conversation.id, "All-on ответ от Гриши");
    const tasks = await request("/api/app/tasks");
    assert.equal(tasks.status, 200);
    const taskBody = await json<{ tasks: Array<{ title: string }> }>(tasks);
    assert.equal(taskBody.tasks.filter((task) => task.title === "All-on задача").length, 1);
    await tick();
    const after = await request("/api/app/tasks");
    const afterBody = await json<{ tasks: Array<{ title: string }> }>(after);
    assert.equal(afterBody.tasks.filter((task) => task.title === "All-on задача").length, 1);
  });

  it("keeps memory scoped for the API and for Memory 2.0", async () => {
    const add = await request("/api/app/memory", { method: "POST", body: JSON.stringify({ text: "Предпочитаю краткие all-on ответы", kind: "preference" }) });
    assert.equal(add.status, 200);
    const owner = runtime.store.getUserByTelegramId(OWNER)!;
    const other = runtime.store.createUser({ tenantId: owner.tenantId, telegramId: "777001999", displayName: "Other User", role: "employee" });
    const otherCookie = `griha_app_session=${runtime.store.createSession(other.id).token}`;
    const ownList = await request("/api/app/memory?query=краткие");
    assert.equal(ownList.status, 200);
    const ownBody = await json<{ items: Array<{ text: string }> }>(ownList);
    assert.ok(ownBody.items.some((item) => item.text.includes("краткие all-on ответы")));
    const foreign = await request("/api/app/memory?query=краткие", {}, otherCookie);
    assert.equal(foreign.status, 200);
    const foreignBody = await json<{ items: Array<{ text: string }> }>(foreign);
    assert.equal(foreignBody.items.some((item) => item.text.includes("краткие all-on ответы")), false);

    const stored = await runtime.kernel.memory.propose({ tenantId: owner.tenantId, userId: owner.id, scope: "user", kind: "preference", content: "kernel all-on secret", source: "user", confidence: 1 });
    assert.equal(stored.status, "active");
    const ownRecall = await runtime.kernel.memory.recall({ tenantId: owner.tenantId, userId: owner.id, query: "kernel all-on secret" });
    assert.equal(ownRecall.records.some((record) => record.content === "kernel all-on secret"), true);
    const otherRecall = await runtime.kernel.memory.recall({ tenantId: owner.tenantId, userId: other.id, query: "kernel all-on secret" });
    assert.equal(otherRecall.records.length, 0);
  });

  it("executes a durable run, pauses/resumes it and shows it in Action Center", async () => {
    const create = await request("/api/app/runs", {
      method: "POST",
      body: JSON.stringify({ workflowName: "all-on run", nodes: [{ id: "list", kind: "tool", toolName: "task_list", input: {} }] }),
    });
    assert.equal(create.status, 201);
    const created = await json<{ run: { runId: string; status: string } }>(create);
    assert.equal(created.run.status, "queued");
    const pause = await request(`/api/app/runs/${created.run.runId}/pause`, { method: "POST" });
    assert.equal(pause.status, 200);
    await tick();
    const pausedRes = await request(`/api/app/runs/${created.run.runId}`);
    const paused = await json<{ run: { status: string } }>(pausedRes);
    assert.equal(paused.run.status, "paused");
    const resume = await request(`/api/app/runs/${created.run.runId}/resume`, { method: "POST" });
    assert.equal(resume.status, 200);
    for (let i = 0; i < 5; i += 1) await tick();
    const doneRes = await request(`/api/app/runs/${created.run.runId}`);
    const done = await json<{ run: { status: string }; nodes: Array<{ status: string }> }>(doneRes);
    assert.equal(done.run.status, "succeeded");
    assert.equal(done.nodes.every((node) => node.status === "succeeded"), true);
    const center = await request("/api/app/action-center");
    assert.equal(center.status, 200);
    const centerBody = await json<{ items: Array<{ type: string; id: string }> }>(center);
    assert.ok(centerBody.items.some((item) => item.type === "run" && item.id === created.run.runId));
  });

  it("creates and decides a canonical approval through the visible API", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER)!;
    const approval = await runtime.kernel.approvals.request({
      tenantId: owner.tenantId,
      runId: "all-on-approval",
      nodeId: "approve",
      planHash: "all-on-plan",
      action: "task_create",
      args: { title: "Approved task" },
      actorId: owner.id,
      reason: "all-on approval check",
    });
    const list = await request("/api/app/approvals?status=pending");
    assert.equal(list.status, 200);
    const listBody = await json<{ approvals: Array<{ id: string; status: string }> }>(list);
    assert.ok(listBody.approvals.some((item) => item.id === approval.approvalId));
    const decide = await request(`/api/app/approvals/${approval.approvalId}/decide`, { method: "POST", body: JSON.stringify({ decision: "approve" }) });
    assert.equal(decide.status, 200);
    const decided = await json<{ approval: { status: string } }>(decide);
    assert.equal(decided.approval.status, "approved");
    const again = await request(`/api/app/approvals/${approval.approvalId}/decide`, { method: "POST", body: JSON.stringify({ decision: "approve" }) });
    assert.equal(again.status, 409);
  });

  it("runs a subagent job and reports it completed with all flags on", async () => {
    const job = await request("/api/app/jobs", { method: "POST", body: JSON.stringify({ kind: "subagent", input: { prompt: "Кратко ответь" } }) });
    assert.equal(job.status, 200);
    const jobBody = await json<{ job: { id: string } }>(job);
    for (let i = 0; i < 8; i += 1) {
      await tick();
      const jobs = await request("/api/app/jobs");
      const body = await json<{ jobs: Array<{ id: string; status: string }> }>(jobs);
      const current = body.jobs.find((item) => item.id === jobBody.job.id);
      if (current?.status === "completed") return;
      if (current?.status === "failed") throw new Error("subagent job failed");
    }
    throw new Error("subagent job did not complete");
  });

  it("keeps the SQLite budget atomic and cumulative", async () => {
    const adapters = createKernelStoreAdapters(runtime.store);
    const budgets = new BudgetService({ persistence: adapters.budgets, now: () => NOW, limits: { maxUnitsPerDay: 1 } });
    const tenantId = "all-on-budget-tenant";
    const first = await budgets.reserve({ runId: "all-on-budget-1", tenantId, userId: "u1", units: 1 });
    assert.equal(first.allowed, true);
    if (!first.allowed) return;
    const second = await budgets.reserve({ runId: "all-on-budget-2", tenantId, userId: "u1", units: 1 });
    assert.equal(second.allowed, false);
    await budgets.settle(first.reservation.reservationId, { units: 1, amountUsd: 0 });
    const third = await budgets.reserve({ runId: "all-on-budget-3", tenantId, userId: "u1", units: 1 });
    assert.equal(third.allowed, false);
  });

  it("enforces browser policy, approval and screenshot redaction in the browser service", async () => {
    const actorScopes: BrowserActor = { tenantId: "all-on-browser-tenant", userId: "u1", scopes: ["browser:read", "browser:write"] };
    const log: string[] = [];
    const driver: BrowserDriver = {
      async goto(url) { log.push(`goto:${url}`); },
      async readText() { return "All-on browser text"; },
      async screenshot() { return Buffer.from("png"); },
      async click(selector) { log.push(`click:${selector}`); },
      async fill(selector) { log.push(`fill:${selector}`); },
      async download(name) { return { name, size: 4, content: Buffer.from("data") }; },
      async close() { log.push("close"); },
    };
    const artifacts = new ArtifactStore({ now: () => NOW });
    const service = new BrowserService({
      artifacts,
      mode: "enforce",
      driverFactory: async () => driver,
      allowedDomains: ["example.com"],
      redactScreenshotHook: async (png) => Buffer.concat([Buffer.from("masked:"), png]),
    });
    const read = await service.read({ tenantId: actorScopes.tenantId, userId: actorScopes.userId, channel: "pwa", role: "owner", scopes: ["*"], timezone: "UTC", traceId: "browser-1" }, { url: "https://example.com/" });
    assert.equal(read.text, "All-on browser text");
    assert.ok(read.artifactRef.id);
    const screenshot = await service.screenshot({ tenantId: actorScopes.tenantId, userId: actorScopes.userId, channel: "pwa", role: "owner", scopes: ["*"], timezone: "UTC", traceId: "browser-2" }, { url: "https://example.com/" });
    assert.equal(screenshot.redacted, true);
    const session = await service.open({ tenantId: actorScopes.tenantId, userId: actorScopes.userId, channel: "pwa", role: "owner", scopes: ["*"], timezone: "UTC", traceId: "browser-3" });
    await assert.rejects(() => service.mutate({ tenantId: actorScopes.tenantId, userId: actorScopes.userId, channel: "pwa", role: "owner", scopes: ["*"], timezone: "UTC", traceId: "browser-4" }, { sessionId: session, kind: "click", selector: "#submit" }), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_mutation_approval_required");
    const mutated = await service.mutate({ tenantId: actorScopes.tenantId, userId: actorScopes.userId, channel: "pwa", role: "owner", scopes: ["*"], timezone: "UTC", traceId: "browser-5" }, { sessionId: session, kind: "click", selector: "#submit", approval: { approved: true, approvalId: "apr-all-on" } });
    assert.equal(mutated.ok, true);
    await assert.rejects(() => service.read({ tenantId: actorScopes.tenantId, userId: actorScopes.userId, channel: "pwa", role: "owner", scopes: ["*"], timezone: "UTC", traceId: "browser-6" }, { url: "https://blocked.test/" }), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_domain_denied");
    await service.close({ tenantId: actorScopes.tenantId, userId: actorScopes.userId, channel: "pwa", role: "owner", scopes: ["*"], timezone: "UTC", traceId: "browser-7" }, session);
  });

  it("keeps a no-redaction browser worker fail-closed", async () => {
    const artifacts = new ArtifactStore({ now: () => NOW });
    const worker = new BrowserWorker({
      artifacts,
      policy: { allowedDomains: ["example.com"], redactScreenshots: true },
      driverFactory: async (): Promise<BrowserDriver> => ({
        async goto() {},
        async readText() { return "x"; },
        async screenshot() { return Buffer.from("png"); },
        async click() {},
        async fill() {},
        async download(name) { return { name, size: 0, content: Buffer.alloc(0) }; },
        async close() {},
      }),
      now: () => NOW,
    });
    const actor: BrowserActor = { tenantId: "t", userId: "u", scopes: ["browser:read"] };
    const session = await worker.open(actor);
    await assert.rejects(() => worker.screenshot(actor, session), (error: unknown) => error instanceof BrowserPolicyError && error.code === "browser_screenshot_redaction_unavailable");
  });
});
