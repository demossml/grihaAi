import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500031";
const MASTER = Buffer.alloc(32, 81);

describe("G5-19 fork and temporary chat", () => {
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

  function makeConversation(title = "Fork source"): { id: string; messages: string[] } {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title });
    const messages = ["Первое сообщение", "Второе сообщение", "Третье сообщение"].map((content) => runtime.store.appendMessage({ conversationId: conv.id, role: "user", content }).id);
    return { id: conv.id, messages };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-temp-fork-"));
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
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("forks conversation up to message", async () => {
    const source = makeConversation();
    runtime.store.setConversationPermissionMode(source.id, tenantId, "read-only");
    const res = await api(`/api/app/chat/${encodeURIComponent(source.id)}/fork`, { method: "POST", body: JSON.stringify({ messageId: source.messages[1] }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; conversation: { id: string; title: string; forkedFrom?: string; forkedFromMessage?: string; permissionMode?: string } };
    assert.equal(body.ok, true);
    assert.equal(body.conversation.title, "Fork source (ветка)");
    assert.equal(body.conversation.forkedFrom, source.id);
    assert.equal(body.conversation.forkedFromMessage, source.messages[1]);
    assert.equal(body.conversation.permissionMode, "read-only");
    const copied = runtime.store.listMessages(body.conversation.id, { limit: 20 }).map((message) => message.content);
    assert.deepEqual(copied, ["Первое сообщение", "Второе сообщение"]);
  });

  it("fork does not copy memory or automations", async () => {
    const source = makeConversation();
    runtime.store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: "Память исходного чата", sourceConversationId: source.id });
    const automation = runtime.store.createAutomation({ tenantId, userId: ownerId, conversationId: source.id, name: "Source automation", triggerType: "manual", trigger: {}, recipe: { prompt: "test" } });
    const res = await api(`/api/app/chat/${encodeURIComponent(source.id)}/fork`, { method: "POST", body: JSON.stringify({}) });
    assert.equal(res.status, 200);
    const forkId = ((await res.json()) as { conversation: { id: string } }).conversation.id;
    assert.equal(runtime.store.listMemory(tenantId, ownerId).some((item) => item.sourceConversationId === forkId && item.text.includes("Память исходного чата")), false);
    assert.equal(runtime.store.listAutomations(tenantId).some((item) => String(item.conversation_id) === forkId && item.id !== automation.id), false);
  });

  it("creates temporary conversation with 24h expiry", async () => {
    const before = Date.now();
    const res = await api("/api/app/chat/temporary", { method: "POST", body: "{}" });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; conversation: { id: string; title: string; ephemeral?: boolean; expiresAt?: string } };
    assert.equal(body.ok, true);
    assert.equal(body.conversation.title, "Временный чат");
    assert.equal(body.conversation.ephemeral, true);
    assert.ok(body.conversation.expiresAt);
    const expiresMs = Date.parse(body.conversation.expiresAt!);
    assert.ok(expiresMs >= before + 23 * 60 * 60 * 1000 && expiresMs <= before + 25 * 60 * 60 * 1000);
    const list = await api("/api/app/chat");
    const conversations = ((await list.json()) as { conversations: Array<{ id: string }> }).conversations;
    assert.ok(conversations.some((conv) => conv.id === body.conversation.id));
  });

  it("blocks memory write in temporary conversation", async () => {
    const res = await api("/api/app/chat/temporary", { method: "POST", body: "{}" });
    const temp = ((await res.json()) as { conversation: { id: string } }).conversation;
    const memory = await api("/api/app/memory", { method: "POST", body: JSON.stringify({ text: "Память временного чата", conversationId: temp.id }) });
    assert.equal(memory.status, 400);
    assert.equal(((await memory.json()) as { error?: string }).error, "ephemeral_conversation_forbidden");
    const turn = runtime.store.createTurn({ conversationId: temp.id, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "temp-memory-worker" }).turn;
    const worker = runtime.worker as unknown as { executeTool: (turn: unknown, name: string, args: Record<string, unknown>) => Promise<unknown> };
    const toolResult = (await worker.executeTool(turn, "memory_save", { text: "Нельзя сохранить", kind: "fact" })) as { ok: boolean; error?: string };
    assert.equal(toolResult.ok, false);
    assert.equal(toolResult.error, "ephemeral_conversation_forbidden");
  });

  it("blocks automation creation for temporary conversation", async () => {
    const res = await api("/api/app/chat/temporary", { method: "POST", body: "{}" });
    const temp = ((await res.json()) as { conversation: { id: string } }).conversation;
    const automation = await api("/api/app/automations", {
      method: "POST",
      body: JSON.stringify({ name: "Temp automation", triggerType: "manual", conversationId: temp.id, recipe: { prompt: "Сводка" } }),
    });
    assert.equal(automation.status, 400);
    assert.equal(((await automation.json()) as { error?: string }).error, "ephemeral_conversation_forbidden");
  });

  it("hides expired temporary conversations", async () => {
    const res = await api("/api/app/chat/temporary", { method: "POST", body: "{}" });
    const temp = ((await res.json()) as { conversation: { id: string } }).conversation;
    runtime.store.db.prepare(`UPDATE conversations SET expires_at = ? WHERE id = ?`).run("2020-01-01T00:00:00.000Z", temp.id);
    const list = await api("/api/app/chat");
    const conversations = ((await list.json()) as { conversations: Array<{ id: string }> }).conversations;
    assert.equal(conversations.some((conv) => conv.id === temp.id), false);
    const settings = await api(`/api/app/chat/${encodeURIComponent(temp.id)}/settings`);
    assert.equal(settings.status, 404);
    assert.equal(runtime.store.purgeExpiredEphemeralConversations(), 1);
  });

  it("is access-checked", async () => {
    const source = makeConversation();
    const other = runtime.store.createUser({ tenantId: "tenant-other-fork", telegramId: "777500081", displayName: "Other", role: "owner" });
    const otherCookie = `griha_app_session=${runtime.store.createSession(other.id).token}`;
    const res = await api(`/api/app/chat/${encodeURIComponent(source.id)}/fork`, { method: "POST", body: JSON.stringify({}) }, otherCookie);
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { error?: string }).error, "conversation_not_found");
  });
});
