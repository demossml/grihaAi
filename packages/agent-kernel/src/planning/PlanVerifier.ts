import type { ActorContext } from "../contracts/actor.js";
import type { DecisionPlan, PlanValidationResult } from "../contracts/plan.js";
import { validateRunGraph } from "../contracts/graph.js";
import { PlanSigner } from "../plan/PlanSigner.js";
import { PolicyEngine } from "../policy/PolicyEngine.js";
import type { ToolRegistry } from "../tools/ToolRegistry.js";

export interface PlanVerificationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly warnings?: readonly string[];
}

export class PlanVerifier {
  constructor(
    private readonly options: {
      readonly signer?: PlanSigner;
      readonly policy?: PolicyEngine;
      readonly registry?: ToolRegistry;
    } = {},
  ) {}

  verify(plan: DecisionPlan, actor?: ActorContext): PlanVerificationResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const validation: PlanValidationResult = (this.options.signer ?? new PlanSigner()).validate(plan, actor);
    if (!validation.ok) errors.push(`${validation.error.code}:${validation.error.message}`);
    const graphErrors = validateRunGraph(plan.graph);
    errors.push(...graphErrors.map((error) => `graph:${error}`));
    if (plan.graph.planId !== plan.planId) errors.push("graph_plan_mismatch");
    const policy = this.options.policy ?? new PolicyEngine();
    if (plan.allowedTools.length === 0) {
      if (plan.trace.allowedTools.length !== 0) errors.push("empty_allowed_tools_trace_mismatch");
    }
    for (const name of plan.allowedTools) {
      if (this.options.registry) {
        const resolved = this.options.registry.resolve(name);
        if (!resolved.ok) {
          warnings.push(`unknown_tool:${name}`);
          continue;
        }
        const decision = policy.evaluate(resolved.spec, plan.actor, { plan });
        if (!decision.allowed) errors.push(`policy:${name}:${decision.code}`);
      }
    }
    if (plan.budget.maxCostUsd <= 0) errors.push("invalid_budget");
    return { ok: errors.length === 0, errors, ...(warnings.length > 0 ? { warnings } : {}) };
  }

  verifyOutput(plan: DecisionPlan, output: unknown): PlanVerificationResult {
    const errors: string[] = [];
    const schema = plan.graph.outputSchema;
    if (!schema) return { ok: true, errors };
    const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : [];
    if (required.length > 0) {
      if (!output || typeof output !== "object" || Array.isArray(output)) {
        errors.push("output_not_object");
      } else {
        for (const key of required) {
          if (!(key in output)) errors.push(`missing_output_field:${key}`);
        }
      }
    }
    return { ok: errors.length === 0, errors };
  }

  assert(plan: DecisionPlan, actor?: ActorContext): void {
    const result = this.verify(plan, actor);
    if (!result.ok) throw new Error(`plan_verification_failed:${result.errors.join(",")}`);
  }
}
