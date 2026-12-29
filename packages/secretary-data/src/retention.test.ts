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

  it("keeps the audit chain verifiable after retention trims the head", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("777000333", "Owner");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "old.one" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "old.two" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "old.three" });
      now = new Date("2026-06-01T00:00:00.000Z");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "new.one" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "new.two" });

      const result = store.cleanupRetention({ now, auditDays: 90, turnEventsDays: 30, usageDays: 30, jobsDays: 30, notificationsDays: 30 });
      assert.equal(result.auditEvents, 3);

      const verify = store.verifyAuditChain();
      assert.equal(verify.ok, true);
      assert.equal(verify.checked, 2);
      assert.equal(verify.brokenAt, null);
      assert.equal(typeof verify.trimmedFromId, "number");

      store.db.prepare(`UPDATE audit_events SET action = 'tampered' WHERE id = (SELECT MAX(id) FROM audit_events)`).run();
      assert.equal(store.verifyAuditChain().ok, false);
    } finally {
      store.close();
    }
  });

  it("removes prompt contexts of expired turns and stale tool packs", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("777000222", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "old-context" });
      store.setTurnPromptContext({ turnId: turn.turn.id, tenantId: owner.tenantId, conversationId: conv.id, content: "volatile prompt" });
      store.setConversationToolPack({ conversationId: conv.id, tenantId: owner.tenantId, packs: ["core"], tools: ["task_list"] });
      store.finishTurn(turn.turn.id, "completed");
      now = new Date("2026-06-01T00:00:00.000Z");
      const result = store.cleanupRetention({ now, turnsDays: 30, messagesDays: 30 });
      assert.ok(result.promptContexts >= 1);
      assert.equal(store.getTurnPromptContext(turn.turn.id, owner.tenantId), null);
    } finally {
      store.close();
    }
  });
});

describe("SecretaryStore retention safety", () => {
  it("does not wipe categories when env retention is zero", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    const envKeys = [
      "GRIHA_RETENTION_TURN_EVENTS_DAYS",
      "GRIHA_RETENTION_AUDIT_DAYS",
      "GRIHA_RETENTION_USAGE_DAYS",
      "GRIHA_RETENTION_JOBS_DAYS",
      "GRIHA_RETENTION_NOTIFICATIONS_DAYS",
      "GRIHA_RETENTION_MESSAGES_DAYS",
      "GRIHA_RETENTION_CONVERSATION_EVENTS_DAYS",
      "GRIHA_RETENTION_TURNS_DAYS",
      "GRIHA_RETENTION_ATTACHMENTS_DAYS",
    ];
    const previous = new Map(envKeys.map((key) => [key, process.env[key]]));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "zero-turn" });
      store.appendEvent(turn.turn.id, "message.delta", { text: "old" });
      store.finishTurn(turn.turn.id, "completed");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "keep.audit" });
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, inputTokens: 1, outputTokens: 1 });
      const job = store.createJob({ tenantId: owner.tenantId, userId: owner.id, kind: "noop" });
      store.finishJob(job.id, "completed");
      const note = store.createNotification({
        tenantId: owner.tenantId,
        userId: owner.id,
        kind: "system",
        channels: ["webpush"],
        payload: { title: "keep", body: "keep" },
        idempotencyKey: "keep-note",
      });
      store.finishNotification(note.notification.id, "delivered");
      for (const key of envKeys) process.env[key] = "0";
      now = new Date("2026-06-01T00:00:00.000Z");
      const result = store.cleanupRetention({ now });
      assert.equal(result.turnEvents, 0);
      assert.equal(result.auditEvents, 0);
      assert.equal(result.providerUsage, 0);
      assert.equal(result.backgroundJobs, 0);
      assert.equal(result.notifications, 0);
      assert.equal(store.listAudit({ tenantId: owner.tenantId, limit: 10 }).length, 1);
      assert.equal(store.listEvents(turn.turn.id).length, 1);
      assert.ok(store.getJob(job.id));
      assert.equal(store.listNotifications(owner.tenantId, owner.id).length, 1);
    } finally {
      for (const key of envKeys) {
        const value = previous.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      store.close();
    }
  });

  it("keeps attachments referenced by surviving messages and removes orphans", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-retention-keep-"));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const keptFile = path.join(dir, "kept.bin");
      fs.writeFileSync(keptFile, "keep");
      store.createAttachment({
        id: "att_keep",
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "kept.bin",
        mime: "application/octet-stream",
        kind: "file",
        sizeBytes: 4,
        path: keptFile,
      });
      now = new Date("2026-02-15T00:00:00.000Z");
      store.appendMessage({ conversationId: conv.id, role: "user", content: "with file", attachments: [{ id: "att_keep", kind: "file", mime: "application/octet-stream", url: "/api/app/attachments/att_keep", name: "kept.bin", sizeBytes: 4 }] });
      now = new Date("2026-03-01T00:00:00.000Z");
      const result = store.cleanupRetention({ now, messagesDays: 30, attachmentsDays: 30 });
      assert.equal(result.attachments, 0);
      assert.ok(store.getAttachment("att_keep"));
      assert.equal(fs.existsSync(keptFile), true);
      now = new Date("2026-04-01T00:00:00.000Z");
      const afterMessageExpiry = store.cleanupRetention({ now, messagesDays: 30, attachmentsDays: 0 });
      assert.equal(afterMessageExpiry.messages, 1);
      assert.equal(afterMessageExpiry.attachments, 1);
      assert.equal(store.getAttachment("att_keep"), null);
      assert.equal(fs.existsSync(keptFile), false);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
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

describe("SecretaryStore retention: audit chain integrity (TST-02)", () => {
  it("keeps verifyAuditChain ok after retention removes old audit rows", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("777000333", "Owner");
      for (const action of ["audit.one", "audit.two", "audit.three"]) {
        store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action });
      }
      assert.equal(store.verifyAuditChain().ok, true);
      now = new Date("2026-06-01T00:00:00.000Z");
      const result = store.cleanupRetention({ now, auditDays: 30 });
      assert.ok(result.auditEvents >= 1, "old audit rows must be removed by retention");
      const after = store.verifyAuditChain();
      assert.equal(after.ok, true, `audit chain must stay verifiable after retention (brokenAt=${after.brokenAt})`);
    } finally {
      store.close();
    }
  });

  it("detects a tampered audit row after retention", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const store = openSecretaryStore(":memory:", () => now);
    try {
      const owner = store.ensureOwner("777000334", "Owner");
      for (const action of ["audit.one", "audit.two", "audit.three"]) {
        store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action });
      }
      // Keep one recent row so the post-retention tamper actually updates a surviving row.
      now = new Date("2026-05-31T00:00:00.000Z");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "audit.recent" });
      now = new Date("2026-06-01T00:00:00.000Z");
      store.cleanupRetention({ now, auditDays: 30 });
      const db = (store as unknown as {
        db: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } };
      }).db;
      db.prepare("UPDATE audit_events SET meta_json = ? WHERE id = (SELECT MAX(id) FROM audit_events)").run('{"tampered":true}');
      const after = store.verifyAuditChain();
      assert.equal(after.ok, false, "tampered meta must break the audit chain");
    } finally {
      store.close();
    }
  });
});
