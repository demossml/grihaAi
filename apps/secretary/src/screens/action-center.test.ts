import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { actionCenterScreenHtml, artifactPreviewHtml } from "./action-center.js";
import { runDetailScreenHtml } from "./run-detail.js";
import { artifactsScreenHtml } from "./artifacts.js";
import type { ActionCenterSnapshot, RunDetail } from "../lib/run-stream.js";

const snapshot: ActionCenterSnapshot = {
  ok: true,
  runs: [
    { runId: "run_123456789012", tenantId: "t1", userId: "u1", planId: "plan-1", workflowName: "Отчёт", status: "waiting", attempt: 1, maxAttempts: 3, state: {}, createdAt: "2026-12-26T10:00:00.000Z", updatedAt: "2026-12-26T10:01:00.000Z", nodeCount: 2 },
    { runId: "run_failed", tenantId: "t1", userId: "u1", planId: "plan-2", status: "failed", attempt: 2, maxAttempts: 3, state: {}, error: "node_failed", createdAt: "2026-12-26T09:00:00.000Z", updatedAt: "2026-12-26T09:01:00.000Z", nodeCount: 1 },
  ],
  approvals: [{ id: "apr_1", source: "kernel", runId: "run_123456789012", nodeId: "approve", action: "workflow:send", status: "pending", reason: "Требуется подтверждение", createdAt: "2026-12-26T10:00:30.000Z" }],
  artifacts: [{ id: "art_1", tenantId: "t1", kind: "report", mime: "text/plain", sizeBytes: 42, sha256: "a".repeat(64), summary: "Отчёт", createdAt: "2026-12-26T10:02:00.000Z" }],
  items: [
    { id: "run_123456789012", type: "run", status: "waiting", title: "Отчёт", subtitle: "План plan-1 · узлов: 2", createdAt: "2026-12-26T10:00:00.000Z", updatedAt: "2026-12-26T10:01:00.000Z" },
    { id: "run_failed", type: "run", status: "failed", title: "Run run_failed", subtitle: "План plan-2 · узлов: 1", createdAt: "2026-12-26T09:00:00.000Z", updatedAt: "2026-12-26T09:01:00.000Z", error: "node_failed" },
    { id: "apr_1", type: "approval", status: "pending", title: "Подтверждение: workflow:send", subtitle: "Требуется подтверждение", createdAt: "2026-12-26T10:00:30.000Z", updatedAt: "2026-12-26T10:00:30.000Z", runId: "run_123456789012" },
    { id: "art_1", type: "artifact", status: "ready", title: "report (42 Б)", subtitle: "Отчёт", createdAt: "2026-12-26T10:02:00.000Z", updatedAt: "2026-12-26T10:02:00.000Z" },
  ],
  counts: { active: 1, waiting: 1, failed: 1, completed: 0, pendingApprovals: 1, artifacts: 1 },
};

describe("action center screens", () => {
  it("renders counts, runs, approvals and artifact controls", () => {
    const html = actionCenterScreenHtml({ snapshot, loading: false, tab: "all" });
    assert.match(html, /Центр действий/);
    assert.match(html, /Отчёт/);
    assert.match(html, /data-action="run-open"/);
    assert.match(html, /data-action="run-pause"/);
    assert.match(html, /data-action="run-resume"/);
    assert.match(html, /data-action="approval-approve"/);
    assert.match(html, /data-action="artifact-open"/);
    assert.match(html, /node_failed/);
    const runsOnly = actionCenterScreenHtml({ snapshot, loading: false, tab: "runs" });
    assert.equal(runsOnly.includes("data-action=\"artifact-open\""), false);
    const approvalsOnly = actionCenterScreenHtml({ snapshot, loading: false, tab: "approvals" });
    assert.match(approvalsOnly, /workflow:send/);
  });

  it("renders run detail with nodes, effects and controls", () => {
    const detail: RunDetail = {
      ...snapshot.runs[0]!,
      nodes: [
        { runId: "run_123456789012", nodeId: "prepare", status: "succeeded", attempt: 1, output: { ok: true }, updatedAt: "2026-12-26T10:00:10.000Z" },
        { runId: "run_123456789012", nodeId: "approve", status: "waiting", attempt: 1, error: "approval_pending", updatedAt: "2026-12-26T10:00:20.000Z" },
      ],
      effects: [{ effectId: "eff_1", runId: "run_123456789012", nodeId: "prepare", toolName: "task_create", sideEffect: "local", status: "committed", createdAt: "2026-12-26T10:00:09.000Z", committedAt: "2026-12-26T10:00:10.000Z" }],
    };
    const html = runDetailScreenHtml({ detail, loading: false });
    assert.match(html, /approve/);
    assert.match(html, /approval_pending/);
    assert.match(html, /task_create/);
    assert.match(html, /data-action="run-resume"/);
    assert.match(html, /data-action="run-cancel"/);
    assert.match(html, /data-action="action-center-open"/);
  });

  it("renders artifacts list and preview with the configured API base", () => {
    const html = artifactsScreenHtml({ artifacts: snapshot.artifacts, apiBase: "/pult/api/app" });
    assert.match(html, /Артефакты/);
    assert.match(html, /data-action="artifact-open"/);
    assert.match(html, /data-action="artifact-delete"/);
    assert.match(html, /href="\/pult\/api\/app\/artifacts\/art_1\?raw=1"/);
    const preview = artifactPreviewHtml({ artifact: snapshot.artifacts[0]!, text: "hello", onList: true, apiBase: "/pult/api/app" });
    assert.match(preview, /hello/);
    assert.match(preview, /\/pult\/api\/app\/artifacts\/art_1\?raw=1/);
  });
});
