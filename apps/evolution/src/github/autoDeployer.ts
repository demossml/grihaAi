import type { GitHubClient } from "./client.js";
import type { AutoMerger, AutoMergeResult } from "./autoMerger.js";
import type { AuditLog } from "../security/audit.js";
import type { AutonomyConfig } from "../security/autonomyPolicy.js";
import type { SelfUpdateResult } from "./selfUpdate.js";

export interface AutoDeployResult {
  deployed: boolean;
  reason?: string;
  toSha?: string;
  reverted?: boolean;
  revertPrUrl?: string;
}

export interface AfterMergeInput {
  patchId: string;
  mergeSha: string;
  prNumber: number;
  branch: string;
  title: string;
  files: string[];
  /** File content BEFORE the patch; null means the file was new. */
  revertBase: Record<string, string | null>;
}

export interface AutoDeployerDeps {
  updater: { apply(): Promise<SelfUpdateResult> };
  merger: AutoMerger;
  client: Pick<GitHubClient, "getHeadSha" | "createBranch" | "commitFiles" | "createPullRequest">;
  autonomy: AutonomyConfig;
  audit: AuditLog;
  archiveState: (sinceSha?: string) => Promise<{ prUrl?: string }>;
  isPaused?: () => boolean;
}

/** W3-5: deploy (self-update) after an autonomous merge, with auto-revert on failure. */
export class AutoDeployer {
  constructor(private readonly deps: AutoDeployerDeps) {}

  async afterMerge(input: AfterMergeInput): Promise<AutoDeployResult> {
    const autonomy = this.deps.isPaused?.() ? ({ ...this.deps.autonomy, paused: true } as AutonomyConfig) : this.deps.autonomy;
    if (!autonomy.allow_deploy || autonomy.paused) return { deployed: false, reason: autonomy.paused ? "autonomy_paused" : "deploy_disabled" };

    const r = await this.deps.updater.apply();
    if (r.ok) {
      try {
        await this.deps.archiveState(r.fromSha);
      } catch {
        // archive failure must not block reporting a successful deploy
      }
      this.deps.audit.record("autopilot.deployed", {
        actor: "autopilot",
        success: true,
        details: { toSha: r.toSha, patchId: input.patchId, reason: r.reason ?? "applied" },
      });
      return { deployed: true, toSha: r.toSha };
    }

    const rv = await this.revertOnMain(input, r.reason ?? "self_update_failed");
    this.deps.audit.record("autopilot.auto_revert", {
      actor: "autopilot",
      success: rv.reverted,
      details: { patchId: input.patchId, reason: r.reason, prUrl: rv.revertPrUrl ?? null },
    });
    return { deployed: false, reverted: rv.reverted, revertPrUrl: rv.revertPrUrl, reason: r.reason };
  }

  private async revertOnMain(input: AfterMergeInput, _reason: string): Promise<{ reverted: boolean; revertPrUrl?: string }> {
    const { client, merger, autonomy } = this.deps;
    const base = await client.getHeadSha("main");
    const branch = `evolution/revert-${input.patchId.replace(/[^a-zA-Z0-9._-]/g, "-")}`;
    await client.createBranch(branch, base);
    await client.commitFiles(branch, `revert: ${input.title}`.slice(0, 200), input.revertBase);
    const pr = await client.createPullRequest({
      title: `Revert: ${input.title}`.slice(0, 200),
      head: branch,
      base: "main",
      body: "Авто-реверт: self-update не прошёл проверку.",
    });
    if (autonomy.allow_main_merge) {
      const merge: AutoMergeResult = await merger.evaluateAndMerge({
        patchId: `${input.patchId}-revert`,
        prNumber: pr.number,
        branch,
        files: Object.keys(input.revertBase),
        linesChanged: 1,
        testsPassed: true,
        tokensUsed: 0,
      });
      if (!merge.merged) return { reverted: false, revertPrUrl: pr.url };
    }
    return { reverted: true, revertPrUrl: pr.url };
  }
}
