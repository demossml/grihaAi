import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  automationsScreenHtml,
  emptyControlState,
  governanceScreenHtml,
  plansScreenHtml,
  workspaceOpsScreenHtml,
} from "./control.js";

describe("control center screens", () => {
  it("renders automation, goal, plan, governance and workspace forms/actions", () => {
    const html = automationsScreenHtml({
      automations: [{ id: "a1", name: "Morning", trigger_type: "schedule", enabled: 1, timezone: "UTC" }],
      goals: [{ id: "g1", title: "Report", objective: "Prepare report", status: "active" }],
      progress: { tasks: { total: 2, open: 1 }, goals: { total: 1, active: 1 }, automations: { total: 1, enabled: 1 }, usage: { calls: 3, inputTokens: 100, cacheHitRate: 0.5, totalCostUsd: 0.01, retries: 0 } },
    });
    assert.match(html, /data-action="control-automation-create"/);
    assert.match(html, /data-action="control-automation-action" data-id="a1" data-op="pause"/);
    assert.match(html, /data-action="control-goal-action" data-id="g1"/);
    assert.match(html, /cache hit: 50.0%/);
  });

  it("shows approval buttons for pending plans and profile form", () => {
    const html = plansScreenHtml({
      plans: [{ id: "p1", title: "Plan", goal: "Goal", status: "pending_approval" }],
      profiles: [{ id: "ag1", name: "Analyst", model_role: "main", instructions: "Analyze" }],
      workspaces: [{ id: "w1", name: "Repo", path: "/tmp/repo" }],
    });
    assert.match(html, /data-action="control-plan-action" data-id="p1" data-op="approve"/);
    assert.match(html, /data-action="control-plan-action" data-id="p1" data-op="reject"/);
    assert.match(html, /data-action="control-profile-create"/);
    assert.match(html, /Analyst/);
  });

  it("renders governance and workspace operations forms", () => {
    const governance = governanceScreenHtml({
      hooks: [{ id: "h1", name: "Block", event: "PreToolUse" }],
      plugins: [{ name: "demo", version: "1.0.0", status: "enabled" }],
      permissionProfiles: [{ id: "pp1", name: "Smart", mode: "smart", max_risk_auto: "low" }],
      guardianReviews: [{ id: "gr1", approval_id: "ap1", mode: "shadow", decision: "escalate", confidence: 0.8 }],
      runtimeProfiles: [{ id: "rp1", name: "Default", enabled: 1 }],
      policySets: [{ id: "ps1", name: "Rules", version: 1, enabled: 1 }],
      cachePolicies: [{ id: "cp1", provider_kind: "deepseek", version: 1 }],
    });
    assert.match(governance, /data-action="control-hook-create"/);
    assert.match(governance, /data-action="control-plugin-install"/);
    assert.match(governance, /data-action="control-guardian-run"/);
    assert.match(governance, /data-action="control-runtime-create"/);
    assert.match(governance, /data-action="control-policy-create"/);
    assert.match(governance, /data-action="control-cache-create"/);

    const workspaceOps = workspaceOpsScreenHtml({
      workspaces: [{ id: "w1", name: "Repo", path: "/tmp/repo" }],
      selectedWorkspaceId: "w1",
      tasks: [{ id: "t1", workspace_id: "w1", title: "Fix", status: "todo" }],
      watchRules: [{ id: "wr1", workspace_id: "w1", path_glob: "**/*.ts", marker: "AI!" }],
      qaRuns: [{ id: "qa1", skill: "qa", target: "http://localhost", status: "completed" }],
    });
    assert.match(workspaceOps, /data-action="control-task-create"/);
    assert.match(workspaceOps, /data-action="control-watch-scan"/);
    assert.match(workspaceOps, /data-action="control-qa-run"/);
    assert.deepEqual(emptyControlState().automations, []);
  });
});
