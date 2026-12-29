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
import type { ApprovalService } from "../approval/ApprovalService.js";

export interface ToolInvocationOptions {
  readonly version?: string;
  readonly callId?: string;
  readonly runId?: string;
  readonly nodeId?: string;
  readonly idempotencyKey?: string;
  readonly approvalId?: string;
  readonly approvalActionHash?: string;
  readonly approvals?: ApprovalService;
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
    const schemaError = validateToolArguments(spec.inputSchema, args);
    if (schemaError) return errorToolResult("validation_failed", schemaError);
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
    let approvalToConsume: { readonly approvalId: string; readonly actionHash: string } | undefined;
    if (decision.needsApproval) {
      if (!input.approvalId) return errorToolResult("approval_required", decision.reason);
      if (!input.approvals) return errorToolResult("approval_required", "approval service unavailable");
      const approval = await input.approvals.get(input.approvalId);
      if (!approval || approval.tenantId !== actor.tenantId || approval.status !== "approved") {
        return errorToolResult("approval_required", "approval not found or not approved");
      }
      if (input.runId && approval.runId && approval.runId !== input.runId) {
        return errorToolResult("approval_required", "approval belongs to another run");
      }
      approvalToConsume = { approvalId: input.approvalId, actionHash: approval.actionHash };
    }
    if (input.approvalActionHash && plan) {
      const expected = stableHash({ action: spec.name, args });
      if (expected !== input.approvalActionHash) {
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
    if (approvalToConsume && input.approvals) {
      const consumed = await input.approvals.consume(approvalToConsume.approvalId, { tenantId: actor.tenantId, actionHash: approvalToConsume.actionHash });
      if (!consumed.ok) {
        if (effectClaimed && effectId && input.effects) await input.effects.fail(effectId, "approval_required");
        if (reservationId && input.budgets) await input.budgets.release(reservationId);
        return errorToolResult("approval_required", consumed.message);
      }
    }
    if (input.signal?.aborted) {
      if (effectClaimed && effectId && input.effects) await input.effects.fail(effectId, "aborted");
      if (reservationId && input.budgets) await input.budgets.release(reservationId);
      return errorToolResult("aborted", "tool invocation aborted");
    }
    const timeoutMs = Math.max(1, Math.min(spec.timeoutMs, 120_000));
    const controller = new AbortController();
    let rejectTimeout: ((error: Error) => void) | undefined;
    let rejectAbort: ((error: Error) => void) | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      rejectTimeout = reject;
    });
    const abortPromise = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const timeout = setTimeout(() => {
      controller.abort(new Error("tool_timeout"));
      rejectTimeout?.(new Error("tool_timeout"));
    }, timeoutMs);
    const onAbort = (): void => {
      controller.abort(input.signal?.reason);
      rejectAbort?.(new Error("aborted"));
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const execution = spec.execute({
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
      const result = await Promise.race([execution, timeoutPromise, abortPromise]);
      if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
        throw new Error("tool_returned_invalid_result");
      }
      let normalized: ToolResult;
      try {
        normalized = await this.boundResult(result, input, started);
      } catch (boundError) {
        const bytes = jsonByteLength(result.value ?? null);
        const message = boundError instanceof Error ? boundError.message : String(boundError);
        const fallback: ToolResult = {
          ...result,
          value: {
            truncated: true,
            bytes,
            maxBytes: spec.maxOutputBytes,
            preview: JSON.stringify(result.value ?? null).slice(0, spec.maxOutputBytes),
            persistWarning: `artifact_store_failed:${message}`,
          },
          usage: { ...(result.usage ?? {}), bytesOut: bytes, durationMs: Date.now() - started },
        };
        if (effectClaimed && effectId && input.effects) await input.effects.commit(effectId, fallback.value);
        if (reservationId && input.budgets) await input.budgets.settle(reservationId, { units: input.budgetUnits ?? 0, amountUsd: input.budgetAmountUsd ?? 0 });
        return { ...fallback, ...(effectId ? { effectId } : {}) };
      }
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
      ...(input.actor.userId ? { ownerUserId: input.actor.userId } : {}),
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

function validateToolArguments(schema: Record<string, unknown>, args: Record<string, unknown>): string | undefined {
  if (schema.type === "object" && schema.required && Array.isArray(schema.required)) {
    for (const key of schema.required) {
      if (typeof key === "string" && !(key in args)) return `missing required argument: ${key}`;
    }
  }
  const properties = schema.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
      if (!(key in args) || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const type = (raw as Record<string, unknown>).type;
      const value = args[key];
      if (type === "string" && typeof value !== "string") return `argument ${key} must be a string`;
      if (type === "number" && typeof value !== "number") return `argument ${key} must be a number`;
      if (type === "boolean" && typeof value !== "boolean") return `argument ${key} must be a boolean`;
      if (type === "array" && !Array.isArray(value)) return `argument ${key} must be an array`;
      if (type === "object" && (value === null || typeof value !== "object" || Array.isArray(value))) return `argument ${key} must be an object`;
    }
  }
  return undefined;
}
