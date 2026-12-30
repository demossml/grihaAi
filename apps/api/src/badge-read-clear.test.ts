import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500091";
const MASTER = Buffer.alloc(32, 91);

describe("PWA badge clears when chat messages are read", () => {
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

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-badge-read-"));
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

  it("marks personal chat notifications read when the conversation is opened", async () => {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Personal badge" });
    const message = runtime.store.appendMessage({ conversationId: conv.id, role: "assistant", content: "Ответ Гриши" });
    runtime.store.createNotification({
      tenantId,
      userId: ownerId,
      kind: "chat",
      channels: ["webpush"],
      payload: { title: "Гриша", body: "Ответ Гриши", url: `/app/?conversation=${encodeURIComponent(conv.id)}`, tag: `assistant:${message.id}`, data: { conversationId: conv.id, messageId: message.id } },
      idempotencyKey: `assistant:${message.id}:${ownerId}`,
    });
    const before = (await (await api("/api/app/push/summary")).json()) as { badgeCount: number; unreadOther: number };
    assert.equal(before.badgeCount, 1);
    assert.equal(before.unreadOther, 1);

    const read = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/read`, { method: "POST", body: JSON.stringify({ source: "chat_open" }) });
    assert.equal(read.status, 200);
    const body = (await read.json()) as { ok: boolean; badgeCount: number; summary: { badgeCount: number } };
    assert.equal(body.ok, true);
    assert.equal(body.badgeCount, 0);
    assert.equal(body.summary.badgeCount, 0);
    const after = (await (await api("/api/app/push/summary")).json()) as { badgeCount: number; unreadOther: number };
    assert.equal(after.badgeCount, 0);
    assert.equal(after.unreadOther, 0);
  });

  it("clears legacy notifications linked only by assistant:<messageId> tag", async () => {
    const conv = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Legacy badge" });
    const message = runtime.store.appendMessage({ conversationId: conv.id, role: "assistant", content: "Старый ответ" });
    const created = runtime.store.createNotification({
      tenantId,
      userId: ownerId,
      kind: "chat",
      channels: ["webpush"],
      payload: { title: "Гриша", body: "Старый ответ", url: "/app/", tag: `assistant:${message.id}` },
      idempotencyKey: `legacy-assistant:${message.id}:${ownerId}`,
    });
    const before = (await (await api("/api/app/push/summary")).json()) as { badgeCount: number };
    assert.ok(before.badgeCount >= 1);
    const read = await api(`/api/app/chat/${encodeURIComponent(conv.id)}/read`, { method: "POST", body: "{}" });
    assert.equal(read.status, 200);
    assert.ok(runtime.store.getNotification(created.notification.id)?.readAt);
  });

  it("does not clear another conversation's notifications", async () => {
    const first = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "First badge" });
    const second = runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "Second badge" });
    const message = runtime.store.appendMessage({ conversationId: second.id, role: "assistant", content: "Другой чат" });
    const created = runtime.store.createNotification({
      tenantId,
      userId: ownerId,
      kind: "chat",
      channels: ["webpush"],
      payload: { title: "Гриша", body: "Другой чат", tag: `assistant:${message.id}`, data: { conversationId: second.id, messageId: message.id } },
      idempotencyKey: `assistant:${message.id}:${ownerId}`,
    });
    const read = await api(`/api/app/chat/${encodeURIComponent(first.id)}/read`, { method: "POST", body: "{}" });
    assert.equal(read.status, 200);
    assert.equal(runtime.store.getNotification(created.notification.id)?.readAt, undefined);
    const secondRead = await api(`/api/app/chat/${encodeURIComponent(second.id)}/read`, { method: "POST", body: "{}" });
    assert.equal(secondRead.status, 200);
    assert.ok(runtime.store.getNotification(created.notification.id)?.readAt);
  });

  it("records push client telemetry events in audit", async () => {
    const click = await api("/api/app/push/events", {
      method: "POST",
      body: JSON.stringify({ event: "notification_click", notificationId: "notif-1", action: "approve", badgeCount: 2, roomId: "room-1" }),
    });
    assert.equal(click.status, 200);
    const badgeError = await api("/api/app/push/events", { method: "POST", body: JSON.stringify({ event: "badge_error", reason: "badging_unsupported", badgeCount: 3 }) });
    assert.equal(badgeError.status, 200);
    const invalid = await api("/api/app/push/events", { method: "POST", body: JSON.stringify({ event: "unknown" }) });
    assert.equal(invalid.status, 400);
    const audits = runtime.store.listAudit({ tenantId, action: "push.client.notification_click", limit: 10 });
    assert.ok(audits.some((entry) => entry.targetId === "notif-1"));
    const errorAudits = runtime.store.listAudit({ tenantId, action: "push.client.badge_error", limit: 10 });
    assert.ok(errorAudits.some((entry) => entry.targetId === "client"));
  });

  it("rejects unreadable/unknown conversations", async () => {
    const res = await api("/api/app/chat/missing-conversation/read", { method: "POST", body: "{}" });
    assert.equal(res.status, 404);
  });
});
