import { FORBIDDEN_MODEL_TOOLS } from "@griha/decision-core";
import type { DecisionPlan } from "../contracts/plan.js";
import type { ActorContext, Channel } from "../contracts/actor.js";
import { hasScope, intersectScopes, roleScopes } from "../contracts/actor.js";
import type { ApprovalRule, Risk, SideEffect, ToolSpec } from "../contracts/tool.js";

export type PolicyDecision =
  | { readonly allowed: true; readonly needsApproval: boolean; readonly reason: string }
  | { readonly allowed: false; readonly code: string; readonly message: string };

export interface PolicyContext {
  readonly channel?: Channel;
  readonly plan?: DecisionPlan;
  readonly effectiveScopes?: readonly string[];
}

export function effectiveScopes(actor: ActorContext): readonly string[] {
  if (actor.role === "owner") {
    if (actor.scopes.includes("*")) return ["*"];
    return [...actor.scopes];
  }
  const role = roleScopes(actor.role);
  if (actor.scopes.length === 0) return [];
  return intersectScopes(role, actor.scopes);
}

export function resolveScopes(actor: ActorContext, requested: readonly string[]): readonly string[] {
  const effective = effectiveScopes(actor);
  if (effective.includes("*")) return [...requested];
  return intersectScopes(effective, requested);
}

function matchesApprovalRule(rule: ApprovalRule, spec: ToolSpec): boolean {
  if (rule.risks && rule.risks.length > 0 && !rule.risks.includes(spec.risk)) return false;
  if (rule.sideEffects && rule.sideEffects.length > 0 && !rule.sideEffects.includes(spec.sideEffect)) return false;
  return true;
}

export function requiresApproval(spec: ToolSpec): boolean {
  if (typeof spec.requiresApproval === "boolean") return spec.requiresApproval;
  return matchesApprovalRule(spec.requiresApproval, spec);
}

export function approvalReason(spec: ToolSpec): string {
  if (typeof spec.requiresApproval === "object" && spec.requiresApproval.reason) return spec.requiresApproval.reason;
  return `tool ${spec.name} requires approval (${spec.risk}/${spec.sideEffect})`;
}

export class PolicyEngine {
  constructor(
    private readonly options: {
      readonly forbiddenTools?: ReadonlySet<string>;
      readonly channelOverrides?: Partial<Record<Channel, ReadonlySet<string>>>;
    } = {},
  ) {}

  evaluate(spec: ToolSpec, actor: ActorContext, context: PolicyContext = {}): PolicyDecision {
    const forbidden = this.options.forbiddenTools ?? FORBIDDEN_MODEL_TOOLS;
    if (forbidden.has(spec.name)) {
      return { allowed: false, code: "policy_denied", message: `tool ${spec.name} is forbidden for model execution` };
    }
    const channel = context.channel ?? actor.channel;
    if (!spec.channels.includes(channel)) {
      return { allowed: false, code: "policy_denied", message: `tool ${spec.name} is not available on channel ${channel}` };
    }
    const channelAllow = this.options.channelOverrides?.[channel];
    if (channelAllow && !channelAllow.has(spec.name)) {
      return { allowed: false, code: "policy_denied", message: `tool ${spec.name} is disabled on channel ${channel}` };
    }
    const scopes = context.effectiveScopes ?? effectiveScopes(actor);
    const missing = spec.scopes.filter((scope) => !hasScope(scopes, scope));
    if (missing.length > 0) {
      return { allowed: false, code: "scope_denied", message: `missing scopes: ${missing.join(", ")}` };
    }
    if (context.plan) {
      if (context.plan.actor.tenantId !== actor.tenantId || context.plan.actor.userId !== actor.userId) {
        return { allowed: false, code: "policy_denied", message: "plan actor mismatch" };
      }
      if (context.plan.allowedTools.length === 0 || !context.plan.allowedTools.includes(spec.name)) {
        return { allowed: false, code: "policy_denied", message: `tool ${spec.name} is not in plan.allowedTools` };
      }
    }
    const needsApproval = requiresApproval(spec) || context.plan?.approval.required === true;
    return { allowed: true, needsApproval, reason: needsApproval ? approvalReason(spec) : "allowed" };
  }

  isVisible(spec: ToolSpec, actor: ActorContext, plan?: DecisionPlan): boolean {
    const decision = this.evaluate(spec, actor, plan ? { plan } : {});
    return decision.allowed;
  }

  filterVisible(specs: readonly ToolSpec[], actor: ActorContext, plan?: DecisionPlan): readonly ToolSpec[] {
    return specs.filter((spec) => this.isVisible(spec, actor, plan));
  }
}

export function riskRank(risk: Risk): number {
  switch (risk) {
    case "low":
      return 1;
    case "medium":
      return 2;
    case "high":
      return 3;
    case "unknown":
      return 4;
  }
}

export function sideEffectIsMutation(sideEffect: SideEffect): boolean {
  return sideEffect !== "none";
}
