import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("SecretaryStore", () => {
  it("creates owner, one-time pairing and sessions", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      assert.equal(owner.role, "owner");
      const pair = store.createPairCode(owner.id, 60_000);
      assert.equal(pair.code.length, 8);
      const claimed = store.claimPairCode(pair.code);
      assert.equal(claimed?.id, owner.id);
      assert.equal(store.claimPairCode(pair.code), null);
      const session = store.createSession(owner.id);
      const found = store.getSession(session.token);
      assert.equal(found?.user.id, owner.id);
      store.revokeSession(session.token);
      assert.equal(store.getSession(session.token), null);
    } finally {
      store.close();
    }
  });

  it("creates idempotent turns and claims them once", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000111");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const first = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "k1" });
      assert.equal(first.created, true);
      const second = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "k1" });
      assert.equal(second.created, false);
      assert.equal(second.turn.id, first.turn.id);
      const claimed = store.claimNextTurn("worker-1");
      assert.equal(claimed?.id, first.turn.id);
      assert.equal(store.claimNextTurn("worker-2"), null);
      store.appendEvent(first.turn.id, "message.delta", { text: "Привет" });
      store.appendEvent(first.turn.id, "done", { status: "completed" });
      const events = store.listEvents(first.turn.id);
      assert.deepEqual(events.map((e) => e.seq), [1, 2]);
      assert.equal(events[0]?.type, "message.delta");
      store.finishTurn(first.turn.id, "completed");
      assert.equal(store.getTurn(first.turn.id)?.status, "completed");
    } finally {
      store.close();
    }
  });

  it("stores tasks, reminders, memory, notifications and isolates users", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000111");
      const other = store.ensureOwner("777000222", "Other");
      store.updateUser(other.id, { role: "member" });
      const task = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Позвонить" });
      assert.equal(store.listTasks(owner.tenantId, owner.id).length, 1);
      assert.equal(store.listTasks(owner.tenantId, other.id).length, 0);
      assert.equal(store.updateTask(task.id, owner.tenantId, other.id, { title: "hack" }), null);
      const reminder = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "Напомнить", schedule: { kind: "once", at: new Date(Date.now() - 1000).toISOString() } });
      assert.equal(store.dueReminders(new Date().toISOString()).length, 1);
      store.updateReminder(reminder.id, owner.tenantId, owner.id, { status: "done" });
      assert.equal(store.dueReminders(new Date().toISOString()).length, 0);
      const mem = store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Предпочитает краткие ответы" });
      assert.ok(store.listMemory(owner.tenantId, owner.id, "краткие").some((m) => m.id === mem.id));
      assert.equal(store.listMemory(owner.tenantId, other.id, "краткие").length, 0);
      const first = store.createNotification({ tenantId: owner.tenantId, userId: owner.id, kind: "reminder", channels: ["webpush"], payload: { title: "T", body: "B" }, idempotencyKey: "n1" });
      const dup = store.createNotification({ tenantId: owner.tenantId, userId: owner.id, kind: "reminder", channels: ["webpush"], payload: { title: "T", body: "B" }, idempotencyKey: "n1" });
      assert.equal(first.created, true);
      assert.equal(dup.created, false);
      const sub = store.addPushSubscription({ tenantId: owner.tenantId, userId: owner.id, endpoint: "https://push.example/1", p256dh: "p256dh-key", auth: "auth-key" });
      assert.equal(store.listPushSubscriptions(owner.id).length, 1);
      assert.equal(store.deletePushSubscription(sub.id, other.id), false);
    } finally {
      store.close();
    }
  });

  it("finds occurrences and stores audit", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000111");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "test.action", meta: { ok: true } });
      assert.equal(store.listAudit(10)[0]?.action, "test.action");
      assert.equal(store.listAudit(10)[0]?.meta?.ok, true);
      store.appendAudit({ tenantId: "other", userId: "x", action: "other.action" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "test.second" });
      const page = store.listAudit({ tenantId: owner.tenantId, userId: owner.id, limit: 1 });
      assert.equal(page.length, 1);
      assert.equal(page[0]?.tenantId, owner.tenantId);
      assert.equal(page[0]?.action, "test.second");
      const pageId = page[0]?.id ?? 0;
      const before = store.listAudit({ tenantId: owner.tenantId, userId: owner.id, limit: 10, beforeId: pageId });
      assert.ok(before.length >= 1);
      assert.ok(before.every((entry) => typeof entry.id === "number" && entry.id < pageId));
      const filtered = store.listAudit({ tenantId: owner.tenantId, userId: owner.id, action: "test.action" });
      assert.equal(filtered.length, 1);
    } finally {
      store.close();
    }
  });
});
