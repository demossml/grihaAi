import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CostGuard, ToolRegistryService } from "../../src/services/governance/GovernanceService.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function dbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "governance-"));
  dirs.push(dir);
  return path.join(dir, "governance.sqlite");
}

describe("CostGuard", () => {
  it("records monthly spend and reports budget alerts/allow state", () => {
    const guard = new CostGuard(dbPath(), () => new Date("2026-12-17T12:00:00.000Z"));
    guard.recordSpend({ workspaceId: "w1", costCents: 300, occurredAt: "2026-11-30T23:00:00.000Z" });
    guard.recordSpend({ workspaceId: "w1", costCents: 850, occurredAt: "2026-12-01T00:00:00.000Z" });
    guard.recordSpend({ workspaceId: "w2", costCents: 9999, occurredAt: "2026-12-02T00:00:00.000Z" });

    assert.equal(guard.monthlySpendCents("w1"), 850);
    guard.setBudget("w1", 1000);
    const status = guard.checkBudget("w1");
    assert.equal(status.spentCents, 850);
    assert.equal(status.percent, 85);
    assert.equal(status.allowed, true);
    assert.equal(status.alert, "budget_80pct");

    guard.recordSpend({ workspaceId: "w1", costCents: 200, occurredAt: "2026-12-10T00:00:00.000Z" });
    const blocked = guard.checkBudget("w1");
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.alert, "budget_100pct");
    guard.close();
  });
});

describe("ToolRegistryService", () => {
  it("enforces approval/workspace and writes audit records", () => {
    const registry = new ToolRegistryService(dbPath());
    assert.equal(registry.authorize({ toolName: "unknown_tool", userId: "u1" }).allowed, true);

    const noApproval = registry.authorize({ toolName: "system_update", userId: "u1" });
    assert.equal(noApproval.allowed, false);
    assert.equal(noApproval.requiresApproval, true);
    assert.equal(noApproval.reason, "approval_required");

    const approved = registry.authorize({ toolName: "system_update", userId: "u1", hasApproval: true });
    assert.equal(approved.allowed, true);

    registry.register({
      toolName: "scoped_tool",
      provider: "internal",
      scopes: ["read"],
      risk: "low",
      requiresApproval: false,
      workspaceIds: ["w1"],
      enabled: true,
    });
    assert.equal(registry.authorize({ toolName: "scoped_tool", workspaceId: "w1" }).allowed, true);
    assert.equal(registry.authorize({ toolName: "scoped_tool", workspaceId: "w2" }).reason, "workspace_not_allowed");
    assert.equal(registry.list("w1").some((t) => t.toolName === "scoped_tool"), true);
    assert.equal(registry.list("w2").some((t) => t.toolName === "scoped_tool"), false);
    const audit = registry.listAudit(20);
    assert.ok(audit.some((a) => a.toolName === "system_update" && a.decision === "require_approval"));
    assert.ok(audit.some((a) => a.toolName === "system_update" && a.decision === "allow"));
    registry.close();
  });
});
