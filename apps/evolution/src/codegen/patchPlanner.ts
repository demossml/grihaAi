/**
 * Phase 4 — PROPOSE: turns an analysis finding into a bounded patch request.
 * The planner never writes code; it only validates scope and produces a spec.
 */
import { newId } from "../collector/eventModels.js";

export interface PatchRequest {
  id: string;
  findingId: string;
  title: string;
  spec: string;
  targetPaths: string[];
  acceptanceTest: string;
  status: "proposed" | "building" | "testing" | "failed" | "ready_for_review" | "merged";
  branch?: string;
  filesChanged?: number;
  linesChanged?: number;
  testResult?: string;
  prUrl?: string;
  attempts: number;
  created_at: string;
}

export interface PatchLimits {
  maxFiles: number;
  maxLines: number;
  maxAttempts: number;
  allowedPaths: string[];
  forbiddenPaths: string[];
}

export const DEFAULT_PATCH_LIMITS: PatchLimits = {
  maxFiles: 5,
  maxLines: 300,
  maxAttempts: 3,
  allowedPaths: [
    "apps/evolution/src/codegen/",
    "apps/evolution/src/plugins/",
    "apps/evolution/skills/",
    "apps/evolution/prompts/",
    "apps/evolution/tests/",
    "apps/agent/.pi/extensions/evolution/",
    "packages/skills/",
    "packages/tool-catalog/",
    "docs/",
  ],
  forbiddenPaths: [
    "apps/evolution/src/core/",
    "apps/evolution/src/security/",
    "apps/evolution/src/storage/",
    "apps/evolution/src/app/",
    "apps/evolution/src/github/",
    "apps/evolution/src/policy/",
    "apps/evolution/src/api/",
    "apps/evolution/config/",
    "apps/api/",
    "apps/agent/src/",
    "deploy/",
    ".github/",
  ],
};

export function pathAllowed(path: string, limits: PatchLimits): boolean {
  const p = path.replace(/^\.\//, "");
  if (limits.forbiddenPaths.some((f) => p.startsWith(f))) return false;
  return limits.allowedPaths.some((a) => p.startsWith(a));
}

export class PatchPlanner {
  constructor(private readonly limits: PatchLimits = DEFAULT_PATCH_LIMITS) {}

  plan(input: {
    findingId: string;
    title: string;
    spec: string;
    targetPaths: string[];
    acceptanceTest: string;
  }): PatchRequest {
    if (!input.title?.trim() || !input.spec?.trim()) throw new Error("patch request needs title and spec");
    if (!input.acceptanceTest?.trim()) throw new Error("patch request needs acceptanceTest");
    if (!input.targetPaths.length) throw new Error("patch request needs targetPaths");
    if (input.targetPaths.length > this.limits.maxFiles) {
      throw new Error(`too many files: ${input.targetPaths.length} > ${this.limits.maxFiles}`);
    }
    for (const p of input.targetPaths) {
      if (!pathAllowed(p, this.limits)) throw new Error(`path not allowed: ${p}`);
    }
    return {
      id: newId("patch"),
      findingId: input.findingId,
      title: input.title.trim(),
      spec: input.spec.trim(),
      targetPaths: [...input.targetPaths],
      acceptanceTest: input.acceptanceTest.trim(),
      status: "proposed",
      attempts: 0,
      created_at: new Date().toISOString(),
    };
  }
}

export function countChangedLines(files: Record<string, string>): number {
  return Object.values(files).reduce((a, c) => a + c.split("\n").length, 0);
}
