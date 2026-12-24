import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

describe("SecretaryStore retention: voice/messages/turns/attachments and indexes (R-24)", () => {
  it("removes expired voice assets with their files, old messages/events/turns/attachments", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-retention-"));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "old-turn" });
      store.finishTurn(turn.turn.id, "completed");
      store.appendMessage({ conversationId: conv.id, role: "user", content: "старое сообщение" });
      store.appendConversationEvent(conv.id, "message.created", { id: "m1" });
      const voiceFile = path.join(dir, "voice-old.webm");
      fs.writeFileSync(voiceFile, "voice");
      store.createVoiceAsset({
        id: "va_old",
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "input",
        mime: "audio/webm",
        path: voiceFile,
        sizeBytes: 5,
        expiresAt: "2026-01-02T00:00:00.000Z",
      });
      const keepFile = path.join(dir, "voice-new.webm");
      fs.writeFileSync(keepFile, "voice2");
      store.createVoiceAsset({
        id: "va_new",
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "input",
        mime: "audio/webm",
        path: keepFile,
        sizeBytes: 6,
        expiresAt: "2030-01-01T00:00:00.000Z",
      });
      const attFile = path.join(dir, "att.txt");
      fs.writeFileSync(attFile, "att");
      const attThumb = `${attFile}.thumb.jpg`;
      fs.writeFileSync(attThumb, "thumb");
      store.createAttachment({
        id: "att_old",
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "att.txt",
        mime: "text/plain",
        kind: "text",
        sizeBytes: 3,
        path: attFile,
        expiresAt: "2026-01-02T00:00:00.000Z",
      });

      now = new Date("2026-12-31T00:00:00.000Z");
      const result = store.cleanupRetention({ now, messagesDays: 30, conversationEventsDays: 30, turnsDays: 30, attachmentsDays: 30 });
      assert.equal(result.voiceAssets, 1);
      assert.equal(store.getVoiceAsset("va_old"), null);
      assert.equal(fs.existsSync(voiceFile), false, "expired voice file must be deleted");
      assert.ok(store.getVoiceAsset("va_new"), "unexpired voice asset stays");
      assert.equal(result.messages, 1);
      assert.equal(store.listMessages(conv.id).length, 0);
      assert.equal(result.conversationEvents, 2, "appendMessage + explicit conversation event");
      assert.equal(result.turns, 1);
      assert.equal(store.getTurn(turn.turn.id), null);
      assert.equal(result.attachments, 1);
      assert.equal(store.getAttachment("att_old"), null);
      assert.equal(fs.existsSync(attFile), false, "expired attachment file must be deleted");
      assert.equal(fs.existsSync(attThumb), false, "expired attachment thumbnail must be deleted");
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses indexes for hot queries (no full scan on voice_assets/provider_usage)", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const plan = (sql: string): string[] => {
        const db = (store as unknown as { db: { prepare: (s: string) => { all: (...args: unknown[]) => Array<Record<string, unknown>> } } }).db;
        return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("t1", "u1", "2026-01-01").map((row) => String(row.detail ?? ""));
      };
      const voicePlan = plan("SELECT COALESCE(SUM(size_bytes), 0) FROM voice_assets WHERE tenant_id = ? AND user_id = ? AND created_at >= ?");
      assert.ok(voicePlan.some((line) => line.includes("idx_voice_assets_user")), `voice plan: ${voicePlan.join(" | ")}`);
      assert.ok(!voicePlan.some((line) => /^SCAN voice_assets/.test(line)), `voice plan must not scan: ${voicePlan.join(" | ")}`);

      const usagePlan = plan("SELECT COALESCE(SUM(input_tokens), 0) FROM provider_usage WHERE tenant_id = ? AND user_id = ? AND created_at >= ?");
      assert.ok(usagePlan.some((line) => line.includes("idx_provider_usage_user")), `usage plan: ${usagePlan.join(" | ")}`);
    } finally {
      store.close();
    }
  });
});
