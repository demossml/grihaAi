/**
 * Regression handling: mark an active skill version unhealthy and roll back
 * using an injected rollback function (actual file switch lives in
 * `utils/learning/skill-improver.ts`).
 */
import { emitLearning } from "./telemetry.js";
import { detectRegression } from "./skill-evaluation.js";
import type { SkillQualityTracker } from "./quality.js";

export interface RegressionDecision {
  regressed: boolean;
  reason?: string;
  recentRate: number | null;
  baselineRate: number | null;
}

export interface RollbackResult {
  ok: boolean;
  message: string;
}

export interface MaybeRollbackInput {
  skillId: string;
  tracker: SkillQualityTracker;
  baselineRate?: number | null;
  activeVersion?: number | null;
  window?: number;
  minDrop?: number;
  floor?: number;
  rollback: (skillId: string, toVersion: number) => Promise<RollbackResult>;
  /** Defaults to rollback only when a previous version is known. */
  enabled?: boolean;
}

export async function maybeRollbackOnRegression(
  input: MaybeRollbackInput,
): Promise<{ regressed: boolean; rolledBack: boolean; reason?: string; message?: string }> {
  const decision: RegressionDecision = detectRegression(input.skillId, input.tracker, input.baselineRate ?? null, {
    window: input.window,
    minDrop: input.minDrop,
    floor: input.floor,
  });
  if (!decision.regressed) {
    return { regressed: false, rolledBack: false };
  }
  emitLearning("regression_detected", {
    skillId: input.skillId,
    version: input.activeVersion ?? undefined,
    code: decision.reason,
    ok: false,
  });
  if (input.enabled === false || !input.activeVersion || input.activeVersion <= 1) {
    return { regressed: true, rolledBack: false, reason: decision.reason };
  }
  const target = input.activeVersion - 1;
  const result = await input.rollback(input.skillId, target);
  if (result.ok) {
    emitLearning("rollback", {
      skillId: input.skillId,
      version: target,
      ok: true,
    });
  } else {
    emitLearning("error", {
      skillId: input.skillId,
      code: "rollback_failed",
      ok: false,
    });
  }
  return {
    regressed: true,
    rolledBack: result.ok,
    reason: decision.reason,
    message: result.message,
  };
}
