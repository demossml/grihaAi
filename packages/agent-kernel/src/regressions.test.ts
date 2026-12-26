import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  ApprovalService,
  BudgetService,
  MemoryBudgetPersistence,
  MemoryKernelPersistence,
  MemoryRunPersistence,
  MemoryService,
  PluginBoundary,
  RunExecutor,
  ToolRegistry,
  createRunRecord,
  type ActorContext,
  type RunGraph,
  type ToolSpec,
} from "./index.js";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const actor: ActorContext = {
  tenantId: "t1",
  userId: "u1",
  channel: "pwa",
  conversationId: "c1",
  role: "owner",
  scopes: ["*"],
  timezone: "Europe/Moscow",
  traceId: "trace-1",
};

function spec(name: string, overrides: Partial<ToolSpec> = {}): ToolSpec {
  return {
    name,
    version: "1.0.0",
    description: name,
    inputSchema: { type: "object", properties: {} },
    channels: ["pwa", "telegram", "mini_app", "api", "system", "cli", "cron"],
    scopes: ["tools:write"],
    risk: "low",
    sideEffect: "local",
    requiresApproval: false,
    idempotency: "optional",
    timeoutMs: 2_000,
    maxOutputBytes: 4096,
    costClass: "free",
    async execute({ input }) {
      return { ok: true, value: { name, input } };
    },
    ...overrides,
  };
}

describe("audit regressions", () => {
  it("isolates memory recall cache between users and invalidates it on writes", async () => {
    const persistence = new MemoryKernelPersistence();
    const service = new MemoryService({ persistence, now: () => NOW });
    await service.propose({ tenantId: "t1", userId: "userA", scope: "user", kind: "preference", content: "секрет A", source: "user", confidence: 1 });
    const a = await service.recall({ tenantId: "t1", userId: "userA", query: "секрет" });
    assert.equal(a.records.length, 1);
    const b = await service.recall({ tenantId: "t1", userId: "userB", query: "секрет" });
    assert.equal(b.records.length, 0);
    await service.propose({ tenantId: "t1", userId: "userA", scope: "user", kind: "preference", content: "секрет A v2", source: "user", confidence: 1 });
    const afterWrite = await service.recall({ tenantId: "t1", userId: "userA", query: "секрет" });
    assert.equal(afterWrite.records.length, 2);
  });

  it("rejects malformed scoped memory records instead of leaking them", async () => {
    const persistence = new MemoryKernelPersistence();
    const service = new MemoryService({ persistence, now: () => NOW });
    await persistence.create({
      id: "bad-user",
      tenantId: "t1",
      scope: "user",
      kind: "fact",
      content: "malformed private fact",
      source: "tool",
      evidenceRefs: [],
      confidence: 1,
      status: "active",
      version: 1,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
    const recalled = await service.recall({ tenantId: "t1", userId: "userA", query: "malformed private fact" });
    assert.equal(recalled.records.some((record) => record.id === "bad-user"), false);
  });

  it("counts settled budget usage and prevents daily overspend", async () => {
    const service = new BudgetService({ now: () => NOW, limits: { maxUnitsPerDay: 1 } });
    const first = await service.reserve({ runId: "r1", tenantId: "t1", userId: "u1", units: 1 });
    assert.equal(first.allowed, true);
    if (first.allowed) await service.settle(first.reservation.reservationId, { units: 1, amountUsd: 0.01 });
    const second = await service.reserve({ runId: "r2", tenantId: "t1", userId: "u1", units: 1 });
    assert.equal(second.allowed, false);
    const memory = new MemoryBudgetPersistence();
    const direct = new BudgetService({ persistence: memory, now: () => NOW, limits: { maxUnitsPerRun: 2 } });
    const a = await direct.reserve({ runId: "r3", tenantId: "t1", userId: "u1", units: 2 });
    const b = await direct.reserve({ runId: "r3", tenantId: "t1", userId: "u1", units: 1 });
    assert.equal(a.allowed, true);
    assert.equal(b.allowed, false);
  });

  it("does not cache advertised tools across different actor scopes", () => {
    const registry = new ToolRegistry([
      spec("read_tool", { scopes: ["tools:read"] }),
      spec("write_tool", { scopes: ["tools:write"] }),
    ]);
    const full = registry.advertise({ ...actor, scopes: ["*"] }, [], undefined, ["read_tool", "write_tool"]);
    const narrow = registry.advertise({ ...actor, scopes: ["tools:read"] }, [], undefined, ["read_tool", "write_tool"]);
    assert.equal(full.some((item) => item.name === "write_tool"), true);
    assert.equal(narrow.some((item) => item.name === "write_tool"), false);
  });

  it("guards approval decide/consume against concurrent callers", async () => {
    const approvals = new ApprovalService({ now: () => NOW });
    const record = await approvals.request({ tenantId: "t1", runId: "r1", nodeId: "n1", planHash: "p", action: "send", args: {}, actorId: "u1" });
    const [d1, d2] = await Promise.all([
      approvals.decide(record.approvalId, { tenantId: "t1", actorId: "u1", decision: "approve" }),
      approvals.decide(record.approvalId, { tenantId: "t1", actorId: "u1", decision: "reject" }),
    ]);
    assert.equal([d1.ok, d2.ok].filter(Boolean).length, 1);
    const approved = await approvals.get(record.approvalId);
    assert.ok(approved?.status === "approved" || approved?.status === "rejected");
    if (approved?.status === "rejected") return;
    const [c1, c2] = await Promise.all([
      approvals.consume(record.approvalId, { tenantId: "t1", actionHash: record.actionHash }),
      approvals.consume(record.approvalId, { tenantId: "t1", actionHash: record.actionHash }),
    ]);
    assert.equal([c1.ok, c2.ok].filter(Boolean).length, 1);
  });

  it("paused runs are not claimed by the run scheduler", async () => {
    const persistence = new MemoryRunPersistence();
    const now = NOW.toISOString();
    const record = createRunRecord({ tenantId: "t1", userId: "u1", planId: "p", graph: graph("paused", [{ id: "step", kind: "wait", input: { delayMs: 0 }, retry: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, jitter: false }, timeoutMs: 100, idempotencyKey: "step", capabilityScopes: [] }]), createdAt: now, runId: "paused" });
    await persistence.createRun({ ...record, status: "paused", error: "paused_by_user" });
    assert.deepEqual(await persistence.claimNextRuns("w1", { nowIso: now, leaseMs: 1000, limit: 5 }), []);
  });

  it("passes consumed approval into a following tool node and enforces capability scopes", async () => {
    const persistence = new MemoryRunPersistence();
    const approvals = new ApprovalService({ now: () => NOW });
    const registry = new ToolRegistry([spec("secure_write", { requiresApproval: true })]);
    const executor = new RunExecutor({ persistence, registry, approvals, now: () => NOW, workerId: "w1" });
    const runGraph: RunGraph = {
      runId: "run-apr-tool",
      planId: "plan-1",
      version: 1,
      nodes: [
        { id: "ap", kind: "approval", input: {}, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false }, timeoutMs: 1000, idempotencyKey: "ap", capabilityScopes: ["approvals:decide"], approvalAction: "secure_write" },
        { id: "write", kind: "tool", toolName: "secure_write", input: {}, dependsOn: ["ap"], retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false }, timeoutMs: 1000, idempotencyKey: "write", capabilityScopes: ["tools:write"] },
      ],
      edges: [{ from: "ap", to: "write", condition: "on_success" }],
      stateSchema: { type: "object" },
      maxWallMs: 5000,
      maxModelCalls: 1,
      maxParallelism: 1,
    };
    await executor.create({ tenantId: "t1", userId: "u1", planId: "plan-1", graph: runGraph, runId: "run-apr-tool" });
    const waiting = await executor.execute({ runId: "run-apr-tool", actor });
    assert.equal(waiting.run.status, "waiting");
    const pending = await approvals.list("t1", "pending");
    assert.equal(pending.length, 1);
    await approvals.decide(pending[0]!.approvalId, { tenantId: "t1", actorId: "u1", decision: "approve" });
    const resumed = await executor.execute({ runId: "run-apr-tool", actor });
    assert.equal(resumed.run.status, "succeeded");
    assert.equal((await approvals.get(pending[0]!.approvalId))?.status, "consumed");

    const readOnlyPersistence = new MemoryRunPersistence();
    const readOnlyExecutor = new RunExecutor({ persistence: readOnlyPersistence, registry, now: () => NOW, workerId: "w1" });
    const deniedGraph: RunGraph = { ...runGraph, runId: "run-denied", nodes: [{ ...runGraph.nodes[1]!, id: "write", dependsOn: [] }], edges: [] };
    await readOnlyExecutor.create({ tenantId: "t1", userId: "u1", planId: "plan-1", graph: deniedGraph, runId: "run-denied" });
    const denied = await readOnlyExecutor.execute({ runId: "run-denied", actor: { ...actor, scopes: ["tools:read"] } });
    assert.equal(denied.run.status, "failed");
  });

  it("times out tools that ignore AbortSignal", async () => {
    const registry = new ToolRegistry([spec("stuck_tool", { timeoutMs: 10, async execute() { await new Promise<void>(() => undefined); return { ok: true, value: {} }; } })]);
    const started = Date.now();
    const result = await registry.invoke(actor, undefined, "stuck_tool", {});
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "timeout");
    assert.ok(Date.now() - started < 500);
  });

  it("verifies plugin signatures when a trusted key is configured", () => {
    const bytes = Buffer.from("plugin-binary");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const signature = sign(null, bytes, privateKey).toString("base64");
    const manifest = {
      id: "acme.signed",
      version: "1.0.0",
      checksum: digest,
      signature,
      tools: ["acme_read"],
      scopes: ["tools:read"],
      envRefs: [],
      secretRefs: [],
      networkDestinations: [],
      sideEffect: "none" as const,
      resourceLimits: { maxMemoryMb: 128, maxCpuMs: 1000, maxOutputBytes: 1024 },
      uninstall: { command: "rm", args: ["-rf", "plugin"] },
    };
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const boundary = new PluginBoundary({ trustedPublicKey: publicPem, now: () => NOW });
    const parsed = boundary.parseManifest(manifest);
    assert.equal(boundary.validateManifest(parsed, bytes).ok, true);
    assert.equal(boundary.validateManifest(parsed, Buffer.from("tampered")).ok, false);
    const noKey = new PluginBoundary({ now: () => NOW });
    assert.equal(noKey.validateManifest(parsed, bytes).errors.includes("signature_verification_key_missing"), true);
  });
});

function graph(runId: string, nodes: RunGraph["nodes"]): RunGraph {
  return {
    runId,
    planId: "plan-1",
    version: 1,
    nodes,
    edges: [],
    stateSchema: { type: "object" },
    maxWallMs: 10_000,
    maxModelCalls: 2,
    maxParallelism: 1,
  };
}
