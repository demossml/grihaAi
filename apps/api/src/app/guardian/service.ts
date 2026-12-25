import type { SecretaryStore } from "@griha/secretary-data";

export type GuardianMode = "off" | "shadow" | "enforce";
export type GuardianDecision = "auto_approve" | "escalate";

export interface GuardianReviewerResult {
  approve: boolean;
  confidence: number;
  reason: string;
}

export type GuardianReviewer = (input: { approvalId: string; toolName?: string; actionHash: string; risk: string; argsRedacted?: string }) => Promise<GuardianReviewerResult> | GuardianReviewerResult;

export interface GuardianResult {
  decision: GuardianDecision;
  reason: string;
  confidence: number;
  mode: GuardianMode;
  reviewId?: string;
}

const RISK_RANK: Record<string, number> = { low: 1, medium: 2, high: 3, unknown: 4 };

export function parseGuardianMode(raw: string | undefined): GuardianMode {
  const value = (raw ?? "off").trim().toLowerCase();
  return value === "shadow" || value === "enforce" ? value : "off";
}

export function defaultGuardianReviewer(input: { risk: string; argsRedacted?: string }): GuardianReviewerResult {
  const dangerous = /(sudo|rm\s+-rf|curl\s+.*\|\s*sh|eval\(|child_process|secret|password|token)/i;
  if (RISK_RANK[input.risk] !== 1) return { approve: false, confidence: 0.2, reason: "risk_not_low" };
  if (input.argsRedacted && dangerous.test(input.argsRedacted)) return { approve: false, confidence: 0.1, reason: "dangerous_args_pattern" };
  return { approve: true, confidence: 0.9, reason: "low_risk_without_dangerous_pattern" };
}

export async function reviewApprovalWithGuardian(input: {
  store: SecretaryStore;
  tenantId: string;
  approval: { id: string; actionHash?: string; risk?: string; toolName?: string; argsRedacted?: string };
  mode: GuardianMode;
  reviewer?: GuardianReviewer;
}): Promise<GuardianResult> {
  const started = Date.now();
  if (input.mode === "off") return { decision: "escalate", reason: "guardian_off", confidence: 0, mode: "off" };
  const maxRiskRaw = Number(process.env.GRIHA_GUARDIAN_MAX_RISK ?? "0.25");
  const maxRisk = Number.isFinite(maxRiskRaw) ? Math.max(0, Math.min(1, maxRiskRaw)) : 0.25;
  const maxRank = maxRisk <= 0.25 ? 1 : maxRisk <= 0.6 ? 2 : 3;
  const risk = String(input.approval.risk ?? "unknown");
  const riskRank = RISK_RANK[risk] ?? 4;
  if (riskRank > maxRank) {
    const row = input.store.recordGuardianReview({ tenantId: input.tenantId, approvalId: input.approval.id, mode: input.mode, decision: "escalate", confidence: 1, reason: "risk_not_eligible", latencyMs: Date.now() - started });
    return { decision: "escalate", reason: "risk_not_eligible", confidence: 1, mode: input.mode, reviewId: String(row.id) };
  }
  const dailyBudgetRaw = Number(process.env.GRIHA_GUARDIAN_DAILY_USD ?? "0");
  if (Number.isFinite(dailyBudgetRaw) && dailyBudgetRaw > 0 && input.store.guardianSpendToday(input.tenantId) >= dailyBudgetRaw) {
    const row = input.store.recordGuardianReview({ tenantId: input.tenantId, approvalId: input.approval.id, mode: input.mode, decision: "escalate", confidence: 0, reason: "guardian_budget_exhausted", latencyMs: Date.now() - started });
    return { decision: "escalate", reason: "guardian_budget_exhausted", confidence: 0, mode: input.mode, reviewId: String(row.id) };
  }
  const reviewer = input.reviewer ?? ((value) => defaultGuardianReviewer(value));
  let review: GuardianReviewerResult;
  try {
    review = await reviewer({
      approvalId: input.approval.id,
      ...(input.approval.toolName ? { toolName: input.approval.toolName } : {}),
      actionHash: input.approval.actionHash ?? "",
      risk,
      ...(input.approval.argsRedacted ? { argsRedacted: input.approval.argsRedacted } : {}),
    });
  } catch (error) {
    const row = input.store.recordGuardianReview({ tenantId: input.tenantId, approvalId: input.approval.id, mode: input.mode, decision: "escalate", confidence: 0, reason: `reviewer_error:${error instanceof Error ? error.message : "unknown"}`, latencyMs: Date.now() - started });
    return { decision: "escalate", reason: "reviewer_error", confidence: 0, mode: input.mode, reviewId: String(row.id) };
  }
  const confidence = Math.max(0, Math.min(1, Number(review.confidence ?? 0)));
  const minConfidenceRaw = Number(process.env.GRIHA_GUARDIAN_MIN_CONFIDENCE ?? "0.8");
  const minConfidence = Number.isFinite(minConfidenceRaw) ? Math.max(0, Math.min(1, minConfidenceRaw)) : 0.8;
  const auto = review.approve && confidence >= minConfidence;
  if (input.mode === "shadow") {
    const reason = auto ? "shadow_would_auto_approve" : `shadow_escalate:${review.reason}`;
    const row = input.store.recordGuardianReview({ tenantId: input.tenantId, approvalId: input.approval.id, mode: "shadow", decision: "escalate", confidence, reason, latencyMs: Date.now() - started });
    return { decision: "escalate", reason, confidence, mode: "shadow", reviewId: String(row.id) };
  }
  if (!auto) {
    const row = input.store.recordGuardianReview({ tenantId: input.tenantId, approvalId: input.approval.id, mode: "enforce", decision: "escalate", confidence, reason: review.reason || "guardian_escalate", latencyMs: Date.now() - started });
    return { decision: "escalate", reason: review.reason || "guardian_escalate", confidence, mode: "enforce", reviewId: String(row.id) };
  }
  const current = input.store.getApproval(input.approval.id);
  if (!current || current.tenantId !== input.tenantId || current.status !== "pending") {
    const row = input.store.recordGuardianReview({ tenantId: input.tenantId, approvalId: input.approval.id, mode: "enforce", decision: "escalate", confidence, reason: "approval_not_pending", latencyMs: Date.now() - started });
    return { decision: "escalate", reason: "approval_not_pending", confidence, mode: "enforce", reviewId: String(row.id) };
  }
  const reason = review.reason || "guardian_auto_approve";
  const approved = input.store.decideApproval(current.id, input.tenantId, current.userId, "approve", reason, "guardian");
  const row = input.store.recordGuardianReview({ tenantId: input.tenantId, approvalId: input.approval.id, mode: "enforce", decision: approved?.status === "approved" ? "auto_approve" : "escalate", confidence, reason, latencyMs: Date.now() - started });
  if (approved?.status === "approved") {
    input.store.appendAudit({ tenantId: input.tenantId, userId: "system", action: "guardian.auto_approve", targetType: "approval", targetId: input.approval.id, meta: { confidence, reason } });
    return { decision: "auto_approve", reason, confidence, mode: "enforce", reviewId: String(row.id) };
  }
  return { decision: "escalate", reason: "approval_state_conflict", confidence, mode: "enforce", reviewId: String(row.id) };
}
