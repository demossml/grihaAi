import type { EvolutionSettings } from "../app/config.js";

export type AutonomyConfig = EvolutionSettings["autonomy"];

export interface PatchFacts {
  files: string[];
  linesChanged: number;
  testsPassed: boolean;
  tokensUsed: number;
}

export interface AutonomyVerdict {
  allowed: boolean;
  outcome: "allow" | "human_approval" | "deny";
  reason: string;
}

/** W3-1: pure function (no DB, no network) — checks patch limits and auto-merge paths. */
export function evaluatePatch(facts: PatchFacts, cfg: AutonomyConfig): AutonomyVerdict {
  if (cfg.paused) return { allowed: false, outcome: "deny", reason: "autonomy_paused" };
  if (facts.files.length > cfg.max_files_per_patch) return { allowed: false, outcome: "deny", reason: "too_many_files" };
  if (facts.linesChanged > cfg.max_lines_per_patch) return { allowed: false, outcome: "deny", reason: "too_many_lines" };
  if (cfg.require_green_tests && !facts.testsPassed) return { allowed: false, outcome: "deny", reason: "tests_not_green" };
  const outside = facts.files.find((f) => !cfg.auto_merge_paths.some((p) => f.startsWith(p)));
  if (outside) return { allowed: false, outcome: "human_approval", reason: `outside_auto_merge_paths:${outside}` };
  return { allowed: true, outcome: "allow", reason: "autonomy_allowed" };
}
