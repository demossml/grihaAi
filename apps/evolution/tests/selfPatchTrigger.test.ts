import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/storage/database.js";
import { AuditLog } from "../src/security/audit.js";
import { JobStore } from "../src/core/jobs.js";
import { SelfPatchTrigger } from "../src/codegen/selfPatchTrigger.js";
import type { AutonomyConfig } from "../src/security/autonomyPolicy.js";
import type { FindingRepository, FindingRecord } from "../src/findings/pipeline.js";

const cfg: AutonomyConfig = {
  max_level: "A5",
  default_decision: "deny",
  allow_main_merge: true,
  allow_main_write: false,
  allow_deploy: true,
  max_files_per_patch: 5,
  max_lines_per_patch: 300,
  max_merges_per_day: 5,
  max_tokens_per_day: 300_000,
  require_green_tests: true,
  allow_self_patch: false,
  self_patch_interval_minutes: 60,
  paused: false,
  auto_merge_paths: ["apps/evolution/tests/"],
};

function finding(over: Partial<FindingRecord>): FindingRecord {
  return {
    finding_id: "fnd_x",
    title: "Missing capability",
    summary: "summary",
    category: "missing_capability",
    severity: "medium",
    status: "confirmed",
    confidence: 0.8,
    dedupe_key: "k",
    ...over,
  } as FindingRecord;
}

describe("W3-8 — SelfPatchTrigger", () => {
  let dir: string;
  let db: Database;
  let audit: AuditLog;
  let jobs: JobStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "evo-sp-"));
    db = new Database(join(dir, "t.db"));
    db.connect();
    audit = new AuditLog(db);
    jobs = new JobStore(db);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts a patch for a confirmed high-confidence finding and skips the rest", async () => {
    const rows = [
      finding({ finding_id: "fnd_ok" }),
      finding({ finding_id: "fnd_candidate", status: "candidate" }),
      finding({ finding_id: "fnd_low", confidence: 0.2 }),
    ];
    const list = vi.fn((f: { status?: string } = {}) => rows.filter((r) => !f.status || r.status === f.status));
    const propose = vi.fn(async () => ({ request: { id: "patch_1", status: "ready_for_review" } }));
    const trigger = new SelfPatchTrigger({
      findings: { list } as unknown as FindingRepository,
      propose,
      jobs,
      audit,
      autonomy: cfg,
    });
    const res = await trigger.runOnce();
    expect(res.started).toEqual([{ findingId: "fnd_ok", patchId: "patch_1" }]);
    expect(res.skipped.map((s) => s.findingId)).toEqual(["fnd_low"]);
    expect(propose).toHaveBeenCalledOnce();
    expect(jobs.findByPayload("auto_patch", "findingId", "fnd_ok")).toBeTruthy();
  });

  it("skips findings that were already queued", async () => {
    jobs.enqueue("auto_patch", { findingId: "fnd_ok" });
    const trigger = new SelfPatchTrigger({
      findings: { list: () => [finding({ finding_id: "fnd_ok" })] } as unknown as FindingRepository,
      propose: vi.fn(async () => ({ request: { id: "p", status: "s" } })),
      jobs,
      audit,
      autonomy: cfg,
    });
    const res = await trigger.runOnce();
    expect(res.started).toEqual([]);
    expect(res.skipped[0]).toEqual({ findingId: "fnd_ok", reason: "already_queued" });
  });

  it("does nothing when paused", async () => {
    const list = vi.fn(() => [finding({ finding_id: "fnd_ok" })]);
    const trigger = new SelfPatchTrigger({
      findings: { list } as unknown as FindingRepository,
      propose: vi.fn(),
      jobs,
      audit,
      autonomy: { ...cfg, paused: true },
    });
    expect(await trigger.runOnce()).toEqual({ started: [], skipped: [] });
    expect(list).not.toHaveBeenCalled();
  });

  it("consults the policy engine before proposing and skips on human_approval", async () => {
    const propose = vi.fn(async () => ({ request: { id: "p", status: "s" } }));
    const decide = vi.fn(() => ({ decisionId: "d", action: "self_patch", risk: "R5", allowed: false, outcome: "human_approval", reason: "self_patch_not_enabled", required_gates: [], policy_version: "2", affected_paths: [] }));
    const trigger = new SelfPatchTrigger({
      findings: { list: () => [finding({ finding_id: "fnd_ok" })] } as unknown as FindingRepository,
      propose,
      jobs,
      audit,
      autonomy: cfg,
      policy: { decide: decide as never },
    });
    const res = await trigger.runOnce();
    expect(propose).not.toHaveBeenCalled();
    expect(res.skipped[0]).toEqual({ findingId: "fnd_ok", reason: "policy_human_approval:self_patch_not_enabled" });
    expect(jobs.findByPayload("auto_patch", "findingId", "fnd_ok")).toBeNull();
  });

  it("passes configured target paths to the proposal and re-tries findings whose job failed", async () => {
    const failed = jobs.enqueue("auto_patch", { findingId: "fnd_ok" });
    jobs.fail(failed.job_id, "boom", false);
    const propose = vi.fn(async () => ({ request: { id: "patch_2", status: "ok" } }));
    const trigger = new SelfPatchTrigger({
      findings: { list: () => [finding({ finding_id: "fnd_ok" })] } as unknown as FindingRepository,
      propose,
      jobs,
      audit,
      autonomy: cfg,
      targetPaths: ["apps/evolution/src/codegen/", "apps/evolution/tests/", 42 as never, "../escape"],
    });
    const res = await trigger.runOnce();
    expect(res.started).toEqual([{ findingId: "fnd_ok", patchId: "patch_2" }]);
    expect(propose.mock.calls[0][0].targetPaths).toEqual(["apps/evolution/src/codegen/", "apps/evolution/tests/"]);
  });
});
