import { decisionPlanSchema, parseDecisionPlan, type DecisionPlan } from "../contracts/plan.js";
import { parseRunGraph } from "../contracts/graph.js";

export function clonePlan(plan: DecisionPlan): DecisionPlan {
  return structuredClone(plan);
}

export function validatePlanStructure(plan: unknown): { ok: true; plan: DecisionPlan } | { ok: false; message: string } {
  const result = decisionPlanSchema.safeParse(plan);
  if (!result.success) return { ok: false, message: result.error.message };
  const candidate = parseDecisionPlan(result.data);
  if (candidate.graph.planId !== candidate.planId) {
    return { ok: false, message: "graph_plan_id_mismatch" };
  }
  parseRunGraph(candidate.graph);
  return { ok: true, plan: candidate };
}

export function graphNodeIds(plan: DecisionPlan): readonly string[] {
  return plan.graph.nodes.map((node) => node.id);
}

export function planSummary(plan: DecisionPlan): string {
  return `${plan.intent.domain}/${plan.intent.action} lane=${plan.lane} tools=${plan.allowedTools.length} graph=${plan.graph.nodes.length}`;
}
