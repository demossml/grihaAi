import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HandoffService } from "../../src/services/handoff/HandoffService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("HandoffService", () => {
  it("creates, assigns, tracks SLA and closes handoffs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-"));
    dirs.push(dir);
    let now = new Date("2026-12-17T10:00:00.000Z");
    const svc = new HandoffService(path.join(dir, "handoffs.sqlite"), () => now);
    const record = svc.create({
      workspaceId: "w1",
      chatId: "-1001",
      userId: "u1",
      reason: "billing question",
      slaMinutes: 30,
    });
    assert.equal(record.status, "open");
    assert.ok(record.slaDueAt);
    assert.equal(svc.list("-1001", "open").length, 1);

    now = new Date("2026-12-17T10:31:00.000Z");
    assert.equal(svc.overdue("-1001").length, 1);
    const assigned = svc.update(record.id, { status: "assigned", assignee: "owner" });
    assert.equal(assigned?.status, "assigned");
    assert.equal(assigned?.assignee, "owner");
    assert.equal(svc.stats("-1001").overdue, 1);

    const closed = svc.update(record.id, { status: "closed" });
    assert.equal(closed?.status, "closed");
    assert.equal(svc.stats("-1001").closed, 1);
    assert.equal(svc.overdue("-1001").length, 0);
    svc.close();
  });
});
