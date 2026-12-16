import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApprovalService } from "../../.pi/extensions/approval-gate/ApprovalService.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("approval consumption", () => {
  it("consumeAction verifies, consumes once, and rejects replay", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-consume-"));
    dirs.push(dir);
    const svc = new ApprovalService(path.join(dir, "approvals.sqlite"));
    svc.init();
    const req = svc.createRequest({
      userId: "u1",
      sessionId: "s1",
      action: "send_payment",
      actionClass: "SIDE_EFFECT",
      target: "chat:1",
      args: { amount: 50 },
    });
    assert.equal(svc.approve(req.id, "u1").ok, true);
    const first = svc.consumeAction(req.id, {
      action: "send_payment",
      target: "chat:1",
      args: { amount: 50 },
    });
    assert.equal(first.ok, true);
    const replay = svc.consumeAction(req.id, {
      action: "send_payment",
      target: "chat:1",
      args: { amount: 50 },
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, "NOT_APPROVED");
    assert.equal(svc.get(req.id)?.status, "consumed");
    svc.close();
  });
});
