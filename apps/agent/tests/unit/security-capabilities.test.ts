/**
 * Capability-scoped sessions, approval action binding and regression rollback.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  clampToMode,
  evaluateToolCapability,
  narrowScopes,
  scopesForMode,
  setSessionScopes,
  getSessionScopes,
  clearSessionScopes,
} from "../../src/runtime/security/capabilities.js";
import {
  approvalActionHash,
  verifyApprovalForAction,
} from "../../src/runtime/security/approval-binding.js";
import { ApprovalService } from "../../.pi/extensions/approval-gate/ApprovalService.js";
import { SkillQualityTracker } from "../../src/runtime/learning/quality.js";
import { detectRegression, evaluateCandidateAgainstBaseline } from "../../src/runtime/learning/skill-evaluation.js";
import { maybeRollbackOnRegression } from "../../src/runtime/learning/regression.js";

describe("capabilities & approval binding", () => {
  it("delegation only narrows scopes and clamps to mode ceiling", () => {
    const parent = scopesForMode("full");
    const child = narrowScopes(parent, ["chat:read", "system:update", "tools:exec"]);
    assert.deepEqual(child, ["chat:read", "system:update", "tools:exec"]);
    const clamped = clampToMode(child, "standard");
    assert.deepEqual(clamped, ["chat:read", "system:update"]);
  });

  it("tool capability enforcement blocks missing scope and session registry round-trips", () => {
    assert.equal(evaluateToolCapability("system_update", ["chat:read"]).allow, false);
    assert.equal(evaluateToolCapability("system_update", ["system:update"]).allow, true);
    assert.equal(evaluateToolCapability("cli_tools_list", ["tools:read"]).allow, true);
    assert.equal(evaluateToolCapability("cli_install_apply", ["tools:read"]).allow, false);
    assert.equal(evaluateToolCapability("cli_install_apply", ["tools:exec"]).allow, true);
    assert.equal(evaluateToolCapability("cli_fixture_echo", ["tools:exec"]).allow, true);
    setSessionScopes("sess-cap", ["chat:read"]);
    assert.deepEqual(getSessionScopes("sess-cap"), ["chat:read"]);
    clearSessionScopes("sess-cap");
    assert.equal(getSessionScopes("sess-cap"), undefined);
  });

  it("approval hash is deterministic and rejects mutated args or stale approvals", () => {
    const base = { action: "send_message", args: { b: 2, a: 1 }, target: "chat:1" };
    const reordered = { action: "send_message", args: { a: 1, b: 2 }, target: "chat:1" };
    const changed = { action: "send_message", args: { a: 1, b: 3 }, target: "chat:1" };
    assert.equal(approvalActionHash(base), approvalActionHash(reordered));
    assert.notEqual(approvalActionHash(base), approvalActionHash(changed));

    const hash = approvalActionHash(base);
    assert.equal(verifyApprovalForAction({ status: "approved", actionHash: hash }, hash).ok, true);
    assert.equal(
      verifyApprovalForAction({ status: "approved", actionHash: hash }, approvalActionHash(changed)).code,
      "ARGS_MISMATCH",
    );
    assert.equal(
      verifyApprovalForAction(
        { status: "approved", actionHash: hash, expiresAt: "2020-01-01T00:00:00Z" },
        hash,
        new Date("2026-01-01T00:00:00Z"),
      ).code,
      "EXPIRED",
    );
    assert.equal(verifyApprovalForAction({ status: "pending", actionHash: hash }, hash).code, "NOT_APPROVED");
  });

  it("ApprovalService binds approval to exact action/args/target", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-"));
    try {
      const svc = new ApprovalService(path.join(dir, "approvals.sqlite"));
      svc.init();
      const req = svc.createRequest({
        userId: "u1",
        sessionId: "s1",
        action: "payment",
        actionClass: "SIDE_EFFECT",
        target: "chat:1",
        args: { amount: 100 },
      });
      assert.ok(req.actionHash);
      assert.equal(svc.approve(req.id, "u1").ok, true);
      const ok = svc.verifyAction(req.id, {
        action: "payment",
        target: "chat:1",
        args: { amount: 100 },
      });
      assert.equal(ok.ok, true);
      const mismatch = svc.verifyAction(req.id, {
        action: "payment",
        target: "chat:1",
        args: { amount: 999 },
      });
      assert.equal(mismatch.ok, false);
      assert.equal(mismatch.code, "ARGS_MISMATCH");
      svc.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("skill regression and rollback", () => {
  it("detects regression by recent window drop and rolls back via injected handler", async () => {
    const tracker = new SkillQualityTracker();
    for (let i = 0; i < 8; i++) tracker.recordOutcome("core", true, i);
    for (let i = 0; i < 4; i++) tracker.recordOutcome("core", false, 100 + i);
    const regression = detectRegression("core", tracker, 0.9, { window: 4, minDrop: 0.3 });
    assert.equal(regression.regressed, true);
    let rolledTo = 0;
    const result = await maybeRollbackOnRegression({
      skillId: "core",
      tracker,
      baselineRate: 0.9,
      activeVersion: 2,
      window: 4,
      rollback: async (_skill, to) => {
        rolledTo = to;
        return { ok: true, message: `rolled back to v${to}` };
      },
    });
    assert.equal(result.regressed, true);
    assert.equal(result.rolledBack, true);
    assert.equal(rolledTo, 1);
  });

  it("candidate worse than baseline is rejected", () => {
    const tracker = new SkillQualityTracker();
    for (let i = 0; i < 5; i++) tracker.recordOutcome("core", i % 2 === 0, i);
    const result = evaluateCandidateAgainstBaseline("core", tracker, 0.9, 5);
    assert.equal(result.pass, false);
    assert.match(result.reason, /worse_than_baseline/);
  });
});
