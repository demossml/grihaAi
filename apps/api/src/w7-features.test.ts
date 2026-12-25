import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 61);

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
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w7-"));
  process.env.GRISH_AI_HOME = home;
  process.env.GRIHA_CHANNEL_SLACK_SECRET = "slack-test-secret";
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  ownerId = ((await login.json()) as { user: { id: string } }).user.id;
});

after(() => {
  store?.close();
  delete process.env.GRISH_AI_HOME;
  delete process.env.GRIHA_CHANNEL_SLACK_SECRET;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W7: episodic memory and channel connectors", () => {
  it("extracts, searches, consolidates and deletes episodic memories", async () => {
    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "memory chat" });
    store.appendMessage({ conversationId: conv.id, role: "user", content: "Запомни: я предпочитаю чай без сахара.", authorId: ownerId });
    const extracted = await authed("/api/app/memory/episodic/extract", { method: "POST", body: JSON.stringify({ conversationId: conv.id }) });
    assert.equal(extracted.status, 200);
    assert.ok(((await extracted.json()) as { created: number }).created >= 1);
    const found = await authed("/api/app/memory/episodic?query=%D1%87%D0%B0%D0%B9");
    assert.equal(found.status, 200);
    const items = (await found.json()) as { items: Array<{ id: string; title: string }> };
    assert.ok(items.items.length >= 1);
    assert.ok(items.items[0]!.title.includes("чай"));
    const consolidated = await authed("/api/app/memory/episodic/consolidate", { method: "POST", body: "{}" });
    assert.equal(consolidated.status, 200);
    const runs = await authed("/api/app/memory/episodic/runs");
    assert.equal(runs.status, 200);
    assert.ok(((await runs.json()) as { runs: unknown[] }).runs.length >= 1);
    const deleted = await authed(`/api/app/memory/episodic/${items.items[0]!.id}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
  });

  it("binds external threads, enforces sender allowlist and verifies HMAC ingress", async () => {
    const user = store.getUser(ownerId)!;
    const conv = store.createConversation({ tenantId: user.tenantId, userId: ownerId, channel: "pwa", title: "slack chat" });
    const bound = await authed("/api/app/channels/threads", { method: "POST", body: JSON.stringify({ channel: "slack", externalThreadId: "C1:T1", conversationId: conv.id }) });
    assert.equal(bound.status, 201);
    const allowed = await authed("/api/app/channels/senders", { method: "POST", body: JSON.stringify({ channel: "slack", externalUserId: "U1", action: "allow" }) });
    assert.equal(allowed.status, 201);
    const raw = JSON.stringify({ tenantId: user.tenantId, threadId: "C1:T1", senderId: "U1", text: "hello from slack", eventId: "evt-1" });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", "slack-test-secret").update(`${ts}.${raw}`).digest("hex");
    const ingress = await app.request("/api/app/channels/ingress/slack", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-griha-timestamp": ts, "x-griha-signature": `sha256=${sig}` },
      body: raw,
    });
    assert.equal(ingress.status, 202);
    const messages = store.listMessages(conv.id, { limit: 20 });
    assert.ok(messages.some((message) => message.content === "hello from slack"));
    const replay = await app.request("/api/app/channels/ingress/slack", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-griha-timestamp": ts, "x-griha-signature": `sha256=${sig}` },
      body: raw,
    });
    assert.equal(replay.status, 409);
    const rawDenied = JSON.stringify({ tenantId: user.tenantId, threadId: "C1:T1", senderId: "U2", text: "blocked", eventId: "evt-2" });
    const sigDenied = createHmac("sha256", "slack-test-secret").update(`${ts}.${rawDenied}`).digest("hex");
    const denied = await app.request("/api/app/channels/ingress/slack", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-griha-timestamp": ts, "x-griha-signature": `sha256=${sigDenied}` },
      body: rawDenied,
    });
    assert.equal(denied.status, 403);
  });
});
