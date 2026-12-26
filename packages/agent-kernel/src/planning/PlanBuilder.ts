import { randomUUID } from "node:crypto";
import type { DecisionPlan as CoreDecisionPlan } from "@griha/decision-core";
import type { ActorContext } from "../contracts/actor.js";
import type { DecisionPlan, Lane, MemoryPlan } from "../contracts/plan.js";
import type { RunGraph, RunNode } from "../contracts/graph.js";
import { DEFAULT_RETRY_POLICY } from "../contracts/graph.js";
import { KERNEL_PLAN_VERSION, PlanSigner, stableHash } from "../plan/PlanSigner.js";
import { ModelRouter } from "../model/ModelRouter.js";
import { ToolPackResolver } from "../tools/ToolPackResolver.js";

export interface BuildPlanInput {
  readonly actor: ActorContext;
  readonly text: string;
  readonly mode?: "chat" | "agent" | "auto";
  readonly corePlan: CoreDecisionPlan;
  readonly availableTools?: readonly string[];
  readonly enabledDeferredPacks?: readonly string[];
  readonly lane?: Lane;
  readonly now?: () => Date;
  readonly planId?: string;
  readonly runId?: string;
  readonly planTtlMs?: number;
  readonly maxWallMs?: number;
  readonly maxCostUsd?: number;
  readonly secret?: string | Buffer;
}

export interface BuiltPlan {
  readonly plan: DecisionPlan;
  readonly graph: RunGraph;
  readonly signer: PlanSigner;
}

const DEFAULT_BUDGETS: Record<Lane, { input: number; output: number; modelCalls: number; cost: number; wallMs: number }> = {
  fast: { input: 8_000, output: 800, modelCalls: 1, cost: 0.02, wallMs: 30_000 },
  standard: { input: 24_000, output: 2_000, modelCalls: 3, cost: 0.15, wallMs: 120_000 },
  deep: { input: 64_000, output: 4_000, modelCalls: 8, cost: 0.8, wallMs: 300_000 },
  automation: { input: 32_000, output: 4_000, modelCalls: 10, cost: 1.2, wallMs: 600_000 },
};

export class PlanBuilder {
  constructor(
    private readonly options: {
      readonly router?: ModelRouter;
      readonly packResolver?: ToolPackResolver;
      readonly planVersion?: string;
    } = {},
  ) {}

  build(input: BuildPlanInput): BuiltPlan {
    const now = input.now ?? (() => new Date());
    const router = this.options.router ?? new ModelRouter();
    const routing = router.route({
      text: input.text,
      ...(input.mode ? { mode: input.mode } : {}),
      availableToolCount: input.availableTools?.length ?? input.corePlan.allowedTools.length,
    });
    const lane = input.lane ?? routing.lane;
    const packResolver = this.options.packResolver ?? new ToolPackResolver();
    const resolved = packResolver.resolve({
      actor: input.actor,
      domain: input.corePlan.intent.domain,
      action: input.corePlan.intent.action,
      lane,
      ...(input.availableTools ? { availableTools: input.availableTools } : {}),
      enabledDeferred: input.enabledDeferredPacks ?? [],
    });
    const effectiveAllowed = input.corePlan.allowedTools.length === 0
      ? []
      : input.corePlan.allowedTools.filter((tool) => resolved.tools.length === 0 || resolved.tools.includes(tool));
    const created = now();
    const ttlMs = Math.max(1_000, input.planTtlMs ?? 5 * 60 * 1000);
    const planId = input.planId ?? `plan_${randomUUID()}`;
    const runId = input.runId ?? `run_${randomUUID()}`;
    const budgetDefaults = DEFAULT_BUDGETS[lane];
    const budget = {
      maxInputTokens: Math.min(128_000, budgetDefaults.input),
      maxOutputTokens: input.corePlan.output.maxOutputTokens > 0 ? Math.min(input.corePlan.output.maxOutputTokens, budgetDefaults.output) : budgetDefaults.output,
      maxModelCalls: budgetDefaults.modelCalls,
      maxCostUsd: input.maxCostUsd ?? budgetDefaults.cost,
      maxWallMs: input.maxWallMs ?? budgetDefaults.wallMs,
    };
    const graph = buildGraph({
      runId,
      planId,
      lane,
      approvalRequired: input.corePlan.approval.required,
      approvalAction: input.corePlan.approval.action ?? input.corePlan.intent.action,
      toolNames: effectiveAllowed.slice(0, 8),
      maxWallMs: budget.maxWallMs,
      maxModelCalls: budget.maxModelCalls,
      maxParallelism: lane === "deep" || lane === "automation" ? 3 : 1,
    });
    const memoryPlan: MemoryPlan = {
      read: input.corePlan.memoryPlan.read.map((item) => ({
        scope: item.scope,
        ...(item.query ? { query: item.query } : {}),
        limit: item.limit,
        strategy: item.strategy === "structured" ? "exact" : item.strategy === "lexical" ? "lexical" : "hybrid",
        required: item.required,
      })),
      write: input.corePlan.memoryPlan.write.map((item) => ({
        scope: item.scope,
        ...(item.kind ? { kind: item.kind } : {}),
        requiresApproval: item.requiresApproval,
        ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
      })),
      budget: input.corePlan.memoryPlan.budget,
    };
    const unsigned: Omit<DecisionPlan, "planHash"> = {
      planId,
      planVersion: this.options.planVersion ?? KERNEL_PLAN_VERSION,
      inputHash: stableHash({ text: input.text, mode: input.mode ?? "auto", channel: input.actor.channel, corePlanId: input.corePlan.planId }),
      actor: input.actor,
      intent: {
        domain: input.corePlan.intent.domain,
        action: input.corePlan.intent.action,
        confidence: input.corePlan.intent.confidence,
        reasons: input.corePlan.intent.reasons,
      },
      lane,
      allowedTools: effectiveAllowed,
      deferredToolPacks: resolved.deferredPacks,
      memory: memoryPlan,
      graph,
      approval: {
        required: input.corePlan.approval.required,
        ...(input.corePlan.approval.action ? { action: input.corePlan.approval.action } : {}),
        reason: input.corePlan.approval.reason,
      },
      budget,
      output: {
        format: input.corePlan.output.format,
        maxOutputTokens: input.corePlan.output.maxOutputTokens,
      },
      trace: {
        planId,
        routerVersion: input.corePlan.routerVersion,
        channel: input.actor.channel,
        domain: input.corePlan.trace.domain,
        domainScores: input.corePlan.trace.domainScores,
        ...(input.corePlan.trace.skillId ? { skillId: input.corePlan.trace.skillId } : {}),
        ...(input.corePlan.trace.skillReason ? { skillReason: input.corePlan.trace.skillReason } : {}),
        allowedTools: effectiveAllowed,
        rejectedTools: input.corePlan.trace.rejectedTools,
        toolPacks: resolved.packs,
        ...(input.corePlan.trace.baseTools ? { baseTools: input.corePlan.trace.baseTools } : {}),
        ...(input.corePlan.trace.toolSelectionMode ? { toolSelectionMode: input.corePlan.trace.toolSelectionMode } : {}),
        memoryRead: memoryPlan.read,
        memoryWrite: memoryPlan.write,
        approvalRequired: input.corePlan.approval.required,
        approvalReason: input.corePlan.approval.reason,
        reasons: [...input.corePlan.trace.reasons, ...routing.reasons],
      },
      createdAt: created.toISOString(),
      expiresAt: new Date(created.getTime() + ttlMs).toISOString(),
    };
    const signer = new PlanSigner({ ...(input.secret ? { secret: input.secret } : {}), now });
    const plan = signer.sign(unsigned);
    return { plan, graph, signer };
  }
}

function buildGraph(input: {
  readonly runId: string;
  readonly planId: string;
  readonly lane: Lane;
  readonly approvalRequired: boolean;
  readonly approvalAction: string;
  readonly toolNames: readonly string[];
  readonly maxWallMs: number;
  readonly maxModelCalls: number;
  readonly maxParallelism: number;
}): RunGraph {
  const nodes: RunNode[] = [];
  const edges: Array<{ from: string; to: string; condition: "on_success" }> = [];
  const add = (node: RunNode): void => {
    if (nodes.length > 0) edges.push({ from: nodes[nodes.length - 1]!.id, to: node.id, condition: "on_success" });
    nodes.push(node);
  };
  if (input.lane === "deep" || input.lane === "automation") {
    add({ id: "plan", kind: "model", input: { role: "planner", saveAs: "plan" }, retry: DEFAULT_RETRY_POLICY, timeoutMs: 60_000, idempotencyKey: `${input.runId}:plan`, capabilityScopes: ["model:call"] });
  }
  add({ id: "answer", kind: "model", input: { role: input.lane === "fast" ? "fast" : "main", saveAs: "answer" }, retry: DEFAULT_RETRY_POLICY, timeoutMs: 60_000, idempotencyKey: `${input.runId}:answer`, capabilityScopes: ["model:call"] });
  if (input.approvalRequired) {
    add({ id: "approval", kind: "approval", input: {}, retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 1 }, timeoutMs: 300_000, idempotencyKey: `${input.runId}:approval`, capabilityScopes: ["approvals:decide"], approvalAction: input.approvalAction });
  }
  if (input.lane !== "fast") {
    add({ id: "verify", kind: "verify", input: { saveAs: "verified" }, retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 1 }, timeoutMs: 15_000, idempotencyKey: `${input.runId}:verify`, capabilityScopes: ["verify:read"] });
  }
  return {
    runId: input.runId,
    planId: input.planId,
    version: 1,
    nodes,
    edges,
    stateSchema: { type: "object", properties: { answer: {}, plan: {}, verified: {} } },
    outputSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] },
    maxWallMs: input.maxWallMs,
    maxModelCalls: input.maxModelCalls,
    maxParallelism: input.maxParallelism,
  };
}
