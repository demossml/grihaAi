import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import type { NotificationRecord, User } from "@griha/secretary-core";
import { NotificationDispatcher } from "./app/notifications/dispatcher.js";

let store: SecretaryStore | null = null;
let dir = "";
const oldInterval = process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS;
const oldMax = process.env.GRIHA_PUSH_REMINDER_MAX;

afterEach(() => {
  store?.close();
  store = null;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = "";
  if (oldInterval === undefined) delete process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS;
  else process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS = oldInterval;
  if (oldMax === undefined) delete process.env.GRIHA_PUSH_REMINDER_MAX;
  else process.env.GRIHA_PUSH_REMINDER_MAX = oldMax;
});

function setup(): { store: SecretaryStore; owner: User } {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-notification-badge-"));
  store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
  const owner = store.ensureOwner("777000777", "Owner");
  store.addPushSubscription({
    tenantId: owner.tenantId,
    userId: owner.id,
    endpoint: "https://fcm.googleapis.com/fcm/send/badge-test",
    p256dh: "p256dh-key-123456",
    auth: "auth-key-123456",
  });
  return { store, owner };
}

describe("notification badge and periodic reminders", () => {
  it("repeats unread important notifications with renotify until max, then stops", async () => {
    process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS = "60000";
    process.env.GRIHA_PUSH_REMINDER_MAX = "2";
    const { store: s, owner } = setup();
    let clock = new Date("2026-12-27T10:00:00.000Z");
    const sent: NotificationRecord["payload"][] = [];
    const dispatcher = new NotificationDispatcher(
      s,
      {
        webpush: {
          async send({ payload }) {
            sent.push(payload);
            return { ok: true };
          },
        },
      },
      () => clock,
    );
    const created = s.createNotification({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "system",
      channels: ["webpush"],
      payload: { title: "Важно", body: "Проверьте", tag: "important-1" },
      idempotencyKey: "repeat-important-1",
    });
    assert.equal(s.countUnreadNotifications(owner.tenantId, owner.id), 0);
    await dispatcher.dispatchDue(10);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.data?.badgeCount, 1);
    assert.equal(sent[0]?.data?.notificationId, created.notification.id);
    assert.equal(s.countUnreadNotifications(owner.tenantId, owner.id), 1);
    const afterFirst = s.getNotification(created.notification.id);
    assert.ok(afterFirst?.nextReminderAt);

    clock = new Date(clock.getTime() + 60_000);
    await dispatcher.dispatchDue(10);
    assert.equal(sent.length, 2);
    assert.equal(sent[1]?.renotify, true);
    assert.equal(sent[1]?.data?.reminder, true);
    assert.equal(s.getNotification(created.notification.id)?.reminderCount, 1);

    clock = new Date(clock.getTime() + 60_000);
    await dispatcher.dispatchDue(10);
    assert.equal(sent.length, 3);
    assert.equal(s.getNotification(created.notification.id)?.reminderCount, 2);
    assert.equal(s.getNotification(created.notification.id)?.nextReminderAt, undefined);

    clock = new Date(clock.getTime() + 60_000);
    await dispatcher.dispatchDue(10);
    assert.equal(sent.length, 3);
  });

  it("stops reminders when the notification is marked read", async () => {
    process.env.GRIHA_PUSH_REMINDER_INTERVAL_MS = "60000";
    process.env.GRIHA_PUSH_REMINDER_MAX = "5";
    const { store: s, owner } = setup();
    let clock = new Date("2026-12-27T10:00:00.000Z");
    const sent: NotificationRecord["payload"][] = [];
    const dispatcher = new NotificationDispatcher(
      s,
      { webpush: { async send({ payload }) { sent.push(payload); return { ok: true }; } } },
      () => clock,
    );
    const created = s.createNotification({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "reminder",
      channels: ["webpush"],
      payload: { title: "Напоминание", body: "Сделать", tag: "reminder-1" },
      idempotencyKey: "reminder-read-1",
    });
    await dispatcher.dispatchDue(10);
    assert.equal(sent.length, 1);
    assert.equal(s.markNotificationRead(created.notification.id, owner.tenantId, owner.id), true);
    assert.equal(s.countUnreadNotifications(owner.tenantId, owner.id), 0);
    assert.equal(s.markNotificationRead(created.notification.id, owner.tenantId, owner.id), false);
    clock = new Date(clock.getTime() + 60_000);
    await dispatcher.dispatchDue(10);
    assert.equal(sent.length, 1);
  });

  it("marks room notifications read on room read and counts room unread separately", () => {
    const { store: s, owner } = setup();
    const first = s.createNotification({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "chat",
      channels: ["webpush"],
      payload: { title: "Комната", body: "Сообщение", data: { roomId: "room-1" } },
      idempotencyKey: "room-chat-1",
    });
    const other = s.createNotification({
      tenantId: owner.tenantId,
      userId: owner.id,
      kind: "chat",
      channels: ["webpush"],
      payload: { title: "Комната 2", body: "Сообщение", data: { roomId: "room-2" } },
      idempotencyKey: "room-chat-2",
    });
    assert.ok(first.notification && other.notification);
    s.finishNotification(first.notification.id, "delivered");
    s.finishNotification(other.notification.id, "delivered");
    assert.equal(s.countUnreadNotifications(owner.tenantId, owner.id), 2);
    assert.equal(s.markNotificationsReadForRoom(owner.tenantId, owner.id, "room-1"), 1);
    assert.equal(s.countUnreadNotifications(owner.tenantId, owner.id), 1);
    assert.equal(s.markAllNotificationsRead(owner.tenantId, owner.id), 1);
    assert.equal(s.countUnreadNotifications(owner.tenantId, owner.id), 0);
  });
});
