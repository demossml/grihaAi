import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER_TG = "777001234";

describe("working chat traces", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let employeeCookie = "";
  let ownerId = "";
  let employeeId = "";
  let otherTenantId = "";
  let runtimeNow = new Date();
  const traceDb = () => path.join(home, ".grish-ai", "traces.sqlite");

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-working-traces-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
      now: () => new Date(runtimeNow),
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 21), voiceDir: path.join(home, "voice") },
    });
    app = new Hono().route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const owner = store.getUserByTelegramId(OWNER_TG)!;
    ownerId = owner.id;
    const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "777001235", displayName: "Emp", role: "employee" });
    employeeId = employee.id;
    employeeCookie = `griha_app_session=${store.createSession(employee.id).token}`;
    const other = store.createUser({ tenantId: "tenant-other", telegramId: "777001236", displayName: "Other", role: "owner" });
    otherTenantId = other.id;
    store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "telegram", chatId: "chat-1", title: "Family", kind: "group" });
    store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "telegram", chatId: "chat-2", title: "Work", kind: "group" });

    fs.mkdirSync(path.dirname(traceDb()), { recursive: true });
    const db = new Database(traceDb());
    db.exec(`
      CREATE TABLE agent_traces (
        trace_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        agent_version TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        user_id TEXT,
        chat_id TEXT,
        thread_id TEXT,
        task_type TEXT,
        steps_json TEXT NOT NULL,
        final_json TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        primary_failure_json TEXT,
        failure_chain_json TEXT,
        created_at TEXT NOT NULL
      );
    `);
    const insert = db.prepare(`INSERT INTO agent_traces (
      trace_id, session_id, agent_version, status, started_at, finished_at,
      user_id, chat_id, thread_id, task_type, steps_json, final_json,
      retry_count, primary_failure_json, failure_chain_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const step = (id: string, type: string) => ({
      stepId: `${id}.1`, sequence: 1, type, startedAt: "2026-12-24T10:00:00.000Z", status: "success",
    });
    insert.run(
      "trace-owner-1", "tg:group:chat-1", "1.0.0", "success", "2026-12-24T10:00:00.000Z", "2026-12-24T10:00:02.000Z",
      ownerId, "chat-1", "thread-1", "text",
      JSON.stringify([step("trace-owner-1", "input"), step("trace-owner-1", "final")]),
      JSON.stringify({ success: true, responseLength: 12, taskOutcome: "completed" }),
      0, null, null, "2026-12-24T10:00:02.000Z",
    );
    insert.run(
      "trace-owner-2", "tg:group:chat-1", "1.0.0", "failed", "2026-12-24T10:05:00.000Z", "2026-12-24T10:05:03.000Z",
      ownerId, "chat-1", "thread-1", "text",
      JSON.stringify([step("trace-owner-2", "input")]),
      JSON.stringify({ success: false, errorCode: "prompt_error" }),
      1, null, null, "2026-12-24T10:05:03.000Z",
    );
    insert.run(
      "trace-owner-3", "tg:group:chat-2", "1.0.0", "success", "2026-12-24T09:00:00.000Z", "2026-12-24T09:00:01.000Z",
      ownerId, "chat-2", null, "text", JSON.stringify([step("trace-owner-3", "input")]),
      JSON.stringify({ success: true }), 0, null, null, "2026-12-24T09:00:01.000Z",
    );
    insert.run(
      "trace-employee-1", "tg:group:chat-1", "1.0.0", "success", "2026-12-24T08:00:00.000Z", "2026-12-24T08:00:01.000Z",
      employeeId, "chat-1", null, "text", JSON.stringify([step("trace-employee-1", "input")]),
      JSON.stringify({ success: true }), 0, null, null, "2026-12-24T08:00:01.000Z",
    );
    insert.run(
      "trace-other-1", "tg:group:chat-1", "1.0.0", "success", "2026-12-24T07:00:00.000Z", "2026-12-24T07:00:01.000Z",
      otherTenantId, "chat-1", null, "text", JSON.stringify([step("trace-other-1", "input")]),
      JSON.stringify({ success: true }), 0, null, null, "2026-12-24T07:00:01.000Z",
    );
    db.close();
  });

  after(() => {
    runtime.store.close();
    fs.rmSync(home, { recursive: true, force: true });
    delete process.env.GRISH_AI_HOME;
  });

  async function authed(pathname: string, cookie = ownerCookie, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, { ...init, headers: { Cookie: cookie, ...(init.headers ?? {}) } });
  }

  it("lists real traces for working chats and isolates tenants", async () => {
    const res = await authed("/api/app/observability/traces");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { traces: Array<{ traceId: string; chatId?: string; stepCount: number }> };
    assert.deepEqual(body.traces.map((trace) => trace.traceId).sort(), ["trace-employee-1", "trace-owner-1", "trace-owner-2", "trace-owner-3"]);
    assert.equal(body.traces.find((trace) => trace.traceId === "trace-owner-1")?.stepCount, 2);

    const filtered = (await (await authed("/api/app/observability/traces?chatId=chat-1&limit=2")).json()) as {
      traces: Array<{ traceId: string; chatId?: string }>;
    };
    assert.equal(filtered.traces.length, 2);
    assert.ok(filtered.traces.every((trace) => trace.chatId === "chat-1"));

    const other = await authed(`/api/app/observability/traces?userId=${otherTenantId}`);
    assert.equal(other.status, 403);
  });

  it("returns full trace details and enforces owner/employee access", async () => {
    const detail = await authed("/api/app/observability/traces/trace-owner-1");
    assert.equal(detail.status, 200);
    const body = (await detail.json()) as { trace: { traceId: string; steps: unknown[]; final: { taskOutcome: string } } };
    assert.equal(body.trace.traceId, "trace-owner-1");
    assert.equal(body.trace.steps.length, 2);
    assert.equal(body.trace.final.taskOutcome, "completed");

    const missing = await authed("/api/app/observability/traces/missing");
    assert.equal(missing.status, 404);

    const employeeOwn = await authed("/api/app/observability/traces", employeeCookie);
    assert.equal(employeeOwn.status, 200);
    const employeeBody = (await employeeOwn.json()) as { traces: Array<{ traceId: string }> };
    assert.deepEqual(employeeBody.traces.map((trace) => trace.traceId), ["trace-employee-1"]);

    const employeeOther = await authed("/api/app/observability/traces/trace-owner-1", employeeCookie);
    assert.equal(employeeOther.status, 403);

    const employeeQuery = await authed(`/api/app/observability/traces?userId=${ownerId}`, employeeCookie);
    assert.equal(employeeQuery.status, 403);
  });

  it("exports feedback candidates with turn context and enforces scope", async () => {
    const owner = store.getUser(ownerId)!;
    const feedbackConv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Feedback" });
    const turn = store.createTurn({
      conversationId: feedbackConv.id,
      userId: owner.id,
      tenantId: owner.tenantId,
      channel: "pwa",
      idempotencyKey: "feedback-export-1",
    }).turn;
    store.appendMessage({ conversationId: feedbackConv.id, turnId: turn.id, role: "user", authorId: owner.id, content: "Сделай отчёт" });
    store.appendMessage({ conversationId: feedbackConv.id, turnId: turn.id, role: "assistant", content: "Отчёт готов" });
    const feedbackRes = await authed(`/api/app/chat/turns/${turn.id}/feedback`, ownerCookie, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: -1, note: "Неверные цифры" }),
    });
    assert.equal(feedbackRes.status, 200);

    const exported = await authed("/api/app/observability/feedback/export?rating=-1", ownerCookie);
    assert.equal(exported.status, 200);
    const exportedBody = (await exported.json()) as {
      dataset: { items: Array<{ turnId: string; traceId?: string; rating: number; note?: string; userMessage?: string; assistantMessage?: string }> };
    };
    const item = exportedBody.dataset.items.find((entry) => entry.turnId === turn.id);
    assert.ok(item);
    assert.equal(item.rating, -1);
    assert.equal(item.note, "Неверные цифры");
    assert.equal(item.userMessage, "Сделай отчёт");
    assert.equal(item.assistantMessage, "Отчёт готов");
    assert.equal(item.traceId, `pwa:${turn.id}`);

    const ownFeedback = await authed(`/api/app/chat/feedback?turnIds=${encodeURIComponent(turn.id)},missing`);
    assert.equal(ownFeedback.status, 200);
    const ownFeedbackBody = (await ownFeedback.json()) as { feedback: Record<string, { rating: number; note?: string }> };
    assert.equal(ownFeedbackBody.feedback[turn.id]?.rating, -1);
    assert.equal(ownFeedbackBody.feedback[turn.id]?.note, "Неверные цифры");
    assert.equal(ownFeedbackBody.feedback.missing, undefined);
    const employeeFeedback = await authed(`/api/app/chat/feedback?turnIds=${encodeURIComponent(turn.id)}`, employeeCookie);
    assert.equal(employeeFeedback.status, 200);
    const employeeFeedbackBody = (await employeeFeedback.json()) as { feedback: Record<string, { rating: number }> };
    assert.equal(employeeFeedbackBody.feedback[turn.id], undefined);

    const forbidden = await authed(`/api/app/observability/feedback/export?userId=${ownerId}`, employeeCookie);
    assert.equal(forbidden.status, 403);
    const invalid = await authed("/api/app/observability/feedback/export?rating=2", ownerCookie);
    assert.equal(invalid.status, 400);

    const candidatesPath = path.join(home, "eval-candidates.json");
    process.env.GRIHA_FEEDBACK_CANDIDATES = "1";
    process.env.GRIHA_FEEDBACK_CANDIDATES_PATH = candidatesPath;
    try {
      await runtime.worker.tick();
    } finally {
      delete process.env.GRIHA_FEEDBACK_CANDIDATES;
      delete process.env.GRIHA_FEEDBACK_CANDIDATES_PATH;
    }
    assert.equal(fs.existsSync(candidatesPath), true, "worker must export feedback candidates");
    const candidatesBody = JSON.parse(fs.readFileSync(candidatesPath, "utf8")) as {
      source: string;
      items: Array<{ turnId: string; approved: boolean; scenario?: { id: string } }>;
    };
    assert.equal(candidatesBody.source, "turn_feedback");
    const candidate = candidatesBody.items.find((entry) => entry.turnId === turn.id);
    assert.ok(candidate);
    assert.equal(candidate.approved, false);
    assert.match(candidate.scenario?.id ?? "", /^feedback-\d+$/);
  });

  it("exports feedback candidates per tenant without mixing tenants", async () => {
    const secondOwner = store.registerTenantOwner("777001299", "Second tenant");
    const conv = store.createConversation({ tenantId: secondOwner.tenantId, userId: secondOwner.id, channel: "pwa", title: "Second tenant chat" });
    const turn = store.createTurn({
      conversationId: conv.id,
      userId: secondOwner.id,
      tenantId: secondOwner.tenantId,
      channel: "pwa",
      idempotencyKey: "feedback-export-tenant2",
    }).turn;
    store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", authorId: secondOwner.id, content: "Second tenant question" });
    store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "assistant", content: "Second tenant answer" });
    store.recordTurnFeedback({ tenantId: secondOwner.tenantId, userId: secondOwner.id, turnId: turn.id, rating: 1, note: "ok" });

    const dir = path.join(home, ".grish-ai", "evals", "feedback-candidates");
    delete process.env.GRIHA_FEEDBACK_CANDIDATES_PATH;
    delete process.env.GRIHA_FEEDBACK_CANDIDATES_TENANT_ID;
    process.env.GRIHA_FEEDBACK_CANDIDATES = "1";
    process.env.GRIHA_FEEDBACK_CANDIDATES_INTERVAL_MS = "1000";
    const previousRuntimeNow = runtimeNow;
    runtimeNow = new Date(previousRuntimeNow.getTime() + 60_000);
    try {
      await runtime.worker.tick();
    } finally {
      runtimeNow = previousRuntimeNow;
      delete process.env.GRIHA_FEEDBACK_CANDIDATES;
      delete process.env.GRIHA_FEEDBACK_CANDIDATES_INTERVAL_MS;
    }
    const owner = store.getUserByTelegramId(OWNER_TG)!;
    const ownerFile = path.join(dir, `${owner.tenantId}.json`);
    const secondFile = path.join(dir, `${secondOwner.tenantId}.json`);
    assert.equal(fs.existsSync(ownerFile), true, `missing ${ownerFile}`);
    assert.equal(fs.existsSync(secondFile), true, `missing ${secondFile}`);
    const ownerBody = JSON.parse(fs.readFileSync(ownerFile, "utf8")) as { tenantId: string; items: Array<{ tenantId: string; userMessage?: string }> };
    const secondBody = JSON.parse(fs.readFileSync(secondFile, "utf8")) as { tenantId: string; items: Array<{ tenantId: string; userMessage?: string }> };
    assert.equal(ownerBody.tenantId, owner.tenantId);
    assert.equal(secondBody.tenantId, secondOwner.tenantId);
    assert.ok(ownerBody.items.every((item) => item.tenantId === owner.tenantId));
    assert.ok(secondBody.items.every((item) => item.tenantId === secondOwner.tenantId));
    assert.equal(ownerBody.items.some((item) => item.userMessage === "Second tenant question"), false);
    assert.equal(secondBody.items.some((item) => item.userMessage === "Second tenant question"), true);
  });

  it("groups traces by working chat with conversation title and counts", async () => {
    const res = await authed("/api/app/observability/chats");
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      chats: Array<{ chatId?: string; title?: string; traceCount: number; lastTraceId: string }>;
    };
    const family = body.chats.find((chat) => chat.chatId === "chat-1");
    assert.equal(family?.title, "Family");
    assert.equal(family?.traceCount, 3);
    assert.equal(family?.lastTraceId, "trace-owner-2");
    const work = body.chats.find((chat) => chat.chatId === "chat-2");
    assert.equal(work?.title, "Work");
    assert.equal(work?.traceCount, 1);
  });

  it("writes PWA turns into traces.sqlite and exposes them in working chats", async () => {
    const owner = store.getUser(ownerId)!;
    const conversation = store.createConversation({
      tenantId: owner.tenantId,
      userId: owner.id,
      channel: "pwa",
      title: "PWA trace room",
    });
    const turn = store.createTurn({
      conversationId: conversation.id,
      userId: owner.id,
      tenantId: owner.tenantId,
      channel: "pwa",
      idempotencyKey: "pwa-trace-1",
      mode: "chat",
    }).turn;
    store.appendMessage({
      conversationId: conversation.id,
      turnId: turn.id,
      role: "user",
      authorId: owner.id,
      content: "Привет",
    });
    await runtime.worker.tick();
    const traceId = `pwa:${turn.id}`;

    const tracesRes = await authed("/api/app/observability/traces?limit=50");
    assert.equal(tracesRes.status, 200);
    const tracesBody = (await tracesRes.json()) as {
      traces: Array<{ traceId: string; chatId?: string; userId?: string; stepCount: number; status: string }>;
    };
    const trace = tracesBody.traces.find((item) => item.traceId === traceId);
    assert.ok(trace);
    assert.equal(trace.chatId, conversation.id);
    assert.equal(trace.userId, owner.id);
    assert.equal(trace.status, "success");
    assert.ok(trace.stepCount >= 2);

    const detailRes = await authed(`/api/app/observability/traces/${encodeURIComponent(traceId)}`);
    assert.equal(detailRes.status, 200);
    const detailBody = (await detailRes.json()) as {
      trace: { steps: Array<{ type: string; metadata?: Record<string, unknown> }>; final: { success: boolean; taskOutcome?: string } };
    };
    assert.equal(detailBody.trace.final.success, true);
    assert.equal(detailBody.trace.final.taskOutcome, "completed");
    assert.ok(detailBody.trace.steps.some((step) => step.type === "context"));
    assert.ok(detailBody.trace.steps.some((step) => step.type === "final"));
    assert.equal(JSON.stringify(detailBody.trace.steps).includes("Привет"), false, "trace metadata must not contain raw message text");

    const chatsRes = await authed("/api/app/observability/chats");
    const chatsBody = (await chatsRes.json()) as {
      chats: Array<{ conversationId?: string; title?: string; channel: string; traceCount: number }>;
    };
    const pwaChat = chatsBody.chats.find((chat) => chat.conversationId === conversation.id);
    assert.ok(pwaChat);
    assert.equal(pwaChat.title, "PWA trace room");
    assert.equal(pwaChat.channel, "pwa");
    assert.equal(pwaChat.traceCount, 1);
  });
});
