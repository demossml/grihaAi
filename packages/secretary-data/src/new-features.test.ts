import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildFeedbackCandidates } from "./feedback-candidates.js";
import { openSecretaryStore } from "./store.js";

describe("audit chain, voice, feedback, skills registry", () => {
  it("chains audits and detects tampering", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("7770001", "Owner");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "a.one", meta: { n: 1 } });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "a.two", meta: { n: 2 } });
      const first = store.verifyAuditChain();
      assert.equal(first.ok, true);
      assert.equal(first.checked, 2);
      store.db.prepare(`UPDATE audit_events SET action = 'tampered' WHERE id = (SELECT MAX(id) FROM audit_events)`).run();
      const broken = store.verifyAuditChain();
      assert.equal(broken.ok, false);
      assert.ok(broken.brokenAt !== null);
    } finally {
      store.close();
    }
  });

  it("detects deleted or wiped audit tail rows", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("7770003", "Owner");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "t.one" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "t.two" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "t.three" });
      assert.equal(store.verifyAuditChain().ok, true);

      store.db.prepare(`DELETE FROM audit_events WHERE id = (SELECT MAX(id) FROM audit_events)`).run();
      const afterDelete = store.verifyAuditChain();
      assert.equal(afterDelete.ok, false);
      assert.equal(afterDelete.headVerified, false);

      const store2 = openSecretaryStore(":memory:");
      try {
        const owner2 = store2.ensureOwner("7770004", "Owner");
        store2.appendAudit({ tenantId: owner2.tenantId, userId: owner2.id, action: "w.one" });
        store2.appendAudit({ tenantId: owner2.tenantId, userId: owner2.id, action: "w.two" });
        store2.db.prepare(`UPDATE audit_events SET row_hash = NULL WHERE id = (SELECT MAX(id) FROM audit_events)`).run();
        assert.equal(store2.verifyAuditChain().ok, false);
      } finally {
        store2.close();
      }
    } finally {
      store.close();
    }
  });

  it("verifyAuditChain fails when all row hashes are blank", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("7770009", "Owner");
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "a.one" });
      store.appendAudit({ tenantId: owner.tenantId, userId: owner.id, action: "a.two" });
      store.db.prepare(`UPDATE audit_events SET row_hash = ''`).run();
      const strict = store.verifyAuditChain();
      assert.equal(strict.ok, false);
      assert.equal(strict.legacyRows, 2);
      assert.equal(strict.brokenAt, null);
      const relaxed = store.verifyAuditChain({ allowLegacy: true });
      assert.equal(relaxed.ok, true);
    } finally {
      store.close();
    }
  });

  it("scopes brokenAt to the caller tenant", () => {
    const store = openSecretaryStore(":memory:");
    try {
      // appendAudit() accepts arbitrary tenant ids (see store.test.ts:87) — no tenants row needed.
      store.appendAudit({ tenantId: "tenant-a", userId: "ua", action: "a.one" });
      store.appendAudit({ tenantId: "tenant-b", userId: "ub", action: "b.one" });
      store.appendAudit({ tenantId: "tenant-b", userId: "ub", action: "b.two" });
      store.db.prepare(`UPDATE audit_events SET action = 'tampered' WHERE id = (SELECT MAX(id) FROM audit_events)`).run();

      const foreign = store.verifyAuditChain({ tenantId: "tenant-a" });
      assert.equal(foreign.ok, false);
      assert.equal(foreign.brokenAt, null);
      assert.equal(foreign.brokenOutsideScope, true);

      const own = store.verifyAuditChain({ tenantId: "tenant-b" });
      assert.equal(own.ok, false);
      assert.equal(typeof own.brokenAt, "number");
    } finally {
      store.close();
    }
  });

  it("stores voice settings, feedback and observability summary", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("7770002", "Owner");
      assert.deepEqual(store.setVoiceSettings(owner.id, { voice: "nova", speed: 1.3 }), { voice: "nova", speed: 1.3 });
      assert.deepEqual(store.getVoiceSettings(owner.id), { voice: "nova", speed: 1.3 });
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "personal" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "fb-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", authorId: owner.id, content: "вопрос" });
      const assistantMessage = store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "assistant", content: "ответ полностью" });
      assert.equal(store.updateAssistantMessageContent({ id: assistantMessage.id, tenantId: owner.tenantId, content: "ответ" }), true);
      assert.equal(store.getMessage(assistantMessage.id)?.content, "ответ");
      assert.equal(store.updateAssistantMessageContent({ id: assistantMessage.id, tenantId: "other-tenant", content: "чужой" }), false);
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, turnId: turn.id, model: "mock", inputTokens: 10, outputTokens: 5, costUsd: 0.01, latencyMs: 100, ttftMs: 20 });
      const fb = store.recordTurnFeedback({ tenantId: owner.tenantId, userId: owner.id, turnId: turn.id, rating: 1, note: "good" });
      assert.equal(fb.rating, 1);
      assert.equal(store.recordTurnFeedback({ tenantId: owner.tenantId, userId: owner.id, turnId: turn.id, rating: -1 }).rating, -1);
      const candidates = store.listTurnFeedbackCandidates({ limit: 10 });
      assert.equal(candidates[0]?.turnId, turn.id);
      assert.equal(candidates[0]?.userMessage, "вопрос");
      assert.equal(candidates[0]?.assistantMessage, "ответ");
      const payload = buildFeedbackCandidates(candidates, "2026-12-24T00:00:00.000Z");
      assert.equal(payload.version, 1);
      assert.equal(payload.source, "turn_feedback");
      assert.equal(payload.generatedAt, "2026-12-24T00:00:00.000Z");
      assert.equal(payload.items[0]?.approved, false);
      assert.equal(payload.items[0]?.scenario.id, `feedback-${candidates[0]!.id}`);
      assert.equal(payload.items[0]?.scenario.user, "вопрос");
      assert.equal(store.listTurnFeedbackCandidates({ tenantId: owner.tenantId, userId: owner.id, rating: -1 }).length, 1);
      const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
      store.setSpaceSkillEnabled(space.id, "demo", false, owner.id);
      assert.equal(store.listSpaceSkillSettings(space.id).demo, false);
      const summary = store.getObservabilitySummary(owner.tenantId, owner.id);
      assert.equal(summary.usage.calls, 1);
      assert.equal(summary.usage.totalTokens, 15);
      assert.equal(summary.usage.avgLatencyMs, 100);
      assert.equal(summary.usage.avgTtftMs, 20);
      assert.equal(summary.feedback.count, 1);
      assert.equal(summary.feedback.negative, 1);
    } finally {
      store.close();
    }
  });

  it("observability summary honours since/until windows for tools and feedback", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("7770005", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "personal" });
      const turnOld = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "obs-old" }).turn;
      const turnNew = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "obs-new" }).turn;
      const oldEvent = store.appendEvent(turnOld.id, "tool.finished", { ok: true });
      const newEvent = store.appendEvent(turnNew.id, "tool.finished", { ok: true });
      const oldFeedback = store.recordTurnFeedback({ tenantId: owner.tenantId, userId: owner.id, turnId: turnOld.id, rating: 1 });
      const newFeedback = store.recordTurnFeedback({ tenantId: owner.tenantId, userId: owner.id, turnId: turnNew.id, rating: -1 });
      store.db.prepare(`UPDATE turn_events SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`).run(oldEvent.id);
      store.db.prepare(`UPDATE turn_events SET created_at = '2026-12-29T10:00:00.000Z' WHERE id = ?`).run(newEvent.id);
      store.db.prepare(`UPDATE turn_feedback SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`).run(oldFeedback.id);
      store.db.prepare(`UPDATE turn_feedback SET created_at = '2026-12-29T10:00:00.000Z' WHERE id = ?`).run(newFeedback.id);
      const since = store.getObservabilitySummary(owner.tenantId, owner.id, { since: "2026-01-01T00:00:00.000Z" });
      assert.equal(since.tools.events, 1, "old tool events must be outside the since window");
      assert.equal(since.feedback.count, 1, "old feedback must be outside the since window");
      assert.equal(since.feedback.negative, 1);
      const until = store.getObservabilitySummary(owner.tenantId, owner.id, { until: "2021-01-01T00:00:00.000Z" });
      assert.equal(until.tools.events, 1, "new tool events must be outside the until window");
      assert.equal(until.feedback.count, 1);
      assert.equal(until.feedback.positive, 1);
    } finally {
      store.close();
    }
  });

  it("observability summary honours since/until and billing_user_id", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("7770006", "Owner");
      const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "77700061", displayName: "Emp", role: "employee" });
      store.recordUsage({ tenantId: owner.tenantId, userId: employee.id, billingUserId: owner.id, model: "group", inputTokens: 30, outputTokens: 3 });
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, model: "old", inputTokens: 100, outputTokens: 10 });
      store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, model: "new", inputTokens: 200, outputTokens: 20 });
      store.db.prepare(`UPDATE provider_usage SET created_at = '2026-12-29T10:00:00.000Z' WHERE model IN ('group','new')`).run();
      store.db.prepare(`UPDATE provider_usage SET created_at = '2020-01-01T00:00:00.000Z' WHERE model = 'old'`).run();

      const full = store.getObservabilitySummary(owner.tenantId, owner.id);
      assert.equal(full.usage.calls, 3, "group spend billed to the owner is included in reports");
      assert.equal(store.getTokenEfficiencyReport({ tenantId: owner.tenantId, userId: owner.id }).calls, 3);

      const since = store.getObservabilitySummary(owner.tenantId, owner.id, { since: "2026-01-01T00:00:00.000Z" });
      assert.equal(since.usage.calls, 2, "since cuts the old call but keeps the billing-attributed group call");
      const until = store.getObservabilitySummary(owner.tenantId, owner.id, { until: "2021-01-01T00:00:00.000Z" });
      assert.equal(until.usage.calls, 1, "until cuts the new calls");
    } finally {
      store.close();
    }
  });

  it("stores skill import plans and registry records", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("7770003", "Owner");
      const plan = store.createSkillImportPlan({
        id: "plan-1",
        tenantId: owner.tenantId,
        userId: owner.id,
        source: "github",
        repo: "owner/repo",
        commitSha: "abc",
        path: "skills/demo",
        name: "demo",
        manifestHash: "mh",
        planHash: "ph",
        planJson: { name: "demo" },
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      assert.equal(plan.status, "prepared");
      store.markSkillImportPlan("plan-1", "applied");
      assert.equal(store.getSkillImportPlan("plan-1", owner.tenantId, owner.id)?.status, "applied");
      store.upsertSkillRegistry({ name: "demo", source: "github", repo: "owner/repo", trustTier: "unreviewed", manifestHash: "mh", requiredCapabilities: ["tools:read"] });
      assert.equal(store.getSkillRegistry("demo")?.requiredCapabilitiesJson, '["tools:read"]');
      assert.equal(store.listSkillRegistry().length, 1);
      assert.equal(store.deleteSkillRegistry("demo"), true);
    } finally {
      store.close();
    }
  });
});
