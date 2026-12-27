import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { openSecretaryStore } from "@griha/secretary-data";
import { NotificationDispatcher } from "./app/notifications/dispatcher.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 11);
let home = "";
let runtime: SecretaryRuntime;
let now = new Date("2026-12-19T10:00:00.000Z");
const telegramCalls: string[] = [];
const webpushCalls: string[] = [];

before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-notifications-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({
    store,
    config: { enabled: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
    now: () => now,
    notifications: {
      telegram: {
        async send(input) {
          telegramCalls.push(input.telegramId);
          return { ok: true };
        },
      },
      webpush: {
        async send({ subscription }) {
          webpushCalls.push(subscription.endpoint);
          return { ok: true };
        },
      },
    },
  });
});

after(() => {
  runtime.store.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("notification dispatcher", () => {
  it("dispatches due reminder to Telegram and Web Push exactly once", async () => {
    const owner = runtime.store.ensureOwner(OWNER, "Owner");
    runtime.store.addPushSubscription({
      tenantId: owner.tenantId,
      userId: owner.id,
      endpoint: "https://push.example/sub-1",
      p256dh: "p256dh-key-123456",
      auth: "auth-key-123456",
    });
    const at = new Date(now.getTime() - 60_000).toISOString();
    runtime.store.createReminder({
      tenantId: owner.tenantId,
      userId: owner.id,
      text: "Позвонить Ивану",
      schedule: { kind: "once", at },
      nextRunAt: at,
      channel: "both",
    });

    assert.equal(await runtime.worker.tick(), true);
    const notifications = runtime.store.listNotifications(owner.tenantId, owner.id);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0]?.status, "delivered");
    assert.deepEqual(telegramCalls, [OWNER]);
    assert.deepEqual(webpushCalls, ["https://push.example/sub-1"]);

    assert.equal(await runtime.worker.tick(), false);
    assert.equal(telegramCalls.length, 1);
    assert.equal(webpushCalls.length, 1);
  });

  it("filters push by user notification preferences", async () => {
    const owner = runtime.store.ensureOwner(OWNER, "Owner");
    runtime.store.addPushSubscription({
      tenantId: owner.tenantId,
      userId: owner.id,
      endpoint: "https://push.example/pref",
      p256dh: "p256dh-key-123456",
      auth: "auth-key-123456",
    });
    runtime.store.setNotificationPreferences(owner.id, { reminders: false });
    const before = webpushCalls.length;
    runtime.store.createNotification({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "reminder",
      channels: ["webpush"],
      payload: { title: "Скрыто", body: "Не должно уйти" },
      idempotencyKey: "pref-filtered-1",
    });
    const skipped = await new NotificationDispatcher(runtime.store, { webpush: { async send() { return { ok: true }; } } }).dispatchDue(10);
    assert.equal(skipped.skipped, 1);
    assert.equal(webpushCalls.length, before);
    const filtered = runtime.store.listNotifications(owner.tenantId, owner.id).find((n) => n.idempotencyKey === "pref-filtered-1");
    assert.equal(filtered?.status, "cancelled");
    runtime.store.setNotificationPreferences(owner.id, { reminders: true });
  });

  it("retries transient failures with backoff and marks partial when one channel fails", async () => {
    const owner = runtime.store.ensureOwner(OWNER, "Owner");
    let fail = true;
    let clock = new Date("2026-12-19T11:00:00.000Z");
    const dispatcher = new NotificationDispatcher(
      runtime.store,
      {
        telegram: {
          async send() {
            if (fail) return { ok: false, error: "telegram_http_500", retryable: true };
            return { ok: true };
          },
        },
        webpush: {
          async send() {
            return { ok: true };
          },
        },
        retryDelayMs: 1000,
      },
      () => clock,
    );

    runtime.store.createNotification({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "system",
      channels: ["telegram"],
      payload: { title: "Сбой", body: "Повторить" },
      idempotencyKey: "retry-1",
    });
    const first = await dispatcher.dispatchDue();
    assert.equal(first.retried, 1);
    const pending = runtime.store.listNotifications(owner.tenantId, owner.id).find((n) => n.idempotencyKey === "retry-1");
    assert.equal(pending?.status, "pending");
    assert.ok(pending?.nextAttemptAt);

    fail = false;
    clock = new Date("2026-12-19T11:01:00.000Z");
    const second = await dispatcher.dispatchDue();
    assert.equal(second.delivered, 1);
    const delivered = runtime.store.listNotifications(owner.tenantId, owner.id).find((n) => n.idempotencyKey === "retry-1");
    assert.equal(delivered?.status, "delivered");

    runtime.store.createNotification({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "system",
      channels: ["telegram", "webpush"],
      payload: { title: "Частично", body: "Нет push-подписки" },
      idempotencyKey: "partial-1",
    });
    // remove subscriptions to force webpush failure while Telegram succeeds
    for (const sub of runtime.store.listPushSubscriptions(owner.id)) {
      runtime.store.deletePushSubscription(sub.id, owner.id);
    }
    const partial = await dispatcher.dispatchDue();
    assert.equal(partial.partial, 1);
    const partialRecord = runtime.store.listNotifications(owner.tenantId, owner.id).find((n) => n.idempotencyKey === "partial-1");
    assert.equal(partialRecord?.status, "partial");
  });
});
