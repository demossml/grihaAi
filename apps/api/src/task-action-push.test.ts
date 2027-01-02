import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { NotificationDispatcher, type TelegramInlineKeyboard } from "./app/notifications/dispatcher.js";
import { assertTaskActionToken, deriveTaskActionKey, TASK_ACTION_TTL_MS } from "./app/notifications/task-action.js";

const SECRET = deriveTaskActionKey(Buffer.alloc(32, 71));
const NOW = new Date("2026-12-19T10:00:00.000Z");

describe("Calendar & Tasks v2 notification payloads", () => {
  it("builds Telegram inline buttons tt:done/tt:snooze and signs one-shot PWA action tokens", async () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000951", "Owner");
      store.setNotificationPreferences(owner.id, { tasks: true, reminders: true, personalMessages: true });
      store.addPushSubscription({ tenantId: owner.tenantId, userId: owner.id, endpoint: "https://push.example/task-sub", p256dh: "p256dh-key-123456", auth: "auth-key-123456" });
      const task = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Купить воду", dueAt: "2026-12-19T09:00:00.000Z" });
      const reminder = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, taskId: task.id, text: "Напомнить про воду", schedule: { kind: "once", at: "2026-12-19T09:30:00.000Z" } });
      store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "reminder",
        channels: ["telegram", "webpush"],
        payload: {
          title: "Напоминание",
          body: "Купить воду",
          actions: [{ action: "done", title: "Готово" }, { action: "snooze", title: "+15 минут" }],
          data: { taskId: task.id, reminderId: reminder.id },
        },
        idempotencyKey: "task-push-1",
      });
      const telegramSent: Array<{ telegramId: string; text: string; replyMarkup?: TelegramInlineKeyboard }> = [];
      const pushSent: Array<Record<string, unknown>> = [];
      const dispatcher = new NotificationDispatcher(
        store,
        {
          taskActionSecret: SECRET,
          telegram: {
            async send(input) {
              telegramSent.push(input);
              return { ok: true };
            },
          },
          webpush: {
            async send({ payload }) {
              pushSent.push(payload as Record<string, unknown>);
              return { ok: true };
            },
          },
        },
        () => NOW,
      );
      const result = await dispatcher.dispatchDue();
      assert.equal(result.delivered, 1);
      assert.equal(telegramSent.length, 1);
      const keyboard = telegramSent[0]!.replyMarkup?.inline_keyboard ?? [];
      assert.deepEqual(keyboard[0]?.map((button) => button.callback_data), [`tt:done:${task.id}`, `tt:snooze:${reminder.id}`]);
      assert.equal(keyboard[0]?.[0]?.text, "Готово");
      assert.equal(pushSent.length, 1);
      const data = (pushSent[0]!.data ?? {}) as Record<string, unknown>;
      assert.equal(data.taskId, task.id);
      assert.equal(data.reminderId, reminder.id);
      assert.equal(typeof data.actionToken, "string");
      const verified = assertTaskActionToken({
        token: String(data.actionToken),
        secret: SECRET,
        userId: owner.id,
        tenantId: owner.tenantId,
        taskId: task.id,
        nowMs: NOW.getTime(),
      });
      assert.ok(verified.nonce.length > 8);
      const verifiedReminder = assertTaskActionToken({
        token: String(data.actionToken),
        secret: SECRET,
        userId: owner.id,
        tenantId: owner.tenantId,
        reminderId: reminder.id,
        nowMs: NOW.getTime() + TASK_ACTION_TTL_MS - 1000,
      });
      assert.equal(verifiedReminder.nonce, verified.nonce);
    } finally {
      store.close();
    }
  });

  it("does not add task buttons or tokens to chat notifications", async () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000952", "Owner");
      store.setNotificationPreferences(owner.id, { personalMessages: true });
      store.addPushSubscription({ tenantId: owner.tenantId, userId: owner.id, endpoint: "https://push.example/chat-sub", p256dh: "p256dh-key-123456", auth: "auth-key-123456" });
      store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "chat",
        channels: ["telegram", "webpush"],
        payload: { title: "Сообщение", body: "Привет" },
        idempotencyKey: "chat-push-1",
      });
      const telegramSent: Array<{ replyMarkup?: TelegramInlineKeyboard }> = [];
      const pushSent: Array<Record<string, unknown>> = [];
      const dispatcher = new NotificationDispatcher(
        store,
        {
          taskActionSecret: SECRET,
          telegram: { async send(input) { telegramSent.push(input); return { ok: true }; } },
          webpush: { async send({ payload }) { pushSent.push(payload as Record<string, unknown>); return { ok: true }; } },
        },
        () => NOW,
      );
      const result = await dispatcher.dispatchDue();
      assert.equal(result.delivered, 1);
      assert.equal(telegramSent[0]!.replyMarkup, undefined);
      const data = (pushSent[0]!.data ?? {}) as Record<string, unknown>;
      assert.equal("actionToken" in data, false);
    } finally {
      store.close();
    }
  });
});
