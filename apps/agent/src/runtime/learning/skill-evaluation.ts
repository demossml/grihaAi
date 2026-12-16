/**
 * L5 — детерминированная оценка candidate-версии скилла перед активацией.
 *
 * НЕ LLM: решение по фактическим outcome (successRate) из SkillQualityTracker.
 * НИКОГДА: `pass: true` только потому, что LLM написала proposal.
 *
 * Minimal gate:
 * - нет данных → pass=false reason=insufficient_data (без слепой активации);
 * - successRate < 0.5 по окну → pass=false;
 * - иначе → pass=true.
 */
import { SkillQualityTracker } from "./quality.js";

export interface CandidateEvaluation {
  pass: boolean;
  reason: string;
  successRate?: number;
  baselineRate?: number;
}

const BASELINE_SUCCESS_RATE = 0.5;

export function evaluateCandidate(
  skillId: string,
  tracker: SkillQualityTracker,
  window = 20,
): CandidateEvaluation {
  const rate = tracker.successRate(skillId, window);
  if (rate === null) {
    return { pass: false, reason: "insufficient_data" };
  }
  if (rate < BASELINE_SUCCESS_RATE) {
    return { pass: false, reason: `success_rate_below_threshold (${rate.toFixed(2)})`, successRate: rate };
  }
  return { pass: true, reason: "ok", successRate: rate };
}

/**
 * Compare a candidate against the active version's baseline rate. The
 * candidate must not be worse than the baseline (and never below 0.5).
 */
export function evaluateCandidateAgainstBaseline(
  skillId: string,
  tracker: SkillQualityTracker,
  baselineRate: number | null,
  window = 20,
): CandidateEvaluation {
  const base = evaluateCandidate(skillId, tracker, window);
  if (!base.pass) return { ...base, baselineRate: baselineRate ?? undefined };
  if (baselineRate !== null && base.successRate !== undefined && base.successRate < baselineRate) {
    return {
      pass: false,
      reason: `candidate_worse_than_baseline (${base.successRate.toFixed(2)} < ${baselineRate.toFixed(2)})`,
      successRate: base.successRate,
      baselineRate,
    };
  }
  return { ...base, baselineRate: baselineRate ?? undefined };
}

/**
 * Regression detector for an active version: latest window success rate drops
 * below both the absolute floor and the baseline by at least `drop`.
 */
export function detectRegression(
  skillId: string,
  tracker: SkillQualityTracker,
  baselineRate: number | null,
  options: { window?: number; minDrop?: number; floor?: number } = {},
): { regressed: boolean; reason?: string; recentRate: number | null; baselineRate: number | null } {
  const window = options.window ?? 10;
  const minDrop = options.minDrop ?? 0.3;
  const floor = options.floor ?? 0.5;
  const recentRate = tracker.successRate(skillId, window);
  if (recentRate === null) {
    return { regressed: false, recentRate: null, baselineRate };
  }
  if (recentRate < floor) {
    return {
      regressed: true,
      reason: `recent_rate_below_floor (${recentRate.toFixed(2)} < ${floor})`,
      recentRate,
      baselineRate,
    };
  }
  if (baselineRate !== null && recentRate + minDrop < baselineRate) {
    return {
      regressed: true,
      reason: `recent_rate_dropped (${recentRate.toFixed(2)} < baseline ${baselineRate.toFixed(2)} - ${minDrop})`,
      recentRate,
      baselineRate,
    };
  }
  return { regressed: false, recentRate, baselineRate };
}
