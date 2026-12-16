/**
 * Structured learning telemetry. Never log raw messages, secrets or tokens:
 * payloads carry ids, counts, hashes and machine codes only.
 */
import { emit } from "@griha/observability";

export type LearningTelemetryEvent =
  | "started"
  | "experience_recorded"
  | "review_started"
  | "review_completed"
  | "lesson_extracted"
  | "lesson_routed"
  | "proposal_created"
  | "proposal_approved"
  | "proposal_rejected"
  | "skill_version_created"
  | "skill_version_activated"
  | "skill_outcome"
  | "regression_detected"
  | "rollback"
  | "error";

export function emitLearning(
  event: LearningTelemetryEvent,
  data: {
    turnId?: string;
    lessonId?: string;
    proposalId?: string;
    skillId?: string;
    version?: number;
    count?: number;
    ok?: boolean;
    code?: string;
    durationMs?: number;
  } = {},
): void {
  try {
    emit({
      component: "learning",
      event: `learning.${event}`,
      ok: data.ok,
      code: data.code,
      durationMs: data.durationMs,
      data: { ...data },
    });
  } catch {
    // telemetry must never break learning or the user turn
  }
}
