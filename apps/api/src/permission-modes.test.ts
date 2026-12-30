import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { setAutoReviewReviewerForTests } from "./app/turns/worker.js";

const OWNER = "777500021";
const MASTER = Buffer.alloc(32, 71);

describe("G5-13 conversation permission modes", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}, cookieValue = cookie): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookieValue,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function makeTurn(key: string, userId = ownerId): { turn: unknown; conversationId: string } {
    const conv = runtime.store.createConversation({ tenantId, userId, channel: "pwa", title: `Perm ${key}` });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId, tenantId, channel: "pwa", idempotencyKey: key }).turn;
    return { turn, conversationId: conv.id };
  }

  async function processTool(turn: unknown, name: string, args: Record<string, unknown>): Promise<{ state: string; messages: Array<{ role: string; content?: string | null }> }> {
    const messages: Array<{ role: string; content?: string | null }> = [];
    const worker = runtime.worker as unknown as {
      processToolBatch: (turn: unknown, messages: Array<{ role: string; content?: string | null }>, calls: Array<{ id: string; name: string; arguments: string }>) => Promise<string>;
    };
    const state = await worker.processToolBatch(turn, messages, [{ id: `call-${name}`, name, arguments: JSON.stringify(args) }]);
    return { state, messages };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-perm-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    setAutoReviewReviewerForTests(undefined);
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("defaults to ask mode", async () => {
    const { conversationId } = makeTurn("perm-default");
    const res = await api(`/api/app/chat/${encodeURIComponent(conversationId)}/settings`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { permissionMode: string };
    assert.equal(body.permissionMode, "ask");
  });

  it("blocks mutating tools in read-only mode without creating approval", async () => {
    const { turn, conversationId } = makeTurn("perm-readonly");
    runtime.store.setConversationPermissionMode(conversationId, tenantId, "read-only");
    const approvalsBefore = runtime.store.listApprovals(tenantId, ownerId).length;
    const tasksBefore = runtime.store.listTasks(tenantId, ownerId).length;
    const run = await processTool(turn, "task_create", { title: "Нельзя создать" });
    assert.equal(run.state, "continue");
    const toolMessage = run.messages.find((message) => message.role === "tool");
    assert.match(String(toolMessage?.content ?? ""), /permission_denied/);
    assert.equal(runtime.store.listTasks(tenantId, ownerId).length, tasksBefore);
    assert.equal(runtime.store.listApprovals(tenantId, ownerId).length, approvalsBefore);
  });

  it("uses guardian in auto-review mode", async () => {
    const prevMaxRisk = process.env.GRIHA_GUARDIAN_MAX_RISK;
    process.env.GRIHA_GUARDIAN_MAX_RISK = "1";
    try {
    const { turn: allowTurn, conversationId: allowConv } = makeTurn("perm-auto-allow");
    runtime.store.setConversationPermissionMode(allowConv, tenantId, "auto-review");
    setAutoReviewReviewerForTests(() => ({ approve: true, confidence: 1, reason: "low_risk" }));
    const allowed = await processTool(allowTurn, "task_create", { title: "Guardian allow task" });
    assert.equal(allowed.state, "continue");
    assert.ok(runtime.store.listTasks(tenantId, ownerId).some((task) => task.title === "Guardian allow task"));

    const { turn: denyTurn, conversationId: denyConv } = makeTurn("perm-auto-deny");
    runtime.store.setConversationPermissionMode(denyConv, tenantId, "auto-review");
    setAutoReviewReviewerForTests(() => ({ approve: false, confidence: 1, reason: "deny_by_guardian" }));
    const denied = await processTool(denyTurn, "task_create", { title: "Guardian deny task" });
    assert.equal(denied.state, "continue");
    assert.equal(runtime.store.listTasks(tenantId, ownerId).some((task) => task.title === "Guardian deny task"), false);
    assert.match(String(denied.messages.find((message) => message.role === "tool")?.content ?? ""), /permission_denied/);

    const { turn: askTurn, conversationId: askConv } = makeTurn("perm-auto-ask");
    runtime.store.setConversationPermissionMode(askConv, tenantId, "auto-review");
    setAutoReviewReviewerForTests(() => ({ approve: false, confidence: 1, reason: "ask_human" }));
    const asked = await processTool(askTurn, "task_create", { title: "Guardian ask task" });
    assert.equal(asked.state, "waiting");
    const pending = runtime.store.listApprovals(tenantId, ownerId, "pending");
    assert.ok(pending.some((approval) => approval.turnId === (askTurn as { id?: string }).id));
    setAutoReviewReviewerForTests(undefined);
    } finally {
      if (prevMaxRisk === undefined) delete process.env.GRIHA_GUARDIAN_MAX_RISK;
      else process.env.GRIHA_GUARDIAN_MAX_RISK = prevMaxRisk;
      setAutoReviewReviewerForTests(undefined);
    }
  });

  it("rejects full mode in a group room", async () => {
    const group = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", kind: "group", title: "Group perm" });
    const res = await api(`/api/app/chat/${encodeURIComponent(group.id)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ permissionMode: "full" }),
    });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "permission_denied");
  });

  it("rejects full mode for non-admin", async () => {
    const employee = runtime.store.createUser({ tenantId, telegramId: "777500087", displayName: "Employee", role: "employee" });
    const conv = runtime.store.createConversation({ tenantId, userId: employee.id, channel: "pwa", title: "Employee full" });
    const empCookie = `griha_app_session=${runtime.store.createSession(employee.id).token}`;
    const res = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ permissionMode: "full" }),
    }, empCookie);
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "permission_denied");
  });

  it("writes audit on mode change", async () => {
    const { conversationId } = makeTurn("perm-audit");
    const res = await api(`/api/app/chat/${encodeURIComponent(conversationId)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ permissionMode: "read-only" }),
    });
    assert.equal(res.status, 200);
    assert.equal(runtime.store.getConversationPermissionMode(conversationId), "read-only");
    const audits = runtime.store.listAudit({ tenantId, action: "chat.permission_mode.changed", limit: 20 });
    const event = audits.find((row) => row.targetId === conversationId);
    assert.ok(event);
    assert.deepEqual(event?.meta, { from: "ask", to: "read-only" });
  });

  it("keeps existing approval flow in ask mode", async () => {
    const { turn, conversationId } = makeTurn("perm-ask");
    assert.equal(runtime.store.getConversationPermissionMode(conversationId), "ask");
    runtime.store.setPermissionMode(ownerId, "strict");
    try {
      const result = await processTool(turn, "task_create", { title: "Ask mode task" });
      assert.equal(result.state, "waiting");
      const pending = runtime.store.listApprovals(tenantId, ownerId, "pending");
      assert.ok(pending.some((approval) => approval.turnId === (turn as { id?: string }).id));
    } finally {
      runtime.store.setPermissionMode(ownerId, "default");
    }
  });
});
