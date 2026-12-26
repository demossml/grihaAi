import type { ActorContext } from "../contracts/actor.js";
import type { DecisionPlan } from "../contracts/plan.js";
import type { ToolSpec } from "../contracts/tool.js";
import { effectiveScopes, PolicyEngine, type PolicyContext, type PolicyDecision } from "../policy/PolicyEngine.js";

export class ToolPolicy {
  constructor(private readonly policy: PolicyEngine = new PolicyEngine()) {}

  evaluate(spec: ToolSpec, actor: ActorContext, plan?: DecisionPlan, context: PolicyContext = {}): PolicyDecision {
    const scopes = context.effectiveScopes ?? effectiveScopes(actor);
    return this.policy.evaluate(spec, actor, { ...context, effectiveScopes: scopes, ...(plan ? { plan } : {}) });
  }

  authorizeForPlan(spec: ToolSpec, plan: DecisionPlan): PolicyDecision {
    return this.evaluate(spec, plan.actor, plan);
  }

  assertVisible(specs: readonly ToolSpec[], actor: ActorContext, plan?: DecisionPlan): readonly ToolSpec[] {
    return specs.filter((spec) => this.evaluate(spec, actor, plan).allowed);
  }
}
