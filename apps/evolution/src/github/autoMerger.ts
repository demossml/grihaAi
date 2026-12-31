import type { GitHubClient } from "./client.js";
import type { PolicyEngine } from "../policy/policy-engine.js";
import type { AuditLog } from "../security/audit.js";
import type { JobStore } from "../core/jobs.js";
import { evaluatePatch, type AutonomyConfig } from "../security/autonomyPolicy.js";

export interface AutoMergeInput {
  patchId: string;
  prNumber: number;
  branch: string;
  files: string[];
  linesChanged: number;
  testsPassed: boolean;
  tokensUsed: number;
  issueNumber?: number | null;
  findingId?: string | null;
}

export interface AutoMergeResult {
  merged: boolean;
  outcome: "merged" | "human_approval" | "denied" | "pr_failed" | "limit_reached";
  reason: string;
  mergeSha?: string;
  policyDecisionId?: string;
}

export interface AutoMergerDeps {
  client: GitHubClient;
  policy: PolicyEngine;
  autonomy: AutonomyConfig;
  audit: AuditLog;
  jobs: JobStore;
  /** Optional live pause switch (set from the API kill-switch). */
  isPaused?: () => boolean;
  onMerged?: (r: { mergeSha: string; input: AutoMergeInput }) => Promise<void>;
}

/** W3-4: autonomous merge of an evolution/* PR under autonomy policy. */
export class AutoMerger {
  constructor(private readonly deps: AutoMergerDeps) {}

  private get autonomy(): AutonomyConfig {
    return this.deps.isPaused?.() ? ({ ...this.deps.autonomy, paused: true } as AutonomyConfig) : this.deps.autonomy;
  }

  async evaluateAndMerge(input: AutoMergeInput): Promise<AutoMergeResult> {
    const { client, policy, audit, jobs } = this.deps;
    const autonomy = this.autonomy;

    // 1. autonomy feed-forward limits (paused / files / lines / tests / allowed paths)
    const verdict = evaluatePatch(
      { files: input.files, linesChanged: input.linesChanged, testsPassed: input.testsPassed, tokensUsed: input.tokensUsed },
      autonomy,
    );
    if (verdict.outcome !== "allow") {
      audit.record("autopilot.merge_skipped", {
        actor: "autopilot",
        success: false,
        details: { patchId: input.patchId, reason: verdict.reason },
      });
      return {
        merged: false,
        outcome: verdict.outcome === "deny" ? "denied" : verdict.outcome,
        reason: verdict.reason,
      };
    }

    // 2. daily merge + token limits
    if (jobs.todayDoneCount("auto_merge") >= autonomy.max_merges_per_day) {
      return { merged: false, outcome: "limit_reached", reason: "daily_merge_limit" };
    }
    if (autonomy.max_tokens_per_day > 0) {
      // codegen tokens are recorded on "patch" jobs; "auto_merge" jobs carry the merged subset (+ the current patch).
      const patchTokens = jobs.todaySum("patch", "tokensUsed");
      const mergeTokens = jobs.todaySum("auto_merge", "tokensUsed") + input.tokensUsed;
      const usedToday = Math.max(patchTokens, mergeTokens);
      if (usedToday > autonomy.max_tokens_per_day) {
        return { merged: false, outcome: "limit_reached", reason: "daily_token_limit" };
      }
    }

    // 3. policy gate
    const decision = policy.decide({
      action: "merge",
      paths: input.files,
      validationPassed: input.testsPassed,
      actor: "autopilot",
      targetType: "patch",
      targetId: input.patchId,
    });
    if (!decision.allowed) {
      return {
        merged: false,
        outcome: decision.outcome === "human_approval" ? "human_approval" : "denied",
        reason: decision.reason,
        policyDecisionId: decision.decisionId,
      };
    }

    // 4. already merged?
    const pr = await client.getPullRequest(input.prNumber);
    if (pr.merged) {
      return { merged: true, outcome: "merged", reason: "already_merged", mergeSha: pr.head.sha, policyDecisionId: decision.decisionId };
    }

    // 5. merge
    const res = await client.mergePullRequest(input.prNumber, { method: "squash", sha: pr.head.sha });
    if (!res.merged) {
      return { merged: false, outcome: "pr_failed", reason: res.message || "merge_failed", policyDecisionId: decision.decisionId };
    }

    // 6. record + callbacks
    const job = jobs.enqueue("auto_merge", { patchId: input.patchId, pr: input.prNumber, mergeSha: res.sha, tokensUsed: input.tokensUsed });
    jobs.complete(job.job_id);
    audit.record("autopilot.merged", {
      actor: "autopilot",
      success: true,
      details: { patchId: input.patchId, pr: input.prNumber, mergeSha: res.sha, decision: decision.decisionId },
    });
    await this.deps.onMerged?.({ mergeSha: res.sha, input });
    return { merged: true, outcome: "merged", reason: "merged", mergeSha: res.sha, policyDecisionId: decision.decisionId };
  }
}
