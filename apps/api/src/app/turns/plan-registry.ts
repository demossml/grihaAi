import type { DecisionPlan } from "@griha/decision-core";

/**
 * Last effective DecisionPlan per PWA conversation, mirroring the Telegram
 * session plan registry. Short follow-ups ("запроси что-нибудь сам",
 * "почему не отвечаешь") have no tool intent of their own and must keep the
 * previous turn's allowlist instead of falling back to chat mode.
 */
const plans = new Map<string, DecisionPlan>();

export function setConversationDecisionPlan(conversationId: string, plan: DecisionPlan): void {
  plans.set(conversationId, plan);
}

export function getConversationDecisionPlan(conversationId: string): DecisionPlan | undefined {
  return plans.get(conversationId);
}

export function clearConversationDecisionPlan(conversationId: string): void {
  plans.delete(conversationId);
}
