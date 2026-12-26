import { randomUUID } from "node:crypto";
import type { ActorContext } from "../contracts/actor.js";
import type { DecisionPlan } from "../contracts/plan.js";
import type { ToolSpec } from "../contracts/tool.js";
import type { ToolResult } from "../contracts/result.js";
import { errorToolResult } from "../contracts/result.js";
import { jsonByteLength } from "../contracts/json.js";
import { PolicyEngine } from "../policy/PolicyEngine.js";
import { ToolPolicy } from "./ToolPolicy.js";
import { PlanSigner } from "../plan/PlanSigner.js";
import type { EffectLedger } from "../effects/EffectLedger.js";
import type { BudgetService } from "../budget/BudgetService.js";
import type { ArtifactStore } from "../artifacts/ArtifactStore.js";
import { ArtifactSummarizer } from "../artifacts/ArtifactSummarizer.js";
import { stableHash } from "../plan/PlanSigner.js";

export interface ToolInvocationOptions {
  readonly version?: string;
  readonly callId?: string;
  readonly runId?: string;
  readonly nodeId?: string;
  readonly idempotencyKey?: string;
  readonly approvalId?: string;
  readonly approvalActionHash?: string;
  readonly signal?: AbortSignal;
  readonly planSigner?: PlanSigner;
  readonly requireSignedPlan?: boolean;
  readonly effects?: EffectLedger;
  readonly budgets?: BudgetService;
  readonly budgetUnits?: number;
  readonly budgetAmountUsd?: number;
  readonly artifacts?: ArtifactStore;
  readonly now?: () => Date;
}

export interface ToolInvokeInput {
  readonly spec: ToolSpec;
  readonly actor: ActorContext;
  readonly plan?: DecisionPlan;
  readonly args: Record<string, unknown>;
  readonly requestedName: string;
}

export class ToolInvoker {
  private readonly policy: ToolPolicy;

  constructor(policy: PolicyEngine = new PolicyEngine()) {
    this.policy = new ToolPolicy(policy);
  }

  async invoke(input: ToolInvokeInput & ToolInvocationOptions): Promise<ToolResult> {
    const started = Date.now();
    const { spec, actor, plan, args } = input;
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return errorToolResult("validation_failed", "tool arguments must be an object");
    }
    if (input.requireSignedPlan || input.planSigner) {
      if (!plan) return errorToolResult("policy_denied", "signed plan required");
      const validation = (input.planSigner ?? new PlanSigner()).validate(plan, actor);
      if (!validation.ok) return errorToolResult("policy_denied", validation.error.message);
    } else if (plan) {
      if (plan.actor.tenantId !== actor.tenantId || plan.actor.userId !== actor.userId) {
        return errorToolResult("policy_denied", "plan actor mismatch");
      }
    }
    const decision = this.policy.evaluate(spec, actor, plan);
    if (!decision.allowed) return errorToolResult(decision.code, decision.message);
    if (decision.needsApproval && !input.approvalId) {
      return errorToolResult("approval_required", decision.reason);
    }
    if (input.approvalActionHash && plan) {
      const expected = stableHash({ action: spec.name, args });
      if (expected !== input.approvalActionHash && input.approvalActionHash !== plan.approval.action) {
        return errorToolResult("policy_denied", "approval action hash mismatch");
      }
    }
    if (spec.idempotency === "required" && !input.idempotencyKey) {
      return errorToolResult("validation_failed", "idempotency key is required");
    }
    const callId = input.callId ?? `call_${randomUUID()}`;
    const idempotencyKey = input.idempotencyKey ?? `${actor.traceId}:${callId}`;
    const argsHash = stableHash({ tool: spec.name, version: spec.version, args });
    let effectId: string | undefined;
    let effectClaimed = false;
    if (input.effects && spec.sideEffect !== "none") {
      const claim = await input.effects.claim({
        tenantId: actor.tenantId,
        runId: input.runId ?? actor.traceId,
        nodeId: input.nodeId ?? callId,
        idempotencyKey,
        toolName: spec.name,
        argsHash,
        sideEffect: spec.sideEffect,
      });
      if (claim.outcome === "replay") {
        return { ok: true, value: claim.record.result, effectId: claim.record.effectId, usage: { durationMs: Date.now() - started } };
      }
      if (claim.outcome === "conflict") {
        return errorToolResult("side_effect_conflict", claim.reason);
      }
      if (claim.outcome === "manual_review") {
        return errorToolResult("side_effect_conflict", "effect requires manual review before retry");
      }
      if (claim.outcome === "in_progress") {
        return errorToolResult("side_effect_conflict", "effect already in progress", true);
      }
      effectId = claim.record.effectId;
      effectClaimed = true;
    }
    let reservationId: string | undefined;
    if (input.budgets && ((input.budgetUnits ?? 0) > 0 || (input.budgetAmountUsd ?? 0) > 0)) {
      const decisionBudget = await input.budgets.reserve({
        runId: input.runId ?? actor.traceId,
        tenantId: actor.tenantId,
        userId: actor.userId,
        ...(actor.conversationId ? { conversationId: actor.conversationId } : {}),
        units: input.budgetUnits ?? 1,
        amountUsd: input.budgetAmountUsd ?? 0,
      });
      if (!decisionBudget.allowed) {
        if (effectClaimed && effectId && input.effects) await input.effects.fail(effectId, decisionBudget.code);
        return errorToolResult(decisionBudget.code, decisionBudget.message);
      }
      reservationId = decisionBudget.reservation.reservationId;
    }
    const timeoutMs = Math.max(1, Math.min(spec.timeoutMs, 120_000));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("tool_timeout")), timeoutMs);
    const onAbort = (): void => controller.abort(input.signal?.reason);
    input.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const result = await spec.execute({
        actor,
        ...(plan ? { plan } : {}),
        callId,
        ...(input.runId ? { runId: input.runId } : {}),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        idempotencyKey,
        signal: controller.signal,
        timeoutMs,
        maxOutputBytes: spec.maxOutputBytes,
        ...(input.artifacts ? { artifacts: input.artifacts } : {}),
        ...(input.effects ? { effects: input.effects } : {}),
        ...(input.budgets ? { budgets: input.budgets } : {}),
        input: args,
      });
      if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
        throw new Error("tool_returned_invalid_result");
      }
      const normalized = await this.boundResult(result, input, started);
      if (effectClaimed && effectId && input.effects) {
        if (normalized.ok) await input.effects.commit(effectId, normalized.value);
        else await input.effects.fail(effectId, normalized.error?.code ?? "execution_failed");
      }
      if (reservationId && input.budgets) {
        await input.budgets.settle(reservationId, { units: input.budgetUnits ?? 0, amountUsd: input.budgetAmountUsd ?? 0 });
      }
      return { ...normalized, ...(effectId ? { effectId } : {}) };
    } catch (error) {
      const aborted = controller.signal.aborted;
      const message = error instanceof Error ? error.message : String(error);
      const code = aborted ? (message.includes("timeout") ? "timeout" : "aborted") : "execution_failed";
      if (effectClaimed && effectId && input.effects) await input.effects.fail(effectId, code);
      if (reservationId && input.budgets) await input.budgets.release(reservationId);
      return errorToolResult(code, message, code === "timeout" || code === "execution_failed");
    } finally {
      clearTimeout(timeout);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  private async boundResult(result: ToolResult, input: ToolInvokeInput & ToolInvocationOptions, started: number): Promise<ToolResult> {
    const bytes = jsonByteLength(result.value ?? null);
    const usage = { ...(result.usage ?? {}), bytesOut: bytes, durationMs: Date.now() - started };
    if (bytes <= input.spec.maxOutputBytes) return { ...result, usage };
    if (!input.artifacts) {
      return {
        ...result,
        value: {
          truncated: true,
          bytes,
          maxBytes: input.spec.maxOutputBytes,
          preview: JSON.stringify(result.value ?? null).slice(0, input.spec.maxOutputBytes),
        },
        usage,
      };
    }
    const summarizer = new ArtifactSummarizer(input.artifacts, { maxPreviewBytes: Math.min(2048, input.spec.maxOutputBytes), maxSummaryChars: 500 });
    const bounded = await summarizer.bound({
      tenantId: input.actor.tenantId,
      kind: `${input.spec.name}_result`,
      value: result.value,
      maxBytes: input.spec.maxOutputBytes,
    });
    return {
      ...result,
      value: bounded.value,
      artifactRefs: [...(result.artifactRefs ?? []), ...(bounded.artifactRef ? [bounded.artifactRef] : [])],
      usage,
    };
  }
}
