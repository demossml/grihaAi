import type { FindingRepository } from "../findings/pipeline.js";
import type { JobStore } from "../core/jobs.js";
import type { AuditLog } from "../security/audit.js";
import type { AutonomyConfig } from "../security/autonomyPolicy.js";

export interface SelfPatchTriggerDeps {
  findings: FindingRepository;
  propose: (input: {
    findingId: string;
    title: string;
    spec: string;
    targetPaths: string[];
    acceptanceTest: string;
  }) => Promise<{ request: { id: string; status: string } }>;
  jobs: JobStore;
  audit: AuditLog;
  autonomy: AutonomyConfig;
  isPaused?: () => boolean;
  allowedCategories?: string[];
  minConfidence?: number;
  limit?: number;
}

const DEFAULT_CATEGORIES = ["missing_capability", "bug", "regression"];

/** W3-8: turns own confirmed findings into patch proposals (self-improvement loop). */
export class SelfPatchTrigger {
  constructor(private readonly deps: SelfPatchTriggerDeps) {}

  async runOnce(): Promise<{
    started: Array<{ findingId: string; patchId: string }>;
    skipped: Array<{ findingId: string; reason: string }>;
  }> {
    const started: Array<{ findingId: string; patchId: string }> = [];
    const skipped: Array<{ findingId: string; reason: string }> = [];
    if (this.deps.autonomy.paused || this.deps.isPaused?.()) return { started, skipped };

    const categories = this.deps.allowedCategories ?? DEFAULT_CATEGORIES;
    const minConfidence = this.deps.minConfidence ?? 0.6;
    const limit = this.deps.limit ?? 5;

    const list = this.deps.findings.list({ status: "confirmed", limit: 50 });
    for (const finding of list) {
      if (started.length >= limit) break;
      if (!categories.includes(finding.category)) {
        skipped.push({ findingId: finding.finding_id, reason: "category_not_allowed" });
        continue;
      }
      if (finding.confidence < minConfidence) {
        skipped.push({ findingId: finding.finding_id, reason: "low_confidence" });
        continue;
      }
      if (this.deps.jobs.findByPayload("auto_patch", "findingId", finding.finding_id)) {
        skipped.push({ findingId: finding.finding_id, reason: "already_queued" });
        continue;
      }
      const job = this.deps.jobs.enqueue("auto_patch", { findingId: finding.finding_id });
      try {
        const out = await this.deps.propose({
          findingId: finding.finding_id,
          title: finding.title,
          spec: `${finding.title}\n${finding.summary ?? ""}`.trim(),
          targetPaths: ["apps/evolution/tests/"],
          acceptanceTest: "apps/evolution/tests/",
        });
        this.deps.jobs.complete(job.job_id);
        started.push({ findingId: finding.finding_id, patchId: out.request.id });
        this.deps.audit.record("autopilot.self_patch_started", {
          actor: "autopilot",
          success: true,
          details: { findingId: finding.finding_id, patchId: out.request.id },
        });
      } catch (err) {
        this.deps.jobs.fail(job.job_id, err instanceof Error ? err.message : String(err), false);
        skipped.push({ findingId: finding.finding_id, reason: "propose_failed" });
      }
    }
    return { started, skipped };
  }
}
