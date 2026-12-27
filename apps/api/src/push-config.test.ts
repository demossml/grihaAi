import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { createApp } from "./index.js";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveVapidConfig } from "./app/push/vapid.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 17);
let home = "";
let app: Hono;
let cookie = "";
const sent: Array<{ endpoint: string; title: string }> = [];

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-push-config-"));
  process.env.GRISH_AI_HOME = home;
  app = createApp({
    apiKey: "test-key",
    secretary: {
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
      notifications: {
        webpush: {
          async send({ subscription, payload }) {
            sent.push({ endpoint: subscription.endpoint, title: payload.title });
            return { ok: true };
          },
        },
      },
    },
  });
  const login = await app.request("/api/app/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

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

describe("web push VAPID and diagnostics", () => {
  it("auto-provisions and persists VAPID keys when env is empty", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-vapid-store-"));
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const first = resolveVapidConfig(store, {});
      assert.equal(first.configured, true);
      assert.equal(first.source, "generated");
      assert.ok(first.publicKey.length > 20);
      const second = resolveVapidConfig(store, {});
      assert.equal(second.configured, true);
      assert.equal(second.source, "store");
      assert.equal(second.publicKey, first.publicKey);
      assert.equal(store.getPushVapidKeys()?.publicKey, first.publicKey);
      const partial = resolveVapidConfig(store, { GRIHA_VAPID_PUBLIC_KEY: "only-public" });
      assert.equal(partial.configured, false);
      assert.equal(partial.error, "vapid_partial_keys");
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exposes generated VAPID key for browser subscriptions and sends a test notification", async () => {
    const meta = await app.request("/api/app/meta");
    const metaBody = (await meta.json()) as { features: { push: boolean } };
    assert.equal(metaBody.features.push, true);

    const keyRes = await authed("/api/app/push/vapid-public-key");
    assert.equal(keyRes.status, 200);
    const keyBody = (await keyRes.json()) as { ok: boolean; publicKey: string };
    assert.equal(keyBody.ok, true);
    assert.ok(keyBody.publicKey.length > 20);

    const subscribe = await authed("/api/app/push/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/fcm/send/test-subscription",
        keys: { p256dh: "p256dh-key-123456", auth: "auth-key-123456" },
        userAgent: "test-agent",
      }),
    });
    assert.equal(subscribe.status, 200);

    const status = await authed("/api/app/push/status");
    assert.equal(status.status, 200);
    const statusBody = (await status.json()) as { configured: boolean; source: string; subscriptions: number };
    assert.equal(statusBody.configured, true);
    assert.ok(statusBody.source === "generated" || statusBody.source === "store");
    assert.equal(statusBody.subscriptions, 1);

    const test = await authed("/api/app/push/test", { method: "POST", body: "{}" });
    assert.equal(test.status, 200);
    const testBody = (await test.json()) as { ok: boolean; status: string };
    assert.equal(testBody.ok, true);
    assert.equal(testBody.status, "delivered");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.endpoint, "https://fcm.googleapis.com/fcm/send/test-subscription");
  });

  it("reads and updates per-user notification preferences", async () => {
    const initial = await authed("/api/app/push/preferences");
    assert.equal(initial.status, 200);
    const initialBody = (await initial.json()) as { preferences: { roomMessages: string; reminders: boolean; system: boolean } };
    assert.equal(initialBody.preferences.roomMessages, "all");
    assert.equal(initialBody.preferences.reminders, true);

    const update = await authed("/api/app/push/preferences", {
      method: "PUT",
      body: JSON.stringify({ roomMessages: "mentions", reminders: false, approvals: false, system: false }),
    });
    assert.equal(update.status, 200);
    const updated = (await update.json()) as { preferences: { roomMessages: string; reminders: boolean; approvals: boolean; system: boolean } };
    assert.equal(updated.preferences.roomMessages, "mentions");
    assert.equal(updated.preferences.reminders, false);
    assert.equal(updated.preferences.approvals, false);
    assert.equal(updated.preferences.system, false);

    const patch = await authed("/api/app/push/preferences", {
      method: "PATCH",
      body: JSON.stringify({ roomMessages: "muted" }),
    });
    assert.equal(patch.status, 200);
    const after = await authed("/api/app/push/preferences");
    const afterBody = (await after.json()) as { preferences: { roomMessages: string } };
    assert.equal(afterBody.preferences.roomMessages, "muted");
  });

  it("exposes unread notification badge summary and marks notifications read", async () => {
    await authed("/api/app/push/notifications/read-all", { method: "POST", body: "{}" });
    const test = await authed("/api/app/push/test", { method: "POST", body: "{}" });
    assert.equal(test.status, 200);
    const summary = await authed("/api/app/push/summary");
    assert.equal(summary.status, 200);
    const summaryBody = (await summary.json()) as { badgeCount: number; unreadNotifications: number };
    assert.ok(summaryBody.unreadNotifications >= 1);
    assert.ok(summaryBody.badgeCount >= 1);
    const readAll = await authed("/api/app/push/notifications/read-all", { method: "POST", body: "{}" });
    assert.equal(readAll.status, 200);
    const after = (await (await authed("/api/app/push/summary")).json()) as { badgeCount: number };
    assert.equal(after.badgeCount, 0);
  });

  it("updates keys when the same browser endpoint is re-subscribed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-push-upsert-"));
    const store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner(OWNER, "Owner");
      const first = store.addPushSubscription({
        tenantId: owner.tenantId,
        userId: owner.id,
        endpoint: "https://fcm.googleapis.com/fcm/send/same-endpoint",
        p256dh: "old-p256dh-key",
        auth: "old-auth-key",
      });
      const second = store.addPushSubscription({
        tenantId: owner.tenantId,
        userId: owner.id,
        endpoint: "https://fcm.googleapis.com/fcm/send/same-endpoint",
        p256dh: "new-p256dh-key",
        auth: "new-auth-key",
        userAgent: "updated",
      });
      assert.equal(second.id, first.id);
      assert.equal(second.p256dh, "new-p256dh-key");
      assert.equal(second.auth, "new-auth-key");
      assert.equal(store.listPushSubscriptions(owner.id).length, 1);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
