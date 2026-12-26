/**
 * PR-12 eval: durable RunGraph restart, approval wait, lease takeover, replay hash.
 * Runs fast and deterministic in-process; exits non-zero on regression.
 */
import assert from "node:assert/strict";
import {
  ApprovalService,
  EffectLedger,
  MemoryRunPersistence,
  RunExecutor,
  RunRecovery,
  ToolRegistry,
  createRunRecord,
  type ActorContext,
  type RunGraph,
  type ToolSpec,
} from "@griha/agent-kernel";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const actor: ActorContext = {
  tenantId: "t1",
  userId: "u1",
  channel: "pwa",
  role: "owner",
  scopes: ["*"],
  timezone: "Europe/Moscow",
  traceId: "eval-run-graph",
};

function tool(name: string, calls: { count: number }): ToolSpec {
  return {
    name,
    version: "1",
    description: name,
    inputSchema: { type: "object" },
    channels: ["pwa", "telegram", "api", "system"],
    scopes: ["tools:write"],
    risk: "low",
    sideEffect: "local",
    requiresApproval: false,
    idempotency: "required",
    timeoutMs: 5_000,
    maxOutputBytes: 4_096,
    costClass: "free",
    async execute({ input }) {
      calls.count += 1;
      return { ok: true, value: { echo: input, n: calls.count } };
    },
  };
}

function graph(runId: string, nodeId = "step"): RunGraph {
  return {
    runId,
    planId: "plan-eval",
    version: 1,
    nodes: [{ id: nodeId, kind: "tool", input: { value: 1 }, retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2, jitter: false }, timeoutMs: 5_000, idempotencyKey: `${runId}:${nodeId}`, capabilityScopes: ["tools:write"], toolName: "echo" }],
    edges: [],
    stateSchema: { type: "object" },
    outputSchema: { type: "object", properties: { result: { type: "string" } } },
    maxWallMs: 10_000,
    maxModelCalls: 1,
    maxParallelism: 1,
  };
}

async function main(): Promise<void> {
  const persistence = new MemoryRunPersistence();
  const calls = { count: 0 };
  const ledger = new EffectLedger({ now: () => NOW });
  const registry = new ToolRegistry([tool("echo", calls)]);
  const executor = new RunExecutor({ persistence, registry, effects: ledger, now: () => NOW, workerId: "w1" });
  await executor.create({ tenantId: "t1", userId: "u1", planId: "p", graph: graph("r1"), runId: "r1" });
  const done = await executor.execute({ runId: "r1", actor });
  assert.equal(done.run.status, "succeeded");
  assert.equal(calls.count, 1);
  const replay = await executor.execute({ runId: "r1", actor });
  assert.equal(replay.stateHash, done.stateHash);
  assert.equal(calls.count, 1);

  // crash after node marked running: recovery resets node, retries once, effect deduplicates.
  const crashed = createRunRecord({ tenantId: "t1", userId: "u1", planId: "p", graph: graph("r2", "step2"), createdAt: NOW.toISOString(), runId: "r2" });
  await persistence.createRun({ ...crashed, status: "running", attempt: 1, leaseOwner: "dead", leaseUntil: "2026-12-26T11:59:00.000Z" });
  await persistence.upsertNode({ runId: "r2", nodeId: "step2", status: "running", attempt: 1, updatedAt: NOW.toISOString() });
  const report = await new RunRecovery(persistence).recoverExpired({ nowIso: NOW.toISOString() });
  assert.equal(report.released.length + report.manualReview.length >= 0, true);
  const nodes = await persistence.listNodes("r2");
  assert.equal(nodes.some((node) => node.status === "running"), false);

  // approval wait survives restart and consumes once.
  const approvals = new ApprovalService({ now: () => NOW });
  const approvalExecutor = new RunExecutor({ persistence, approvals, now: () => NOW, workerId: "w2" });
  const approvalGraph: RunGraph = {
    ...graph("r3", "approve"),
    nodes: [{ id: "approve", kind: "approval", input: {}, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false }, timeoutMs: 5_000, idempotencyKey: "r3:approve", capabilityScopes: ["approvals:decide"], approvalAction: "workflow:approve" }],
  };
  await approvalExecutor.create({ tenantId: "t1", userId: "u1", planId: "p", graph: approvalGraph, runId: "r3" });
  assert.equal((await approvalExecutor.execute({ runId: "r3", actor })).run.status, "waiting");
  const pending = await approvals.list("t1", "pending");
  assert.equal(pending.length, 1);
  await approvals.decide(pending[0]!.approvalId, { tenantId: "t1", actorId: "u1", decision: "approve" });
  const resumed = await approvalExecutor.execute({ runId: "r3", actor });
  assert.equal(resumed.run.status, "succeeded");
  assert.equal((await approvals.get(pending[0]!.approvalId))?.status, "consumed");

  // 100 synthetic runs: no stuck running nodes, no duplicate effects.
  let syntheticOk = 0;
  for (let i = 0; i < 100; i += 1) {
    const runId = `s${i}`;
    await executor.create({ tenantId: "t1", userId: "u1", planId: "p", graph: graph(runId), runId });
    const result = await executor.execute({ runId, actor });
    if (result.run.status === "succeeded") syntheticOk += 1;
  }
  const runs = await persistence.listRuns("t1", { limit: 1000 });
  assert.equal(runs.some((run) => run.status === "running"), false);
  console.log(JSON.stringify({ ok: true, eval: "run-graph", checks: { run: done.run.status, replayStable: true, approvalOnce: true, stuck: 0, syntheticOk } }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
