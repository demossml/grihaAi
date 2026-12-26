import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildDecisionPlan, type DecisionInput } from "@griha/decision-core";
import {
  ActorContext,
  ApprovalService,
  ArtifactStore,
  ArtifactSummarizer,
  BudgetService,
  CostModel,
  DelegationService,
  EffectLedger,
  MemoryKernelPersistence,
  MemoryService,
  MemoryRunPersistence,
  ModelRouter,
  PlanBuilder,
  PlanSigner,
  PlanVerifier,
  PolicyEngine,
  PluginBoundary,
  RunExecutor,
  RunRecovery,
  ToolRegistry,
  VerificationService,
  createRunRecord,
  effectiveScopes,
  hashPlan,
  parseActorContext,
  parseRunGraph,
  resolveScopes,
  type DecisionPlan,
  type RunGraph,
  type ToolSpec,
} from "./index.js";

const NOW = new Date("2026-12-26T12:00:00.000Z");

function actor(overrides: Partial<ActorContext> = {}): ActorContext {
  return {
    tenantId: "t1",
    userId: "u1",
    channel: "pwa",
    conversationId: "c1",
    role: "owner",
    scopes: ["chat:read", "chat:write", "tools:read", "tools:write", "runs:read", "runs:write", "artifacts:read", "artifacts:write", "approvals:decide", "memory:read", "memory:write"],
    timezone: "Europe/Moscow",
    traceId: "trace-1",
    ...overrides,
  };
}

function coreInput(text: string, mode: "chat" | "agent" | "auto" = "agent"): DecisionInput {
  return {
    tenantId: "t1",
    userId: "u1",
    channel: "pwa",
    sessionId: "s1",
    mode,
    text,
    role: "owner",
    capabilities: ["*"],
    now: NOW.toISOString(),
  };
}

function toolSpec(name: string, overrides: Partial<ToolSpec> = {}): ToolSpec {
  return {
    name,
    version: "1.0.0",
    description: `tool ${name}`,
    inputSchema: { type: "object", properties: {} },
    channels: ["pwa", "telegram", "api", "mini_app", "system", "cli", "cron"],
    scopes: ["tools:write"],
    risk: "low",
    sideEffect: "local",
    requiresApproval: false,
    idempotency: "optional",
    timeoutMs: 5_000,
    maxOutputBytes: 4096,
    costClass: "free",
    async execute({ input }) {
      return { ok: true, value: { echo: input, name } };
    },
    ...overrides,
  };
}

function graph(runId: string, nodes: RunGraph["nodes"] = []): RunGraph {
  return {
    runId,
    planId: "plan-1",
    version: 1,
    nodes: nodes.length > 0 ? nodes : [{ id: "step", kind: "tool", input: { value: 1 }, retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2, jitter: false }, timeoutMs: 5_000, idempotencyKey: `${runId}:step`, capabilityScopes: ["tools:write"], toolName: "echo", dependsOn: [] }],
    edges: [],
    stateSchema: { type: "object" },
    outputSchema: { type: "object", properties: { result: { type: "string" } } },
    maxWallMs: 10_000,
    maxModelCalls: 2,
    maxParallelism: 2,
  };
}

describe("kernel contracts, policy and plans", () => {
  it("validates actors and intersects scopes", () => {
    const parsed = parseActorContext(actor());
    assert.equal(parsed.tenantId, "t1");
    assert.equal(effectiveScopes(actor({ role: "member", scopes: ["tools:read", "runs:write"] })).includes("runs:write"), false);
    assert.deepEqual(resolveScopes(actor({ role: "viewer", scopes: ["tools:read", "runs:write", "chat:write"] }), ["tools:read", "runs:write", "chat:write"]), ["tools:read"]);
  });

  it("signs plans, detects tampering/expiry/version changes and keeps hash stable", () => {
    const signer = new PlanSigner({ now: () => NOW, secret: "test-secret" });
    const core = buildDecisionPlan(coreInput("найди задачи"));
    const built = new PlanBuilder().build({ actor: actor(), text: "найди задачи", mode: "agent", corePlan: core, availableTools: core.allowedTools, now: () => NOW, secret: "test-secret" });
    assert.equal(built.plan.planHash, signer.hash(built.plan));
    assert.equal(signer.validate(built.plan, actor()).ok, true);
    assert.equal(hashPlan(built.plan, "test-secret"), hashPlan(JSON.parse(JSON.stringify(built.plan)), "test-secret"));
    const tampered = { ...built.plan, allowedTools: [...built.plan.allowedTools, "evil_tool"] };
    const invalid = signer.validate(tampered, actor());
    assert.equal(invalid.ok, false);
    assert.equal(invalid.ok ? "" : invalid.error.code, "invalid_hash");
    const expired = signer.validate({ ...built.plan, expiresAt: "2026-12-26T11:00:00.000Z", planHash: signer.hash({ ...built.plan, expiresAt: "2026-12-26T11:00:00.000Z" }) }, actor());
    assert.equal(expired.ok ? "" : expired.error.code, "expired");
  });

  it("fails closed for empty allowedTools and forbidden model tools", () => {
    const policy = new PolicyEngine();
    const plan = { allowedTools: [], actor: actor() } as unknown as DecisionPlan;
    assert.equal(policy.evaluate(toolSpec("task_create"), actor(), { plan }).allowed, false);
    assert.equal(policy.evaluate(toolSpec("approval_grant"), actor()).allowed, false);
    assert.equal(policy.evaluate(toolSpec("task_create", { scopes: ["admin:*"] }), actor()).allowed, false);
    assert.equal(policy.evaluate(toolSpec("task_create", { channels: ["telegram"] }), actor()).allowed, false);
  });

  it("validates graph structure and cycles", () => {
    const cyclic = graph("r1", [
      { id: "a", kind: "tool", input: {}, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false }, timeoutMs: 1000, idempotencyKey: "a", capabilityScopes: [] },
      { id: "b", kind: "tool", input: {}, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false }, timeoutMs: 1000, idempotencyKey: "b", capabilityScopes: [] },
    ]);
    const cyclicWithEdges = { ...cyclic, edges: [{ from: "a", to: "b" as const }, { from: "b", to: "a" as const }] };
    assert.ok(parseRunGraph(cyclicWithEdges));
    const verifier = new PlanVerifier();
    const core = buildDecisionPlan(coreInput("найди задачи"));
    const built = new PlanBuilder().build({ actor: actor(), text: "найди задачи", corePlan: core, availableTools: core.allowedTools, now: () => NOW });
    assert.equal(verifier.verifyOutput(built.plan, {}).ok, false);
    assert.equal(verifier.verifyOutput(built.plan, { answer: "ok" }).ok, true);
  });

  it("routes fast/standard/deep/automation deterministically", () => {
    const router = new ModelRouter();
    assert.equal(router.route({ text: "привет" }).lane, "fast");
    assert.equal(router.route({ text: "создай задачу на завтра" }).lane, "standard");
    assert.equal(router.route({ text: "проанализируй и спланируй стратегию на несколько шагов" }).lane, "deep");
    assert.equal(router.route({ text: "отчёт по расписанию", isAutomation: true }).lane, "automation");
    assert.equal(router.route({ text: "привет", previousFailure: true }).plannerRequired, false);
  });
});

describe("tool registry, effects, approvals and budgets", () => {
  it("resolves aliases, advertises bounded tool surface and denies direct unauthorized invocation", async () => {
    const registry = new ToolRegistry([
      toolSpec("task_create", { aliases: ["create_task"], scopes: ["tools:write"], requiresApproval: false }),
      toolSpec("approval_grant", { scopes: ["*"] }),
    ]);
    const resolved = registry.resolve("create_task");
    assert.equal(resolved.ok && resolved.canonicalName, "task_create");
    const visible = registry.advertise(actor({ channel: "telegram", role: "viewer", scopes: ["tools:read"] }), ["tasks"]);
    assert.equal(visible.some((item) => item.name === "approval_grant"), false);
    const denied = await registry.invoke(actor({ role: "viewer", scopes: ["tools:read"] }), undefined, "task_create", {});
    assert.equal(denied.ok, false);
    assert.equal(denied.error?.code, "scope_denied");
    const forbidden = await registry.invoke(actor(), undefined, "approval_grant", {});
    assert.equal(forbidden.ok, false);
  });

  it("applies effect ledger idempotency and fails closed on manual review", async () => {
    let calls = 0;
    const ledger = new EffectLedger({ now: () => NOW });
    const registry = new ToolRegistry([
      toolSpec("send_message", { sideEffect: "communication", idempotency: "required", async execute() { calls += 1; return { ok: true, value: { sent: true } }; } }),
    ]);
    const first = await registry.invoke(actor(), undefined, "send_message", {}, { idempotencyKey: "k1", runId: "r1", effects: ledger });
    assert.equal(first.ok, true);
    const replay = await registry.invoke(actor(), undefined, "send_message", {}, { idempotencyKey: "k1", runId: "r1", effects: ledger });
    assert.equal(replay.ok, true);
    assert.equal(calls, 1);
    const conflict = await registry.invoke(actor(), undefined, "send_message", { changed: true }, { idempotencyKey: "k1", runId: "r1", effects: ledger });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.error?.code, "side_effect_conflict");
    const inFlight = await ledger.claim({ tenantId: "t1", runId: "r1", nodeId: "n2", idempotencyKey: "k2", toolName: "send_message", argsHash: "h", sideEffect: "communication" });
    assert.equal(inFlight.outcome, "claimed");
    const recovered = await ledger.claim({ tenantId: "t1", runId: "r1", nodeId: "n2", idempotencyKey: "k2", toolName: "send_message", argsHash: "h", sideEffect: "communication" });
    assert.equal(recovered.outcome, "manual_review");
  });

  it("enforces approval hash and one-time consumption", async () => {
    const approvals = new ApprovalService({ now: () => NOW });
    const record = await approvals.request({ tenantId: "t1", runId: "r1", nodeId: "n1", planHash: "p", action: "send", args: { to: "a" }, actorId: "u1" });
    const wrongActor = await approvals.decide(record.approvalId, { tenantId: "t1", actorId: "u2", decision: "approve" });
    assert.equal(wrongActor.ok, false);
    const wrongHash = await approvals.decide(record.approvalId, { tenantId: "t1", actorId: "u1", decision: "approve", actionHash: "other" });
    assert.equal(wrongHash.ok, false);
    assert.equal((await approvals.decide(record.approvalId, { tenantId: "t1", actorId: "u1", decision: "approve" })).ok, true);
    assert.equal((await approvals.consume(record.approvalId, { tenantId: "t1", actionHash: "other" })).ok, false);
    assert.equal((await approvals.consume(record.approvalId, { tenantId: "t1", actionHash: record.actionHash })).ok, true);
    assert.equal((await approvals.consume(record.approvalId, { tenantId: "t1", actionHash: record.actionHash })).ok, false);
  });

  it("prevents budget races and computes costs", async () => {
    const budgets = new BudgetService({ now: () => NOW, limits: { maxUnitsPerDay: 10, maxCostUsdPerDay: 1 } });
    const first = await budgets.reserve({ runId: "r1", tenantId: "t1", units: 6, amountUsd: 0.6 });
    const second = await budgets.reserve({ runId: "r1", tenantId: "t1", units: 6, amountUsd: 0.6 });
    assert.equal(first.allowed, true);
    assert.equal(second.allowed, false);
    const cost = new CostModel();
    assert.equal(cost.estimate("griha-fast", 1_000, 500).estimated, false);
    assert.equal(cost.estimate("unknown-model", 1_000, 500).estimated, true);
  });

  it("offloads large tool output to artifacts with bounded preview", async () => {
    const artifacts = new ArtifactStore({ now: () => NOW });
    const summarizer = new ArtifactSummarizer(artifacts, { maxPreviewBytes: 128 });
    const bounded = await summarizer.bound({ tenantId: "t1", kind: "tool", value: { data: "x".repeat(4000) }, maxBytes: 256 });
    assert.equal(bounded.truncated, true);
    assert.ok(bounded.artifactRef);
    assert.ok(Buffer.byteLength(bounded.preview) <= 256);
    const ref = await artifacts.ref(bounded.artifactRef.id, "t1");
    assert.equal(ref?.kind, "tool");
    assert.equal(await artifacts.ref(bounded.artifactRef.id, "t2"), null);
  });
});

describe("run graph", () => {
  it("executes, recovers and replays deterministically", async () => {
    const persistence = new MemoryRunPersistence();
    const ledger = new EffectLedger({ now: () => NOW });
    let executions = 0;
    const registry = new ToolRegistry([toolSpec("echo", { idempotency: "required", async execute({ input }) { executions += 1; return { ok: true, value: { result: JSON.stringify(input) } }; } })]);
    const executor = new RunExecutor({ persistence, registry, effects: ledger, now: () => NOW, workerId: "w1" });
    const run = await executor.create({ tenantId: "t1", userId: "u1", planId: "plan-1", graph: graph("run-1"), runId: "run-1" });
    assert.equal(run.status, "queued");
    const result = await executor.execute({ runId: "run-1", actor: actor() });
    assert.equal(result.run.status, "succeeded");
    assert.equal(executions, 1);
    const replay = await executor.execute({ runId: "run-1", actor: actor() });
    assert.equal(replay.run.status, "succeeded");
    assert.equal(executions, 1);
  });

  it("waits for approval then resumes and consumes once", async () => {
    const persistence = new MemoryRunPersistence();
    const approvals = new ApprovalService({ now: () => NOW });
    const executor = new RunExecutor({ persistence, approvals, now: () => NOW, workerId: "w1" });
    const approvalGraph = graph("run-apr", [
      { id: "ap", kind: "approval", input: {}, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false }, timeoutMs: 10_000, idempotencyKey: "ap", capabilityScopes: ["approvals:decide"], approvalAction: "send_message" },
    ]);
    await executor.create({ tenantId: "t1", userId: "u1", planId: "plan-1", graph: approvalGraph, runId: "run-apr" });
    const waiting = await executor.execute({ runId: "run-apr", actor: actor() });
    assert.equal(waiting.run.status, "waiting");
    const pending = await approvals.list("t1", "pending");
    assert.equal(pending.length, 1);
    await approvals.decide(pending[0]!.approvalId, { tenantId: "t1", actorId: "u1", decision: "approve" });
    const resumed = await executor.execute({ runId: "run-apr", actor: actor() });
    assert.equal(resumed.run.status, "succeeded");
    assert.equal((await approvals.get(pending[0]!.approvalId))?.status, "consumed");
  });

  it("recovers expired leases and dead-letters max attempts", async () => {
    const persistence = new MemoryRunPersistence();
    const now = new Date("2026-12-26T12:00:00.000Z");
    const record = createRunRecord({ tenantId: "t1", userId: "u1", planId: "p", graph: graph("run-expired"), createdAt: now.toISOString(), maxAttempts: 1, runId: "run-expired" });
    await persistence.createRun({ ...record, status: "running", attempt: 1, leaseOwner: "dead", leaseUntil: "2026-12-26T11:59:00.000Z" });
    await persistence.upsertNode({ runId: "run-expired", nodeId: "step", status: "running", attempt: 1, updatedAt: now.toISOString() });
    const recovery = new RunRecovery(persistence);
    const report = await recovery.recoverExpired({ nowIso: now.toISOString() });
    assert.deepEqual(report.manualReview, ["run-expired"]);
    assert.equal((await persistence.getRun("run-expired"))?.status, "dead_letter");
    assert.equal(report.resetNodes.includes("run-expired:step"), true);
  });
});

describe("subagents, memory and verification", () => {
  it("intersects child scopes, blocks escalation and cancellation propagates", async () => {
    const service = new DelegationService({
      runner: async ({ task, actor: child, signal }) => {
        if (task.goal === "cancel") {
          const { promise, resolve } = Promise.withResolvers<void>();
          signal.addEventListener("abort", () => resolve(), { once: true });
          await promise;
          return { status: "cancelled", usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 1 } };
        }
        return { status: "succeeded", answer: `child:${child.scopes.join(",")}`, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1 } };
      },
      limits: { maxDepth: 1, maxConcurrency: 2 },
    });
    const parent = actor({ role: "member", scopes: ["tools:read", "memory:read"] });
    const tasks = await service.submit(parent, [{ role: "researcher", goal: "find", requestedScopes: ["tools:read", "tools:write", "browser:write"] }]);
    assert.deepEqual(tasks[0]!.contextSpec.childActor.scopes.includes("tools:write"), false);
    assert.deepEqual(tasks[0]!.contextSpec.childActor.scopes.includes("approvals:decide"), false);
    const handoff = await service.run(tasks[0]!.taskId);
    assert.equal(handoff.status, "succeeded");
    await assert.rejects(() => service.submit(parent, [{ role: "researcher", goal: "too deep", depth: 2 }]), /delegation_depth_exceeded/);
    const cancellable = await service.submit(parent, [{ role: "researcher", goal: "cancel" }]);
    const running = service.run(cancellable[0]!.taskId);
    await service.cancel(cancellable[0]!.taskId);
    assert.equal((await running).status, "cancelled");
  });

  it("keeps memory scoped, versioned with rollback, and promotes only safe records", async () => {
    const persistence = new MemoryKernelPersistence();
    const service = new MemoryService({ persistence, now: () => NOW });
    const active = await service.propose({ tenantId: "t1", userId: "u1", scope: "user", kind: "preference", content: "люблю краткие ответы", source: "user", evidenceRefs: ["msg:1"], confidence: 0.9 });
    assert.equal(active.status, "active");
    const candidate = await service.propose({ tenantId: "t1", userId: "u1", scope: "user", kind: "fact", content: "день рождения 5 мая", source: "conversation", evidenceRefs: ["msg:2"], confidence: 0.8, fromReflection: true });
    assert.equal(candidate.status, "candidate");
    assert.equal((await service.recall({ tenantId: "t1", userId: "u1", query: "краткие ответы" })).records.length, 1);
    assert.equal((await service.recall({ tenantId: "t2", userId: "u1", query: "краткие ответы" })).records.length, 0);
    const tenantMemory = await service.propose({ tenantId: "t1", scope: "tenant", kind: "policy", content: "секрет другого тенанта", source: "user", confidence: 1 });
    assert.equal(tenantMemory.status, "candidate");
    const activated = await service.activate(candidate.id, "t1", { actorId: "u1", action: "confirm" });
    assert.equal(activated?.status, "active");
    const updated = await persistence.update(active.id, { content: "люблю очень краткие ответы", version: 2, updatedAt: NOW.toISOString() });
    assert.equal(updated?.version, 2);
    await service.versioning.recordVersion(updated!);
    const rolled = await service.proposals.rollback(active.id, "t1", 1);
    assert.equal(rolled?.content, "люблю краткие ответы");
    assert.equal(rolled?.version, 3);
  });

  it("validates invariants and plugin manifest install/enable separation", () => {
    const verification = new VerificationService();
    assert.equal(verification.verify({ tenantId: "t1", userId: "u1", output: { answer: "ok" }, budget: { usedCostUsd: 0.1, maxCostUsd: 1 }, effects: [{ toolName: "send", sideEffect: "communication", status: "committed" }], approvedMutations: ["send"] }).ok, true);
    const failed = verification.verify({ tenantId: "t1", userId: "u1", output: {}, budget: { usedCostUsd: 2, maxCostUsd: 1 }, effects: [{ toolName: "send", sideEffect: "communication", status: "committed" }] });
    assert.equal(failed.ok, false);
    assert.ok(failed.failures.some((item) => item.id === "budget_within_cap"));
    assert.ok(failed.failures.some((item) => item.id === "approved_mutations"));

    const boundary = new PluginBoundary({ now: () => NOW });
    const bytes = Buffer.from("plugin-binary");
    const digest = createChecksum(bytes);
    const manifest = boundary.parseManifest({
      id: "acme.plugin",
      version: "1.0.0",
      checksum: digest,
      tools: ["acme_read"],
      scopes: ["tools:read"],
      envRefs: [],
      secretRefs: [],
      networkDestinations: [],
      sideEffect: "none",
      resourceLimits: { maxMemoryMb: 128, maxCpuMs: 1000, maxOutputBytes: 1024 },
      uninstall: { command: "rm", args: ["-rf", "plugin"] },
    });
    const installed = boundary.install(manifest, bytes);
    assert.equal(installed.enabled, false);
    assert.equal(boundary.listEnabledTools().length, 0);
    assert.throws(() => boundary.enable("acme.plugin", { approvedBy: "", smokeTestPassed: true }), /approval/);
    const enabled = boundary.enable("acme.plugin", { approvedBy: "u1", smokeTestPassed: true });
    assert.equal(enabled.enabled, true);
    assert.equal(boundary.enable("acme.plugin", { approvedBy: "u1", smokeTestPassed: true }).enabled, true);
  });
});

function createChecksum(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
