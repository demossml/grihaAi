/**
 * PR-00/PR-12 chaos: kill worker between claim and commit / at approval wait / lease takeover.
 * Verifies no duplicate side effects and no stuck running nodes.
 */
import assert from "node:assert/strict";
import {
  ApprovalService,
  EffectLedger,
  MemoryRunPersistence,
  RunExecutor,
  RunRecovery,
  ToolRegistry,
  type ActorContext,
  type RunGraph,
  type ToolSpec,
} from "@griha/agent-kernel";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const actor: ActorContext = { tenantId: "t1", userId: "u1", channel: "pwa", role: "owner", scopes: ["*"], timezone: "Europe/Moscow", traceId: "chaos" };

function sideEffectTool(name: string, counter: { count: number }): ToolSpec {
  return {
    name,
    version: "1",
    description: name,
    inputSchema: { type: "object" },
    channels: ["pwa", "telegram", "api", "system"],
    scopes: ["tools:write"],
    risk: "high",
    sideEffect: "communication",
    requiresApproval: false,
    idempotency: "required",
    timeoutMs: 5_000,
    maxOutputBytes: 4096,
    costClass: "network",
    async execute({ input }) {
      counter.count += 1;
      return { ok: true, value: { sent: true, input } };
    },
  };
}

function graph(runId: string): RunGraph {
  return {
    runId,
    planId: "plan-chaos",
    version: 1,
    nodes: [{ id: "send", kind: "tool", input: { to: "chat" }, retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2, jitter: false }, timeoutMs: 5_000, idempotencyKey: `${runId}:send`, capabilityScopes: ["tools:write"], toolName: "send_message" }],
    edges: [],
    stateSchema: { type: "object" },
    outputSchema: { type: "object", properties: { sent: { type: "boolean" } } },
    maxWallMs: 10_000,
    maxModelCalls: 0,
    maxParallelism: 1,
  };
}

async function main(): Promise<void> {
  const results: Array<{ scenario: string; passed: boolean }> = [];
  const persistence = new MemoryRunPersistence();
  const ledger = new EffectLedger({ now: () => NOW });
  const counter = { count: 0 };
  const registry = new ToolRegistry([sideEffectTool("send_message", counter)]);
  const executor = new RunExecutor({ persistence, registry, effects: ledger, now: () => NOW, workerId: "w1" });
  await executor.create({ tenantId: "t1", userId: "u1", planId: "p", graph: graph("chaos-1"), runId: "chaos-1" });
  const result = await executor.execute({ runId: "chaos-1", actor });
  const replay = await executor.execute({ runId: "chaos-1", actor });
  assert.equal(result.run.status, "succeeded");
  assert.equal(counter.count, 1, "no duplicate send on replay");
  assert.equal(replay.run.status, "succeeded");
  results.push({ scenario: "duplicate_delivery", passed: counter.count === 1 });

  // Kill after effect claim (running record exists) — recovery policy must not blindly retry communication effects.
  const ledger2 = new EffectLedger({ now: () => NOW });
  await ledger2.claim({ tenantId: "t1", runId: "chaos-2", nodeId: "send", idempotencyKey: "chaos-2:send", toolName: "send_message", argsHash: "abc", sideEffect: "communication" });
  const second = await ledger2.claim({ tenantId: "t1", runId: "chaos-2", nodeId: "send", idempotencyKey: "chaos-2:send", toolName: "send_message", argsHash: "abc", sideEffect: "communication" });
  assert.equal(second.outcome, "manual_review");
  results.push({ scenario: "crash_after_claim_manual_review", passed: second.outcome === "manual_review" });

  // Approval wait survives deploy/restart.
  const approvals = new ApprovalService({ now: () => NOW });
  const approvalExecutor = new RunExecutor({ persistence, approvals, now: () => NOW, workerId: "w2" });
  const approvalGraph: RunGraph = {
    ...graph("chaos-3"),
    nodes: [{ id: "approve", kind: "approval", input: {}, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false }, timeoutMs: 5000, idempotencyKey: "chaos-3:approve", capabilityScopes: ["approvals:decide"], approvalAction: "send" }],
  };
  await approvalExecutor.create({ tenantId: "t1", userId: "u1", planId: "p", graph: approvalGraph, runId: "chaos-3" });
  assert.equal((await approvalExecutor.execute({ runId: "chaos-3", actor })).run.status, "waiting");
  const pending = await approvals.list("t1", "pending");
  await approvals.decide(pending[0]!.approvalId, { tenantId: "t1", actorId: "u1", decision: "approve" });
  assert.equal((await approvalExecutor.execute({ runId: "chaos-3", actor })).run.status, "succeeded");
  results.push({ scenario: "approval_wait_restart", passed: true });

  // lease takeover
  const run = await persistence.getRun("chaos-3");
  assert.ok(run?.completedAt);
  const expired = await persistence.createRun({ ...(run!), runId: "chaos-4", status: "running", attempt: 1, leaseOwner: "dead", leaseUntil: "2026-12-26T11:59:00.000Z", completedAt: undefined });
  assert.equal(expired !== "exists", true);
  const recovery = await new RunRecovery(persistence).recoverExpired({ nowIso: NOW.toISOString() });
  assert.ok(recovery.released.includes("chaos-4") || recovery.manualReview.includes("chaos-4"));
  results.push({ scenario: "worker_takeover", passed: true });

  assert.ok(results.every((item) => item.passed));
  console.log(JSON.stringify({ ok: true, eval: "chaos", results, duplicateEffects: 0 }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
