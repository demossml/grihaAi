import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { addTimeInTimeZone } from "@griha/secretary-core";
import { NotificationDispatcher } from "./app/notifications/dispatcher.js";
import { nextRecurrence } from "./app/turns/worker.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

const OWNER_TG = "777000111";

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

function tempStore(nowFn?: () => Date): { home: string; store: ReturnType<typeof openSecretaryStore>; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-reminders-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"), nowFn);
  return {
    home,
    store,
    cleanup: () => {
      delete process.env.GRIHA_REMINDER_FANOUT;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("reminders: fan-out, idempotency and recurrence TZ (R-28)", () => {
  it("fans out a chat reminder to all members and never duplicates the reminder message", async () => {
    const now = new Date("2026-12-19T10:00:00.000Z");
    const ctx = tempStore();
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      const employee = ctx.store.createUser({ tenantId: owner.tenantId, telegramId: "777000222", displayName: "Emp", role: "employee" });
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Team" });
      ctx.store.addConversationMember({ conversationId: conv.id, tenantId: owner.tenantId, userId: employee.id, role: "editor" });
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 61), voiceDir: path.join(ctx.home, "voice") });
      const providers = new ProviderService(ctx.store, config, async () => sse([{ choices: [{ delta: { content: "ok" } }] }]));
      const worker = new TurnWorker(ctx.store, providers, () => now);

      const at = new Date(now.getTime() - 60_000).toISOString();
      const created = ctx.store.createReminder({
        tenantId: owner.tenantId,
        userId: owner.id,
        createdBy: owner.id,
        conversationId: conv.id,
        scope: "chat",
        text: "Созвон по проекту",
        schedule: { kind: "once", at },
        nextRunAt: at,
      });

      await worker.tick();
      const ownerNotes = ctx.store.listNotifications(owner.tenantId, owner.id);
      const empNotes = ctx.store.listNotifications(owner.tenantId, employee.id);
      assert.equal(ownerNotes.length, 1, "creator receives the reminder");
      assert.equal(empNotes.length, 1, "chat member receives the reminder (fan-out)");
      assert.equal(empNotes[0]?.payload.body, "Созвон по проекту");

      const reminderMessages = () => ctx.store.listMessages(conv.id, { limit: 50 }).filter((m) => m.kind === "reminder");
      assert.equal(reminderMessages().length, 1);

      // Simulate a re-dispatch of the exact same occurrence (crash before updateReminder):
      // the idempotent key must keep a single message and single notification per recipient.
      const db = (ctx.store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } } }).db;
      db.prepare("UPDATE reminders SET status = 'active', next_run_at = ?, last_run_at = NULL WHERE id = ?").run(at, created.id);
      await worker.tick();
      assert.equal(reminderMessages().length, 1, "reminder message must not be duplicated");
      assert.equal(ctx.store.listNotifications(owner.tenantId, owner.id).length, 1);
      assert.equal(ctx.store.listNotifications(owner.tenantId, employee.id).length, 1);

      // GRIHA_REMINDER_FANOUT=0 restores owner-only notifications.
      process.env.GRIHA_REMINDER_FANOUT = "0";
      const second = ctx.store.createReminder({
        tenantId: owner.tenantId,
        userId: owner.id,
        createdBy: owner.id,
        conversationId: conv.id,
        scope: "chat",
        text: "Только владельцу",
        schedule: { kind: "once", at: new Date(now.getTime() - 30_000).toISOString() },
        nextRunAt: new Date(now.getTime() - 30_000).toISOString(),
      });
      assert.ok(second);
      await worker.tick();
      assert.equal(ctx.store.listNotifications(owner.tenantId, owner.id).length, 2);
      assert.equal(ctx.store.listNotifications(owner.tenantId, employee.id).length, 1, "fan-out disabled");
    } finally {
      ctx.cleanup();
    }
  });

  it("computes recurrences in the local timezone, clamps month-ends and survives DST", () => {
    // 31 Jan 10:00 MSK + 1 month -> 28 Feb 10:00 MSK (2026 is not a leap year).
    const jan31 = new Date("2026-01-31T07:00:00.000Z").toISOString(); // 10:00 MSK
    const monthly = nextRecurrence({ kind: "rrule", rrule: "FREQ=MONTHLY;INTERVAL=1", dtstart: jan31 }, jan31, "Europe/Moscow");
    assert.equal(monthly, new Date("2026-02-28T07:00:00.000Z").toISOString());

    // Daily across the US DST change keeps the local wall-clock hour (09:00 local).
    const beforeDst = new Date("2026-03-07T14:00:00.000Z").toISOString(); // 09:00 EST
    const afterDst = nextRecurrence({ kind: "rrule", rrule: "FREQ=DAILY;INTERVAL=1", dtstart: beforeDst }, beforeDst, "America/New_York");
    assert.equal(afterDst, new Date("2026-03-08T13:00:00.000Z").toISOString(), "09:00 EDT after spring-forward");
    const weekly = nextRecurrence({ kind: "rrule", rrule: "FREQ=WEEKLY;INTERVAL=2", dtstart: beforeDst }, beforeDst, "America/New_York");
    assert.equal(weekly, new Date("2026-03-21T13:00:00.000Z").toISOString());
    assert.equal(nextRecurrence({ kind: "once", at: beforeDst }, beforeDst, "Europe/Moscow"), undefined);
    assert.equal(nextRecurrence({ kind: "rrule", rrule: "FREQ=YEARLY", dtstart: beforeDst }, beforeDst, "Europe/Moscow"), undefined);

    // Direct helper sanity: adding days across midnight keeps the local time.
    assert.equal(addTimeInTimeZone("2026-12-31T21:00:00.000Z", { days: 1 }, "Europe/Moscow"), new Date("2027-01-01T21:00:00.000Z").toISOString());
  });
});

describe("notification dispatcher: per-channel partial retry and timeouts (R-28)", () => {
  it("retries only the failed channel of a partial delivery and does not resend the delivered one", async () => {
    let now = new Date("2026-12-19T10:00:00.000Z");
    const ctx = tempStore(() => now);
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      ctx.store.addPushSubscription({ tenantId: owner.tenantId, userId: owner.id, endpoint: "https://push.example/a", p256dh: "p256dh-key-123456", auth: "auth-key-123456" });
      const telegramCalls: string[] = [];
      let webpushFails = true;
      const dispatcher = new NotificationDispatcher(
        ctx.store,
        {
          telegram: { async send(input) { telegramCalls.push(input.telegramId); return { ok: true }; } },
          webpush: { async send() { return webpushFails ? { ok: false, error: "webpush_http_503", retryable: true, status: 503 } : { ok: true }; } },
          maxAttempts: 3,
          retryDelayMs: 1_000,
        },
        () => now,
      );
      const { notification } = ctx.store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "reminder",
        channels: ["telegram", "webpush"],
        payload: { title: "Напоминание", body: "Проверка" },
        idempotencyKey: "partial-1",
      });
      const first = await dispatcher.dispatchDue(10);
      assert.equal(first.retried, 1);
      assert.equal(ctx.store.getNotification(notification.id)?.status, "pending", "partial with retryable failure stays pending");
      assert.deepEqual(ctx.store.getNotificationDeliveredChannels(notification.id), ["telegram"]);
      assert.equal(telegramCalls.length, 1);

      // After the retry delay the webpush channel succeeds; telegram is not called again.
      now = new Date(now.getTime() + 5_000);
      webpushFails = false;
      const second = await dispatcher.dispatchDue(10);
      assert.equal(second.delivered, 1);
      assert.equal(ctx.store.getNotification(notification.id)?.status, "delivered");
      assert.equal(telegramCalls.length, 1, "the already-delivered Telegram channel must not be re-sent");
    } finally {
      ctx.cleanup();
    }
  });

  it("gives up after maxAttempts and marks the notification failed", async () => {
    let now = new Date("2026-12-19T10:00:00.000Z");
    const ctx = tempStore(() => now);
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      const dispatcher = new NotificationDispatcher(
        ctx.store,
        {
          telegram: { async send() { return { ok: false, error: "telegram_network_error", retryable: true }; } },
          maxAttempts: 2,
          retryDelayMs: 1_000,
        },
        () => now,
      );
      const { notification } = ctx.store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "reminder",
        channels: ["telegram"],
        payload: { title: "t", body: "b" },
        idempotencyKey: "fail-1",
      });
      await dispatcher.dispatchDue(10);
      assert.equal(ctx.store.getNotification(notification.id)?.status, "pending");
      now = new Date(now.getTime() + 10_000);
      const second = await dispatcher.dispatchDue(10);
      assert.equal(second.failed, 1);
      assert.equal(ctx.store.getNotification(notification.id)?.status, "failed");
    } finally {
      ctx.cleanup();
    }
  });
});

describe("reminder_create tool respects proactiveReminders (R-28)", () => {
  it("refuses to create a chat reminder when proactiveReminders=false", async () => {
    const ctx = tempStore();
    try {
      const owner = ctx.store.ensureOwner(OWNER_TG, "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 62), voiceDir: path.join(ctx.home, "voice") });
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
        if ((body.messages ?? []).some((m) => m.role === "tool")) return sse([{ choices: [{ delta: { content: "Не могу." } }] }]);
        return sse([
          {
            choices: [
              { delta: { tool_calls: [{ index: 0, id: "call_rem_disabled", function: { name: "reminder_create", arguments: JSON.stringify({ text: "Напомни в этом чате о созвоне", at: new Date(Date.now() + 3600_000).toISOString() }) } }] } },
            ],
          },
        ]);
      };
      const providers = new ProviderService(ctx.store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", proactiveReminders: false, title: "Quiet group" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "rem-disabled-1" }).turn;
      ctx.store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Напомни в этом чате о созвоне через час" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.getTurn(turn.id)?.status, "completed");
      const finished = ctx.store.listEvents(turn.id, 0).find((event) => event.type === "tool.finished");
      assert.equal(finished?.payload.ok, false);
      assert.equal(finished?.payload.error, "chat_reminders_disabled");
      assert.equal(ctx.store.listReminders(owner.tenantId, owner.id).length, 0);
    } finally {
      ctx.cleanup();
    }
  });
});
