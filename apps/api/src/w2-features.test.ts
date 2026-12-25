import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 11);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";
let ownerId = "";

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Cookie: cookie,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
    },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w2-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const body = (await login.json()) as { user: { id: string } };
  ownerId = body.user.id;
});

after(() => {
  store?.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W2: checkpoints, event replay, plan/act, agent profiles", () => {
  it("creates shadow checkpoints, diffs and restores files and dialogue state", async () => {
    const workspaceDir = path.join(home, "workspace-a");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "file.txt"), "v1");
    const workspaceRes = await authed("/api/app/workspaces", { method: "POST", body: JSON.stringify({ name: "ws-a", path: workspaceDir }) });
    assert.equal(workspaceRes.status, 201);
    const workspaceId = ((await workspaceRes.json()) as { workspace: { id: string } }).workspace.id;

    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "checkpoint chat" });
    store.upsertDialogueState({ conversationId: conv.id, summary: "state-v1", summaryTokens: 2 });
    store.appendMessage({ conversationId: conv.id, role: "user", content: "first message", authorId: ownerId });

    const firstRes = await authed(`/api/app/workspaces/${workspaceId}/checkpoints`, { method: "POST", body: JSON.stringify({ conversationId: conv.id, label: "first" }) });
    assert.equal(firstRes.status, 201);
    const firstId = ((await firstRes.json()) as { checkpoint: { id: string } }).checkpoint.id;

    fs.writeFileSync(path.join(workspaceDir, "file.txt"), "v2");
    fs.writeFileSync(path.join(workspaceDir, "extra.txt"), "extra");
    store.appendMessage({ conversationId: conv.id, role: "assistant", content: "second message" });
    store.upsertDialogueState({ conversationId: conv.id, summary: "state-v2", summaryTokens: 2 });

    const secondRes = await authed(`/api/app/workspaces/${workspaceId}/checkpoints`, { method: "POST", body: JSON.stringify({ conversationId: conv.id, label: "second" }) });
    assert.equal(secondRes.status, 201);
    const secondId = ((await secondRes.json()) as { checkpoint: { id: string } }).checkpoint.id;

    const diffRes = await authed(`/api/app/workspaces/${workspaceId}/checkpoints/${secondId}/diff?against=${firstId}`);
    assert.equal(diffRes.status, 200);
    const diff = ((await diffRes.json()) as { diff: Array<{ path: string; status: string }> }).diff;
    assert.ok(diff.some((entry) => entry.path === "file.txt"));
    assert.ok(diff.some((entry) => entry.path === "extra.txt"));

    const restoreRes = await authed(`/api/app/workspaces/${workspaceId}/checkpoints/${firstId}/restore`, { method: "POST", body: JSON.stringify({ mode: "both", confirm: true }) });
    assert.equal(restoreRes.status, 200);
    const restoreBody = (await restoreRes.json()) as { restore: { files: number; taskRestored: boolean } };
    assert.equal(restoreBody.restore.taskRestored, true);
    assert.equal(fs.readFileSync(path.join(workspaceDir, "file.txt"), "utf8"), "v1");
    assert.equal(fs.existsSync(path.join(workspaceDir, "extra.txt")), false);
    assert.equal(store.getDialogueState(conv.id)?.summary, "state-v1");
    const messages = store.listMessages(conv.id, { limit: 50 });
    assert.ok(messages.some((message) => message.content === "first message"));
    const deletedSecond = store.db.prepare(`SELECT deleted_at FROM messages WHERE conversation_id = ? AND deleted_at IS NOT NULL LIMIT 1`).get(conv.id) as { deleted_at?: string } | undefined;
    assert.ok(deletedSecond?.deleted_at);
  });

  it("serves durable replay events with a cursor", async () => {
    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "events chat" });
    store.appendMessage({ conversationId: conv.id, role: "user", content: "event message", authorId: ownerId });
    const res = await authed(`/api/app/sync/events/${conv.id}?afterSeq=0&limit=50`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { events: Array<{ seq: number; durable: boolean }>; cursor: { seq: number; eventLogId: string } };
    assert.equal(body.cursor.eventLogId, conv.id);
    assert.ok(body.events.length >= 1);
    assert.ok(body.events.every((event) => event.durable === true && event.seq > 0));
  });

  it("creates custom agent profiles, plan/act turns and enforces approved plans", async () => {
    const profileRes = await authed("/api/app/agent-profiles", {
      method: "POST",
      body: JSON.stringify({ name: "analyst", instructions: "Отвечай структурно и проверяй числа.", allowedTools: ["task_list", "plan_submit"], modelRole: "main" }),
    });
    assert.equal(profileRes.status, 201);
    const profileId = ((await profileRes.json()) as { profile: { id: string } }).profile.id;

    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "plan chat" });
    const turn = store.createTurn({ conversationId: conv.id, userId: ownerId, tenantId: user.tenantId, channel: "pwa", idempotencyKey: "plan-turn", operationMode: "plan", agentProfileId: profileId }).turn;
    const context = buildDialogueContext({ store, turn, user, userMessage: "составь план" });
    assert.equal(context.selectedToolNames.includes("plan_submit"), true);
    assert.equal(context.selectedToolNames.includes("task_create"), false);
    assert.ok(context.messages.some((message) => message.content.includes("Режим ПЛАНИРОВАНИЯ")));
    assert.ok(context.messages.some((message) => message.content.includes("Отвечай структурно")));

    const plan = store.createPlanArtifact({ tenantId: user.tenantId, userId: ownerId, conversationId: conv.id, turnId: turn.id, title: "План", goal: "Сделать", steps: [{ id: "s1", title: "Шаг", status: "pending" }] });
    const planId = String(plan.id);
    const beforeApprove = await authed("/api/app/sync/commands", {
      method: "POST",
      body: JSON.stringify({ idempotencyKey: "act-before", type: "send_message", conversationId: conv.id, text: "выполняй", operationMode: "act", planId }),
    });
    assert.equal(beforeApprove.status, 409);

    const approve = await authed(`/api/app/plans/${planId}/approve`, { method: "POST", body: "{}" });
    assert.equal(approve.status, 200);
    const afterApprove = await authed("/api/app/sync/commands", {
      method: "POST",
      body: JSON.stringify({ idempotencyKey: "act-after", type: "send_message", conversationId: conv.id, text: "выполняй", operationMode: "act", planId }),
    });
    assert.equal(afterApprove.status, 202);
    assert.equal(String(store.getPlanArtifact(planId, user.tenantId)?.status), "active");
  });

  it("records eval runs through API", async () => {
    const start = await authed("/api/app/evals/runs", { method: "POST", body: JSON.stringify({ suite: "w2", model: "mock" }) });
    assert.equal(start.status, 201);
    const runId = ((await start.json()) as { run: { id: string } }).run.id;
    const result = await authed(`/api/app/evals/runs/${runId}/results`, { method: "POST", body: JSON.stringify({ caseId: "c1", category: "tools", status: "passed", score: 1 }) });
    assert.equal(result.status, 200);
    const finish = await authed(`/api/app/evals/runs/${runId}/finish`, { method: "POST", body: JSON.stringify({ status: "completed", metrics: { passRate: 1 }, costUsd: 0.01 }) });
    assert.equal(finish.status, 200);
    const read = await authed(`/api/app/evals/runs/${runId}`);
    assert.equal(read.status, 200);
    assert.equal(((await read.json()) as { results: unknown[] }).results.length, 1);
  });
});
