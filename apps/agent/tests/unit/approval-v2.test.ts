import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApprovalService } from "../../.pi/extensions/approval-gate/ApprovalService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeService(): ApprovalService {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-v2-"));
  dirs.push(dir);
  const svc = new ApprovalService(path.join(dir, "approvals.sqlite"));
  svc.init();
  return svc;
}

describe("ApprovalService v2", () => {
  it("persists chat/payload/resume state and consumes once with timestamp", () => {
    const svc = makeService();
    const req = svc.createRequest({
      userId: "u1",
      sessionId: "s1",
      action: "invoice.pay",
      actionClass: "SIDE_EFFECT",
      args: { amount: 500 },
      target: "invoice:1",
      chatId: "-100",
      payload: { preview: "Оплатить счёт" },
      resumeState: { step: "awaiting_approval", amount: 500 },
    });
    assert.equal(req.chatId, "-100");
    assert.deepEqual(req.payload, { preview: "Оплатить счёт" });
    assert.deepEqual(svc.getResumeState(req.id), { step: "awaiting_approval", amount: 500 });

    const updated = svc.saveResumeState(req.id, { step: "resume", amount: 500 });
    assert.deepEqual(updated?.resumeState, { step: "resume", amount: 500 });
    assert.equal(svc.approve(req.id, "u1").ok, true);

    const consumed = svc.consumeAction(req.id, {
      action: "invoice.pay",
      args: { amount: 500 },
      target: "invoice:1",
    });
    assert.equal(consumed.ok, true);
    const after = svc.get(req.id);
    assert.equal(after?.status, "consumed");
    assert.ok(after?.consumedAt);

    const replay = svc.consumeAction(req.id, {
      action: "invoice.pay",
      args: { amount: 500 },
      target: "invoice:1",
    });
    assert.equal(replay.ok, false);
    svc.close();
  });

  it("rejects consumption when action args changed", () => {
    const svc = makeService();
    const req = svc.createRequest({
      userId: "u1",
      sessionId: "s1",
      action: "send_payment",
      actionClass: "SIDE_EFFECT",
      args: { amount: 100 },
    });
    svc.approve(req.id, "u1");
    const mismatch = svc.consumeAction(req.id, {
      action: "send_payment",
      args: { amount: 101 },
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, "ARGS_MISMATCH");
    assert.equal(svc.get(req.id)?.status, "approved", "approval stays approved on mismatch");
    svc.close();
  });
});
