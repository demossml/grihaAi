import type { DecisionPlan } from "@griha/decision-core";

const plans = new Map<string, DecisionPlan>();

export function setSessionDecisionPlan(sessionId: string, plan: DecisionPlan): void {
  plans.set(sessionId, plan);
}

export function getSessionDecisionPlan(sessionId: string): DecisionPlan | undefined {
  return plans.get(sessionId);
}

export function clearSessionDecisionPlan(sessionId: string): void {
  plans.delete(sessionId);
}
