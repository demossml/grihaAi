import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { ApprovalService } from "../../.pi/extensions/approval-gate/ApprovalService.js";

describe("canonical approvals adapter", () => {
  it("writes mapped Telegram approvals and policies to secretary.sqlite", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "canonical-approvals-"));
    const oldHome = process.env.GRISH_AI_HOME;
    const oldMode = process.env.GRIHA_CANONICAL_APPROVALS;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CANONICAL_APPROVALS = "enforce";
    const svc = new ApprovalService(path.join(home, "approvals.sqlite"));
    try {
      const initial = openSecretaryStore();
      const owner = initial.ensureOwner("777001", "Owner");
      initial.close();

      svc.init();
      const req = svc.createRequest({
        userId: "777001",
        sessionId: "tg-session",
        action: "invoice.pay",
        actionClass: "SIDE_EFFECT",
        target: "invoice-1",
        args: { amount: 100, currency: "RUB" },
      });
      assert.equal(req.userId, "777001");
      assert.equal(req.status, "pending");

      const store = openSecretaryStore();
      const row = store.db.prepare(`SELECT * FROM app_approvals WHERE id = ?`).get(req.id) as Record<string, unknown> | undefined;
      assert.ok(row);
      assert.equal(row.user_id, owner.id);
      assert.equal(row.tool_name, "invoice.pay");
      store.close();

      assert.equal(svc.listPending("777001").length, 1);
      assert.equal(svc.approve(req.id, "777001").ok, true);
      assert.equal(svc.consumeActionForActor(req.id, "777001", { action: "invoice.pay", args: { amount: 100, currency: "RUB" }, target: "invoice-1" }).ok, true);
      assert.equal(svc.consumeActionForActor(req.id, "777001", { action: "invoice.pay", args: { amount: 100, currency: "RUB" }, target: "invoice-1" }).code, "NOT_APPROVED");

      const policy = svc.setPolicy({
        userId: "777001",
        scope: "global",
        financial: { currency: "RUB", autoApproveBelow: 500 },
      });
      assert.equal(policy.userId, "777001");
      assert.equal(svc.getPolicy("777001")?.autoApproveBelow, 500);
    } finally {
      svc.close();
      if (oldHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = oldHome;
      if (oldMode === undefined) delete process.env.GRIHA_CANONICAL_APPROVALS;
      else process.env.GRIHA_CANONICAL_APPROVALS = oldMode;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("shows a PWA-created canonical approval to the Telegram ApprovalService", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "canonical-cross-"));
    const oldHome = process.env.GRISH_AI_HOME;
    const oldMode = process.env.GRIHA_CANONICAL_APPROVALS;
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_CANONICAL_APPROVALS = "enforce";
    const svc = new ApprovalService(path.join(home, "approvals.sqlite"));
    try {
      const initial = openSecretaryStore();
      const owner = initial.ensureOwner("777002", "Owner");
      const approval = initial.createApproval({
        tenantId: owner.tenantId,
        userId: owner.id,
        toolName: "invoice.pay",
        actionHash: "hash-1",
        risk: "medium",
      });
      initial.close();
      svc.init();
      const pending = svc.listPending("777002");
      assert.ok(pending.some((item) => item.id === approval.id));
      assert.equal(svc.approve(approval.id, "777002").ok, true);
    } finally {
      svc.close();
      if (oldHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = oldHome;
      if (oldMode === undefined) delete process.env.GRIHA_CANONICAL_APPROVALS;
      else process.env.GRIHA_CANONICAL_APPROVALS = oldMode;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("falls back to legacy approvals.sqlite for unmapped users", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-approvals-"));
    const oldHome = process.env.GRISH_AI_HOME;
    process.env.GRISH_AI_HOME = home;
    const svc = new ApprovalService(path.join(home, "approvals.sqlite"));
    try {
      svc.init();
      const req = svc.createRequest({
        userId: "999999",
        sessionId: "legacy-session",
        action: "send_report",
        actionClass: "SIDE_EFFECT",
      });
      assert.equal(req.userId, "999999");
      assert.equal(svc.get(req.id)?.action, "send_report");
    } finally {
      svc.close();
      if (oldHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = oldHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
