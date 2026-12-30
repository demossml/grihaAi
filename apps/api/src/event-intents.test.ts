import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";

const OWNER = "777500037";
const MASTER = Buffer.alloc(32, 87);

describe("G5-33 event intents", () => {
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

  function buildPrompt(conv: string, text: string, userId = ownerId, targetTenant = tenantId): string {
    const turn = runtime.store.createTurn({ conversationId: conv, userId, tenantId: targetTenant, channel: "pwa", idempotencyKey: `intent-${Date.now()}-${Math.random()}` }).turn;
    const user = runtime.store.getUser(userId)!;
    const ctx = buildDialogueContext({ store: runtime.store, turn, user, userMessage: text });
    return ctx.messages.filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-intents-"));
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

  it("fires an intent when keyword appears in a message", async () => {
    const conv = makeConversation("Intent fires");
    const created = await api(`/api/app/chat/${encodeURIComponent(conv)}/intents`, { method: "POST", body: JSON.stringify({ triggerKeyword: "кофе", actionText: "напомни купить зёрна" }) });
    assert.equal(created.status, 201);
    const intent = ((await created.json()) as { intent: { id: string } }).intent;
    const prompt = buildPrompt(conv, "Хочу выпить кофе утром");
    assert.match(prompt, /Событие: пользователь упомянул «кофе»\. Напоминание: напомни купить зёрна/);
    const stored = runtime.store.getEventIntent(intent.id, tenantId, ownerId);
    assert.equal(stored?.status, "fired");
    assert.ok(stored?.firedAt);
  });

  it("does not fire twice", async () => {
    const conv = makeConversation("Intent once");
    await api(`/api/app/chat/${encodeURIComponent(conv)}/intents`, { method: "POST", body: JSON.stringify({ triggerKeyword: "единоразово", actionText: "сделай один раз" }) });
    const first = buildPrompt(conv, "сообщение с единоразово словом");
    assert.match(first, /Событие: пользователь упомянул «единоразово»/);
    const second = buildPrompt(conv, "ещё одно сообщение с единоразово");
    assert.equal(second.includes("Событие: пользователь упомянул «единоразово»"), false);
  });

  it("does not fire expired intents", async () => {
    const conv = makeConversation("Intent expired");
    const created = await api(`/api/app/chat/${encodeURIComponent(conv)}/intents`, { method: "POST", body: JSON.stringify({ triggerKeyword: "истёкший", actionText: "просрочено" }) });
    const intent = ((await created.json()) as { intent: { id: string } }).intent;
    runtime.store.db.prepare(`UPDATE event_intents SET expires_at = ? WHERE id = ?`).run("2020-01-01T00:00:00.000Z", intent.id);
    const prompt = buildPrompt(conv, "сообщение с истёкший словом");
    assert.equal(prompt.includes("Событие: пользователь упомянул «истёкший»"), false);
    const stored = runtime.store.getEventIntent(intent.id, tenantId, ownerId);
    assert.equal(stored?.status, "active");
  });

  it("is case- and ё-insensitive", async () => {
    const conv = makeConversation("Intent case");
    await api(`/api/app/chat/${encodeURIComponent(conv)}/intents`, { method: "POST", body: JSON.stringify({ triggerKeyword: "Ёлка", actionText: "наряди ёлку" }) });
    const prompt = buildPrompt(conv, "Скоро ЕЛКА дома");
    assert.match(prompt, /Событие: пользователь упомянул «Ёлка»\. Напоминание: наряди ёлку/);
  });

  it("is tenant-scoped and cancellable", async () => {
    const conv = makeConversation("Intent cancel");
    const created = await api(`/api/app/chat/${encodeURIComponent(conv)}/intents`, { method: "POST", body: JSON.stringify({ triggerKeyword: "отменяемое", actionText: "не сработает" }) });
    const intent = ((await created.json()) as { intent: { id: string } }).intent;
    const other = runtime.store.createUser({ tenantId: "tenant-other-intent", telegramId: "777500077", displayName: "Other", role: "owner" });
    const otherConv = runtime.store.createConversation({ tenantId: "tenant-other-intent", userId: other.id, channel: "pwa", title: "Other intent" });
    const otherPrompt = buildPrompt(otherConv.id, "сообщение с отменяемое", other.id, "tenant-other-intent");
    assert.equal(otherPrompt.includes("Событие: пользователь упомянул «отменяемое»"), false);
    const cancelled = await api(`/api/app/chat/${encodeURIComponent(conv)}/intents/${encodeURIComponent(intent.id)}`, { method: "DELETE" });
    assert.equal(cancelled.status, 200);
    const stored = runtime.store.getEventIntent(intent.id, tenantId, ownerId);
    assert.equal(stored?.status, "cancelled");
    const prompt = buildPrompt(conv, "сообщение с отменяемое словом");
    assert.equal(prompt.includes("Событие: пользователь упомянул «отменяемое»"), false);
    const list = await api(`/api/app/chat/${encodeURIComponent(conv)}/intents`);
    assert.equal(list.status, 200);
  });
});
