import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777500035";
const MASTER = Buffer.alloc(32, 85);

describe("G5-23 context modes and chat mentions", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function makeConversation(title: string): string {
    return runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title }).id;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-context-modes-"));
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

  it("parses /notes prefix and strips it from message text", async () => {
    const conv = makeConversation("Notes mode");
    const res = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: "/notes проверь мои заметки", dialogueMode: "chat" }) });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { turnId: string };
    const turn = runtime.store.getTurn(body.turnId);
    assert.equal(turn?.contextMode, "notes");
    const stored = runtime.store.listMessages(conv, { limit: 10 }).find((message) => message.turnId === body.turnId && message.role === "user");
    assert.equal(stored?.content, "проверь мои заметки");
  });

  it("notes mode removes web tools", () => {
    const conv = makeConversation("Notes tools");
    const defaultTurn = runtime.store.createTurn({ conversationId: conv, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "cm-default" }).turn;
    const defaultCtx = buildDialogueContext({ store: runtime.store, turn: defaultTurn, user: runtime.store.getUser(ownerId)!, userMessage: "поищи в интернете свежие новости" });
    assert.ok(defaultCtx.advertisedToolNames.some((name) => name === "web_search" || name === "web_fetch"));
    const notesTurn = runtime.store.createTurn({ conversationId: conv, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "cm-notes", contextMode: "notes" }).turn;
    const notesCtx = buildDialogueContext({ store: runtime.store, turn: notesTurn, user: runtime.store.getUser(ownerId)!, userMessage: "поищи в интернете свежие новости" });
    assert.equal(notesCtx.advertisedToolNames.includes("web_search"), false);
    assert.equal(notesCtx.advertisedToolNames.includes("web_fetch"), false);
    assert.equal(notesCtx.selectedToolNames.includes("web_search"), false);
  });

  it("general mode excludes memory recall", () => {
    const fact = "Уникальный факт про кофе для general режима";
    runtime.store.addMemory({ tenantId, userId: ownerId, kind: "fact", text: fact, trust: "trusted" });
    const conv = makeConversation("General mode");
    const generalTurn = runtime.store.createTurn({ conversationId: conv, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "cm-general", contextMode: "general" }).turn;
    const owner = runtime.store.getUser(ownerId)!;
    const generalCtx = buildDialogueContext({ store: runtime.store, turn: generalTurn, user: owner, userMessage: "расскажи про кофе" });
    const generalSystem = generalCtx.messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    assert.equal(generalSystem.includes(fact), false);
    assert.equal(generalSystem.includes("Память о пользователе"), false);
    const defaultTurn = runtime.store.createTurn({ conversationId: conv, userId: ownerId, tenantId, channel: "pwa", idempotencyKey: "cm-default-memory" }).turn;
    const defaultCtx = buildDialogueContext({ store: runtime.store, turn: defaultTurn, user: owner, userMessage: "расскажи про кофе" });
    const defaultSystem = defaultCtx.messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    assert.match(defaultSystem, /кофе/);
  });

  it("unknown slash command is left untouched", async () => {
    const conv = makeConversation("Unknown slash");
    const res = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: "/task купить хлеб", dialogueMode: "chat" }) });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { turnId: string };
    const turn = runtime.store.getTurn(body.turnId);
    assert.equal(turn?.contextMode ?? "default", "default");
    const stored = runtime.store.listMessages(conv, { limit: 10 }).find((message) => message.turnId === body.turnId && message.role === "user");
    assert.equal(stored?.content, "/task купить хлеб");
  });

  it("mention of an accessible chat is allowed", async () => {
    const target = makeConversation("Целевой чат");
    const conv = makeConversation("Mention source");
    const res = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: `@chat:${target} проверь связь`, dialogueMode: "chat" }) });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { turnId: string };
    const stored = runtime.store.listMessages(conv, { limit: 10 }).find((message) => message.turnId === body.turnId && message.role === "user");
    assert.equal(Array.isArray((stored?.metadata as { mentionedChats?: unknown[] } | undefined)?.mentionedChats), true);
    const turn = runtime.store.getTurn(body.turnId)!;
    const actor = runtime.store.getUser(ownerId)!;
    const ctx = buildDialogueContext({ store: runtime.store, turn, user: actor, userMessage: "привет" });
    const system = ctx.messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
    assert.match(system, new RegExp(`Упомянут чат: ${target} \\(Целевой чат\\)`));
  });

  it("mention of a foreign chat is forbidden", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-context", telegramId: "777500079", displayName: "Other", role: "owner" });
    const foreign = runtime.store.createConversation({ tenantId: "tenant-other-context", userId: other.id, channel: "pwa", title: "Foreign mention" });
    const conv = makeConversation("Mention forbidden");
    const res = await api(`/api/app/chat/${encodeURIComponent(conv)}/messages`, { method: "POST", body: JSON.stringify({ text: `@chat:${foreign.id} привет`, dialogueMode: "chat" }) });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "mention_forbidden");
  });
});
