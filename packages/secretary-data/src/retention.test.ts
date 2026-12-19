import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("SecretaryStore retention cleanup", () => {
  it("removes old terminal events, audit, usage, jobs and notifications while keeping active turns", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const oldTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "old" });
      store.appendEvent(oldTurn.turn.id, "message.delta", { text: "old" });
      store.finishTurn(oldTurn.turn.id, "completed");
      const activeTurn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "active" });
      store.appendEvent(activeTurn.turn.id, "turn.queued", {});
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "old.audit" });
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, inputTokens: 1, outputTokens: 1 });
      const oldJob = store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "noop" });
      store.finishJob(oldJob.id, "completed");
      const oldNote = store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "system",
        channels: ["webpush"],
        payload: { title: "old", body: "old" },
        idempotencyKey: "old-note",
      });
      store.finishNotification(oldNote.notification.id, "delivered");
      now = new Date("2026-06-01T00:00:00.000Z");
      const result = store.cleanupRetention({
        now,
        turnEventsDays: 30,
        auditDays: 90,
        usageDays: 30,
        jobsDays: 30,
        notificationsDays: 30,
      });
      assert.equal(result.turnEvents, 1);
      assert.equal(result.auditEvents, 1);
      assert.equal(result.providerUsage, 1);
      assert.equal(result.backgroundJobs, 1);
      assert.equal(result.notifications, 1);
      assert.equal(store.listEvents(oldTurn.turn.id).length, 0);
      assert.equal(store.listEvents(activeTurn.turn.id).length, 1);
      assert.equal(store.getJob(oldJob.id), null);
      assert.equal(store.listNotifications(owner.tenantId, owner.id).length, 0);
    } finally {
      store.close();
    }
  });
});
