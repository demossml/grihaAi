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
