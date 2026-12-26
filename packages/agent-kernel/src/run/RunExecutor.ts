import { createHash, randomUUID } from "node:crypto";
import type { ActorContext } from "../contracts/actor.js";
import type { DecisionPlan } from "../contracts/plan.js";
import type { RunGraph, RunNode, RunNodeStatus } from "../contracts/graph.js";
import { validateRunGraph } from "../contracts/graph.js";
import type { ToolResult } from "../contracts/result.js";
import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import type { EffectLedger } from "../effects/EffectLedger.js";
import type { BudgetService } from "../budget/BudgetService.js";
import type { ApprovalService } from "../approval/ApprovalService.js";
import type { ToolRegistry } from "../tools/ToolRegistry.js";
import type { RunGraphPersistence, RunNodeRecord, RunRecord, RunStatus } from "./RunPersistence.js";
import { createRunRecord } from "./RunPersistence.js";
import { decideRetry } from "./RetryPolicy.js";
import { emitKernelEvent } from "../obs.js";

export interface RunExecutionHooks {
  readonly model?: (input: { readonly node: RunNode; readonly run: RunRecord; readonly actor: ActorContext; readonly signal?: AbortSignal }) => Promise<ToolResult>;
  readonly subagent?: (input: { readonly node: RunNode; readonly run: RunRecord; readonly actor: ActorContext; readonly signal?: AbortSignal }) => Promise<ToolResult>;
  readonly condition?: (input: { readonly node: RunNode; readonly run: RunRecord; readonly state: Record<string, unknown> }) => boolean | Promise<boolean>;
  readonly verify?: (input: { readonly node: RunNode; readonly run: RunRecord; readonly state: Record<string, unknown>; readonly output: unknown }) => Promise<boolean>;
  readonly artifact?: (input: { readonly node: RunNode; readonly run: RunRecord; readonly state: Record<string, unknown> }) => Promise<unknown>;
}

export interface RunExecutorOptions {
  readonly persistence: RunGraphPersistence;
  readonly registry?: ToolRegistry;
  readonly effects?: EffectLedger;
  readonly budgets?: BudgetService;
  readonly approvals?: ApprovalService;
  readonly artifacts?: ArtifactStore;
  readonly hooks?: RunExecutionHooks;
  readonly now?: () => Date;
  readonly workerId?: string;
  readonly planDecisions?: (run: RunRecord, node: RunNode, state: Record<string, unknown>) => { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string; readonly message: string };
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface ExecuteRunInput {
  readonly runId: string;
  readonly actor: ActorContext;
  readonly plan?: DecisionPlan;
  readonly signal?: AbortSignal;
}

export interface ExecuteRunResult {
  readonly run: RunRecord;
  readonly nodes: readonly RunNodeRecord[];
  readonly stateHash: string;
}

export class RunExecutor {
  private readonly now: () => Date;
  private readonly workerId: string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: RunExecutorOptions) {
    this.now = options.now ?? (() => new Date());
    this.workerId = options.workerId ?? `worker_${randomUUID()}`;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async create(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly planId: string;
    readonly planHash?: string;
    readonly workflowName?: string;
    readonly graph: RunGraph;
    readonly state?: Record<string, unknown>;
    readonly maxAttempts?: number;
    readonly runId?: string;
  }): Promise<RunRecord> {
    const errors = validateRunGraph(input.graph);
    if (errors.length > 0) throw new Error(`invalid_run_graph:${errors.join(",")}`);
    const record = createRunRecord({
      tenantId: input.tenantId,
      userId: input.userId,
      planId: input.planId,
      ...(input.planHash ? { planHash: input.planHash } : {}),
      ...(input.workflowName ? { workflowName: input.workflowName } : {}),
      graph: input.graph,
      state: (input.state ?? {}) as RunRecord["state"],
      createdAt: this.now().toISOString(),
      ...(input.maxAttempts ? { maxAttempts: input.maxAttempts } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
    });
    const created = await this.options.persistence.createRun(record);
    if (created === "exists") throw new Error(`run_already_exists:${record.runId}`);
    await this.initializeNodes(created);
    emitKernelEvent({ component: "agent-kernel", event: "run.created", runId: created.runId, data: { planId: created.planId, nodes: created.graph.nodes.length } });
    return created;
  }

  private async initializeNodes(run: RunRecord): Promise<void> {
    const now = this.now().toISOString();
    for (const node of run.graph.nodes) {
      const existing = await this.options.persistence.getNode(run.runId, node.id);
      if (existing) continue;
      await this.options.persistence.upsertNode({
        runId: run.runId,
        nodeId: node.id,
        status: "pending",
        attempt: 0,
        input: node.input,
        updatedAt: now,
      });
    }
  }

  async claimAndExecute(input: { readonly actor: (run: RunRecord) => ActorContext | null; readonly limit?: number; readonly leaseMs?: number; readonly planFor?: (run: RunRecord) => DecisionPlan | undefined }): Promise<readonly ExecuteRunResult[]> {
    const leaseMs = input.leaseMs ?? 60_000;
    const runs = await this.options.persistence.claimNextRuns(this.workerId, { nowIso: this.now().toISOString(), leaseMs, limit: input.limit ?? 5 });
    const results: ExecuteRunResult[] = [];
    for (const run of runs) {
      const actor = input.actor(run);
      if (!actor) {
        await this.options.persistence.updateRun(run.runId, { status: "waiting", error: "actor_unavailable", leaseOwner: undefined, leaseUntil: undefined, updatedAt: this.now().toISOString() });
        continue;
      }
      results.push(await this.execute({ runId: run.runId, actor, ...(input.planFor ? { plan: input.planFor(run) } : {}) }));
    }
    return results;
  }

  async execute(input: ExecuteRunInput): Promise<ExecuteRunResult> {
    const run = await this.options.persistence.getRun(input.runId);
    if (!run) throw new Error(`run_not_found:${input.runId}`);
    if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled" || run.status === "dead_letter" || run.status === "paused") {
      return this.resultOf(run);
    }
    if (run.tenantId !== input.actor.tenantId || run.userId !== input.actor.userId) {
      throw new Error("run_actor_mismatch");
    }
    if (input.signal?.aborted) {
      const cancelled = await this.finishRun(run.runId, "cancelled", "cancelled");
      return this.resultOf(cancelled);
    }
    const started = this.now().getTime();
    const leaseUntil = new Date(started + Math.max(1_000, run.graph.maxWallMs)).toISOString();
    await this.options.persistence.updateRun(run.runId, {
      status: "running",
      leaseOwner: this.workerId,
      leaseUntil,
      updatedAt: this.now().toISOString(),
    });
    await this.initializeNodes(run);
    let state = cloneState(run.state);
    let processed = 0;
    while (processed < Math.max(1, run.graph.nodes.length * 2)) {
      if (input.signal?.aborted) return this.resultOf(await this.finishRun(run.runId, "cancelled", "cancelled"));
      if (this.now().getTime() - started > run.graph.maxWallMs) {
        return this.resultOf(await this.finishRun(run.runId, "failed", "run_wall_timeout"));
      }
      const current = await this.options.persistence.getRun(run.runId);
      if (!current) throw new Error(`run_not_found:${input.runId}`);
      if (current.status === "cancelled" || current.status === "paused") return this.resultOf(current);
      state = cloneState(current.state);
      const nodeRecords = await this.options.persistence.listNodes(run.runId);
      const statuses = new Map(nodeRecords.map((record) => [record.nodeId, record.status]));
      const ready = this.readyNodes(current.graph, statuses);
      if (ready.length === 0) {
        if (nodeRecords.some((record) => record.status === "waiting")) {
          const waiting = await this.options.persistence.updateRun(run.runId, { status: "waiting", state: state as RunRecord["state"], leaseOwner: undefined, leaseUntil: undefined, updatedAt: this.now().toISOString() });
          if (!waiting) throw new Error(`run_not_found:${input.runId}`);
          return this.resultOf(waiting);
        }
        const hasFailed = nodeRecords.some((record) => record.status === "failed");
        const hasRunning = nodeRecords.some((record) => record.status === "running");
        if (hasRunning) {
          processed += 1;
          continue;
        }
        if (hasFailed) return this.resultOf(await this.finishRun(run.runId, "failed", "node_failed"));
        const output = this.outputValue(current, state);
        const done = await this.finishRun(run.runId, "succeeded", undefined, output, state);
        return this.resultOf(done);
      }
      const batch = ready.slice(0, Math.max(1, current.graph.maxParallelism));
      const outcomes = await Promise.all(batch.map((node) => this.executeNode(current, node, input.actor, state, input.plan, input.signal)));
      const afterBatch = await this.options.persistence.getRun(run.runId);
      if (afterBatch && (afterBatch.status === "cancelled" || afterBatch.status === "paused")) return this.resultOf(afterBatch);
      let needsWait = false;
      for (const outcome of outcomes) {
        if (outcome.waiting) needsWait = true;
        if (outcome.stateUpdate) applyState(state, outcome.stateUpdate);
        if (outcome.output !== undefined && outcome.nodeSaveAs) state[outcome.nodeSaveAs] = outcome.output;
      }
      processed += 1;
      const updated = await this.options.persistence.updateRun(run.runId, {
        state: state as RunRecord["state"],
        status: needsWait ? "waiting" : "running",
        leaseOwner: needsWait ? undefined : this.workerId,
        leaseUntil: needsWait ? undefined : leaseUntil,
        updatedAt: this.now().toISOString(),
      });
      if (!updated) throw new Error(`run_not_found:${input.runId}`);
      if (needsWait) return this.resultOf(updated);
      const statusAfter = await this.options.persistence.listNodes(run.runId);
      if (statusAfter.some((record) => record.status === "failed")) {
        return this.resultOf(await this.finishRun(run.runId, "failed", "node_failed", undefined, state));
      }
      if (statusAfter.every((record) => record.status === "succeeded" || record.status === "compensated" || record.status === "cancelled")) {
        const done = await this.finishRun(run.runId, "succeeded", undefined, this.outputValue(current, state), state);
        return this.resultOf(done);
      }
    }
    const timeout = await this.finishRun(run.runId, "failed", "run_step_limit");
    return this.resultOf(timeout);
  }

  private readyNodes(graph: RunGraph, statuses: ReadonlyMap<string, RunNodeStatus>): RunNode[] {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const depsOf = (node: RunNode): readonly string[] => {
      const deps = new Set<string>(node.dependsOn ?? []);
      for (const edge of graph.edges) {
        if (edge.to === node.id) deps.add(edge.from);
      }
      return [...deps];
    };
    return graph.nodes.filter((node) => {
      const status = statuses.get(node.id) ?? "pending";
      if (status !== "pending" && status !== "waiting") return false;
      if (status === "waiting" && node.kind !== "approval" && node.kind !== "wait") return false;
      const deps = depsOf(node);
      return deps.every((depId) => {
        const dep = byId.get(depId);
        const depStatus = statuses.get(depId) ?? "pending";
        if (!dep) return false;
        if (depStatus === "succeeded") return true;
        if (depStatus === "failed") {
          const edge = graph.edges.find((item) => item.from === depId && item.to === node.id);
          return edge?.condition === "on_failure" || edge?.condition === "always";
        }
        return false;
      });
    });
  }

  private async executeNode(
    run: RunRecord,
    node: RunNode,
    actor: ActorContext,
    state: Record<string, unknown>,
    plan: DecisionPlan | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly waiting: boolean; readonly output?: unknown; readonly stateUpdate?: Record<string, unknown>; readonly nodeSaveAs?: string }> {
    const existing = await this.options.persistence.getNode(run.runId, node.id);
    if (existing && (existing.status === "succeeded" || existing.status === "failed")) {
      return { waiting: false };
    }
    const attempt = existing?.status === "waiting" ? Math.max(1, existing.attempt) : (existing?.attempt ?? 0) + 1;
    await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "running", attempt, input: node.input, updatedAt: this.now().toISOString() });
    emitKernelEvent({ component: "agent-kernel", event: `node.started`, runId: run.runId, nodeId: node.id, data: { kind: node.kind, attempt } });
    try {
      let result: ToolResult;
      if (node.kind === "tool") {
        if (!this.options.registry || !node.toolName) throw new Error("tool_node_requires_registry");
        if (node.capabilityScopes && node.capabilityScopes.length > 0) {
          const actorScopes = actor.scopes;
          const allowed = actorScopes.includes("*") || node.capabilityScopes.every((scope) => actorScopes.includes(scope));
          if (!allowed) {
            const message = `node requires scopes: ${node.capabilityScopes.join(",")}`;
            await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "failed", attempt, input: node.input, error: message, updatedAt: this.now().toISOString() });
            return { waiting: false };
          }
        }
        const approvalId = await this.findApprovalForNode(run, node);
        result = await this.options.registry.invoke(actor, plan, node.toolName, asRecord(resolveInput(node.input, state)), {
          version: node.toolVersion,
          callId: `${run.runId}:${node.id}`,
          runId: run.runId,
          nodeId: node.id,
          idempotencyKey: node.idempotencyKey,
          ...(signal ? { signal } : {}),
          ...(this.options.effects ? { effects: this.options.effects } : {}),
          ...(this.options.artifacts ? { artifacts: this.options.artifacts } : {}),
          ...(this.options.budgets ? { budgets: this.options.budgets, budgetUnits: 1 } : {}),
          ...(this.options.approvals ? { approvals: this.options.approvals } : {}),
          ...(approvalId ? { approvalId } : {}),
        });
      } else if (node.kind === "approval") {
        const storedApprovalId = existing?.output && typeof existing.output === "object" && !Array.isArray(existing.output) && "approvalId" in existing.output && typeof existing.output.approvalId === "string"
          ? existing.output.approvalId
          : undefined;
        result = await this.executeApprovalNode(run, node, actor, plan, storedApprovalId);
        if (result.error?.code === "approval_pending") {
          const approvalId = result.error.details?.approvalId;
          await this.options.persistence.upsertNode({
            runId: run.runId,
            nodeId: node.id,
            status: "waiting",
            attempt,
            input: node.input,
            output: typeof approvalId === "string" ? { approvalId } : undefined,
            error: "approval_pending",
            updatedAt: this.now().toISOString(),
          });
          return { waiting: true };
        }
      } else if (node.kind === "wait") {
        result = await this.executeWaitNode(run, node, state);
        if (result.error?.code === "wait_pending") {
          await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "waiting", attempt, input: node.input, error: "wait_pending", updatedAt: this.now().toISOString() });
          return { waiting: true };
        }
      } else if (node.kind === "condition") {
        const hook = this.options.hooks?.condition;
        const value = asRecord(resolveInput(node.input, state));
        const condition = await (hook?.({ node, run, state }) ?? Promise.resolve(Boolean(value["value"])));
        result = { ok: true, value: { condition } };
        if (!condition) {
          for (const candidate of run.graph.nodes) {
            const edge = run.graph.edges.find((item) => item.from === node.id && item.to === candidate.id);
            const depends = (candidate.dependsOn ?? []).includes(node.id);
            if (!depends && !edge) continue;
            if ((edge?.condition ?? "on_success") === "on_success") {
              const record = await this.options.persistence.getNode(run.runId, candidate.id);
              if (!record || record.status === "pending" || record.status === "waiting") {
                await this.options.persistence.upsertNode({ runId: run.runId, nodeId: candidate.id, status: "cancelled", attempt: record?.attempt ?? 0, input: candidate.input, updatedAt: this.now().toISOString() });
              }
            }
          }
        }
      } else if (node.kind === "model") {
        if (!this.options.hooks?.model) throw new Error("model_hook_not_configured");
        if (run.graph.maxModelCalls > 0) {
          const records = await this.options.persistence.listNodes(run.runId);
          const modelIds = new Set(run.graph.nodes.filter((item) => item.kind === "model").map((item) => item.id));
          const used = records.filter((record) => modelIds.has(record.nodeId)).reduce((sum, record) => sum + Math.max(1, record.attempt), 0);
          if (used > run.graph.maxModelCalls) throw new Error("model_call_limit_exceeded");
        }
        result = await this.options.hooks.model({ node, run, actor, ...(signal ? { signal } : {}) });
      } else if (node.kind === "subagent") {
        if (!this.options.hooks?.subagent) throw new Error("subagent_hook_not_configured");
        result = await this.options.hooks.subagent({ node, run, actor, ...(signal ? { signal } : {}) });
      } else if (node.kind === "artifact") {
        if (!this.options.hooks?.artifact) throw new Error("artifact_hook_not_configured");
        result = { ok: true, value: await this.options.hooks.artifact({ node, run, state }) };
      } else if (node.kind === "verify") {
        if (!this.options.hooks?.verify) result = { ok: true, value: { verified: true } };
        else {
          const output = this.outputValue(run, state);
          const verified = await this.options.hooks.verify({ node, run, state, output });
          result = verified ? { ok: true, value: { verified } } : { ok: false, error: { code: "verification_failed", message: "verification failed" } };
        }
      } else if (node.kind === "compensate") {
        result = { ok: true, value: { compensated: node.compensation ?? node.id } };
      } else {
        result = { ok: true, value: { skipped: node.id } };
      }
      if (!result.ok) {
        const decision = decideRetry({ attempt, policy: node.retry, ...(result.error?.code ? { code: result.error.code } : {}) });
        if (decision.retry) {
          await this.sleep(decision.delayMs);
          await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "pending", attempt, input: node.input, error: result.error?.message, updatedAt: this.now().toISOString() });
          return { waiting: false };
        }
        await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "failed", attempt, input: node.input, error: result.error?.code ?? "node_failed", updatedAt: this.now().toISOString() });
        emitKernelEvent({ component: "agent-kernel", event: "node.failed", runId: run.runId, nodeId: node.id, ok: false, code: result.error?.code });
        return { waiting: false };
      }
      await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "succeeded", attempt, input: node.input, output: result.value as RunNodeRecord["output"], updatedAt: this.now().toISOString() });
      emitKernelEvent({ component: "agent-kernel", event: "node.succeeded", runId: run.runId, nodeId: node.id, ok: true, durationMs: 0 });
      const inputRecord = asRecord(node.input);
      const saveAs = typeof inputRecord.saveAs === "string" ? inputRecord.saveAs : undefined;
      const update = node.kind === "condition" ? { [`_condition_${node.id}`]: result.value } : undefined;
      return {
        waiting: false,
        output: result.value,
        ...(saveAs ? { nodeSaveAs: saveAs } : {}),
        ...(update ? { stateUpdate: update } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const decision = decideRetry({ attempt, policy: node.retry, code: message });
      if (decision.retry) {
        await this.sleep(decision.delayMs);
        await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "pending", attempt, input: node.input, error: message, updatedAt: this.now().toISOString() });
        return { waiting: false };
      }
      await this.options.persistence.upsertNode({ runId: run.runId, nodeId: node.id, status: "failed", attempt, input: node.input, error: message, updatedAt: this.now().toISOString() });
      emitKernelEvent({ component: "agent-kernel", event: "node.failed", runId: run.runId, nodeId: node.id, ok: false, code: "execution_failed", data: { message } });
      return { waiting: false };
    }
  }

  private async executeApprovalNode(run: RunRecord, node: RunNode, _actor: ActorContext, plan: DecisionPlan | undefined, storedApprovalId?: string): Promise<ToolResult> {
    const approvals = this.options.approvals;
    if (!approvals) throw new Error("approvals_not_configured");
    const state = cloneState(run.state);
    let approvalId = storedApprovalId;
    if (!approvalId) {
      const record = await approvals.request({
        tenantId: run.tenantId,
        runId: run.runId,
        nodeId: node.id,
        planHash: run.planHash ?? plan?.planHash ?? "",
        action: node.approvalAction ?? node.toolName ?? node.id,
        args: resolveInput(node.input, state),
        actorId: run.userId,
      });
      approvalId = record.approvalId;
    }
    const approval = await approvals.get(approvalId);
    if (!approval || approval.status === "pending" || approval.status === "approved") {
      if (approval?.status === "approved") {
        const hasDownstreamTool = run.graph.nodes.some((candidate) => candidate.kind === "tool" && (
          (candidate.dependsOn ?? []).includes(node.id) ||
          run.graph.edges.some((edge) => edge.from === node.id && edge.to === candidate.id)
        ));
        if (hasDownstreamTool) return { ok: true, value: { approvalId, status: "approved" } };
        const consumed = await approvals.consume(approvalId, { tenantId: run.tenantId, actionHash: approval.actionHash });
        if (!consumed.ok) return { ok: false, error: { code: consumed.code, message: consumed.message } };
        return { ok: true, value: { approvalId, status: "consumed" } };
      }
      return { ok: false, error: { code: "approval_pending", message: "approval pending", details: { approvalId } } };
    }
    return { ok: false, error: { code: approval.status === "rejected" ? "approval_rejected" : "approval_not_approved", message: `approval ${approval.status}`, details: { approvalId } } };
  }

  private async executeWaitNode(run: RunRecord, node: RunNode, state: Record<string, unknown>): Promise<ToolResult> {
    const key = `_waitUntil_${node.id}`;
    const now = this.now().getTime();
    const existing = typeof state[key] === "string" ? state[key] : undefined;
    if (existing) {
      if (Date.parse(existing) > now) return { ok: false, error: { code: "wait_pending", message: "wait pending" } };
      return { ok: true, value: { waitedUntil: existing } };
    }
    const input = asRecord(resolveInput(node.input, state));
    const delayMs = typeof input.delayMs === "number" ? Math.max(0, Math.min(86_400_000, input.delayMs)) : 0;
    const until = new Date(now + delayMs).toISOString();
    await this.options.persistence.updateRun(run.runId, { state: { ...state, [key]: until } as RunRecord["state"], updatedAt: this.now().toISOString() });
    if (delayMs > 0) return { ok: false, error: { code: "wait_pending", message: "wait pending" } };
    return { ok: true, value: { waitedUntil: until } };
  }

  private async findApprovalForNode(run: RunRecord, node: RunNode): Promise<string | undefined> {
    const records = await this.options.persistence.listNodes(run.runId);
    const approvalNodes = new Set(run.graph.nodes.filter((item) => item.kind === "approval").map((item) => item.id));
    const incoming = new Set<string>([
      ...(node.dependsOn ?? []).filter((dep) => approvalNodes.has(dep)),
      ...run.graph.edges.filter((edge) => edge.to === node.id && approvalNodes.has(edge.from)).map((edge) => edge.from),
    ]);
    if (incoming.size === 0) return undefined;
    for (const record of records) {
      if (!incoming.has(record.nodeId) || record.status !== "succeeded") continue;
      const output = record.output;
      if (output && typeof output === "object" && !Array.isArray(output) && "approvalId" in output && typeof output.approvalId === "string") return output.approvalId;
    }
    return undefined;
  }

  private outputValue(run: RunRecord, state: Record<string, unknown>): unknown {
    if (Object.keys(state).length === 0) return run.output ?? {};
    const declared = asRecord(run.graph.outputSchema);
    const properties = asRecord(declared.properties);
    const keys = Object.keys(properties);
    if (keys.length > 0) {
      return Object.fromEntries(keys.map((key) => [key, state[key] ?? null]));
    }
    return Object.fromEntries(Object.entries(state).filter(([key]) => !key.startsWith("_")));
  }

  private async finishRun(runId: string, status: RunStatus, error?: string, output?: unknown, state?: Record<string, unknown>): Promise<RunRecord> {
    const existing = await this.options.persistence.getRun(runId);
    if (existing && (existing.status === "cancelled" || existing.status === "paused") && status !== "cancelled" && status !== "paused") return existing;
    const now = this.now().toISOString();
    const updated = await this.options.persistence.updateRun(runId, {
      status,
      ...(error ? { error } : { error: undefined }),
      ...(output !== undefined ? { output: output as RunRecord["output"] } : {}),
      ...(state ? { state: state as RunRecord["state"] } : {}),
      leaseOwner: undefined,
      leaseUntil: undefined,
      ...(status === "succeeded" || status === "failed" || status === "cancelled" || status === "dead_letter" ? { completedAt: now } : {}),
      updatedAt: now,
    });
    if (!updated) throw new Error(`run_not_found:${runId}`);
    emitKernelEvent({ component: "agent-kernel", event: `run.${status}`, runId, ok: status === "succeeded", ...(error ? { code: error } : {}) });
    return updated;
  }

  private async resultOf(run: RunRecord): Promise<ExecuteRunResult> {
    const nodes = await this.options.persistence.listNodes(run.runId);
    return { run, nodes, stateHash: hashState(run.state) };
  }
}

function cloneState(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function applyState(target: Record<string, unknown>, update: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(update)) target[key] = value;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function resolveInput(input: unknown, state: Record<string, unknown>): unknown {
  if (typeof input === "string" && input.startsWith("$state.")) {
    const keys = input.slice("$state.".length).split(".");
    let current: unknown = state;
    for (const key of keys) {
      if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
      current = (current as Record<string, unknown>)[key];
    }
    return current;
  }
  if (Array.isArray(input)) return input.map((item) => resolveInput(item, state));
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) out[key] = resolveInput(value, state);
    return out;
  }
  return input;
}

export function hashState(state: unknown): string {
  return createHash("sha256").update(JSON.stringify(state ?? null)).digest("hex");
}
