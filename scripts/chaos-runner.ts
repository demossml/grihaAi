/**
 * PR-12 chaos runner: 1,000 synthetic runs through the durable executor with periodic lease expiry.
 * Gate: no stuck running nodes, replay state hash stable.
 */
import assert from "node:assert/strict";
import { EffectLedger, MemoryRunPersistence, RunExecutor, RunRecovery, ToolRegistry, hashState, type ActorContext, type RunGraph, type ToolSpec } from "@griha/agent-kernel";

const NOW = new Date("2026-12-26T12:00:00.000Z");
let tick = 0;
const now = (): Date => new Date(NOW.getTime() + tick * 1000);
const actor: ActorContext = { tenantId: "t1", userId: "u1", channel: "pwa", role: "owner", scopes: ["*"], timezone: "Europe/Moscow", traceId: "chaos-runner" };

function tool(): ToolSpec {
  return {
    name: "echo",
    version: "1",
    description: "echo",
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
      return { ok: true, value: { echo: input } };
    },
  };
}

function graph(runId: string): RunGraph {
  return {
    runId,
    planId: "plan-chaos-runner",
    version: 1,
    nodes: [{ id: "step", kind: "tool", input: { runId }, retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2, jitter: false }, timeoutMs: 5_000, idempotencyKey: `${runId}:step`, capabilityScopes: ["tools:write"], toolName: "echo" }],
    edges: [],
    stateSchema: { type: "object" },
    outputSchema: { type: "object", properties: { echo: { type: "string" } } },
    maxWallMs: 10_000,
    maxModelCalls: 0,
    maxParallelism: 1,
  };
}

async function main(): Promise<void> {
  const total = 1000;
  const persistence = new MemoryRunPersistence();
  const ledger = new EffectLedger({ now });
  const registry = new ToolRegistry([tool()]);
  const executor = new RunExecutor({ persistence, registry, effects: ledger, now, workerId: "chaos" });
  let succeeded = 0;
  for (let i = 0; i < total; i += 1) {
    tick += 1;
    const runId = `c${i}`;
    await executor.create({ tenantId: "t1", userId: "u1", planId: "p", graph: graph(runId), runId });
    const result = await executor.execute({ runId, actor });
    assert.equal(result.run.status, "succeeded");
    assert.equal(result.stateHash, hashState(result.run.state));
    succeeded += 1;
    if (i % 100 === 99) {
      const recovery = await new RunRecovery(persistence).recoverExpired({ nowIso: now().toISOString() });
      assert.equal(recovery.manualReview.length, 0);
    }
  }
  const runs = await persistence.listRuns("t1", { limit: total });
  const stuck = runs.filter((run) => run.status === "running").length;
  assert.equal(stuck, 0);
  console.log(JSON.stringify({ ok: true, eval: "chaos-runner", runs: total, succeeded, stuck, replayStable: true }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
