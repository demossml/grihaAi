import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/storage/database.js";
import { AuditLog } from "../src/security/audit.js";
import { PolicyEngine } from "../src/policy/policy-engine.js";
import { JobStore } from "../src/core/jobs.js";
import { AutoMerger, type AutoMergeInput } from "../src/github/autoMerger.js";
import type { AutonomyConfig } from "../src/security/autonomyPolicy.js";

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
  auto_merge_paths: ["docs/", "apps/evolution/tests/"],
};

const input = (over: Partial<AutoMergeInput> = {}): AutoMergeInput => ({
  patchId: "patch_1",
  prNumber: 5,
  branch: "evolution/patch_1",
  files: ["docs/x.md"],
  linesChanged: 10,
  testsPassed: true,
  tokensUsed: 100,
  ...over,
});

describe("W3-4 — AutoMerger", () => {
  let dir: string;
  let db: Database;
  let audit: AuditLog;
  let jobs: JobStore;
  let policy: PolicyEngine;

  const makeClient = (merged = true, prMerged = false) => ({
    getPullRequest: vi.fn(async () => ({ number: 5, state: "open", merged: prMerged, head: { ref: "evolution/patch_1", sha: "h1" }, base: { ref: "main" }, title: "t" })),
    mergePullRequest: vi.fn(async () => ({ merged, sha: merged ? "m1" : "", message: merged ? "ok" : "conflict" })),
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "evo-am-"));
    db = new Database(join(dir, "t.db"));
    db.connect();
    audit = new AuditLog(db);
    jobs = new JobStore(db);
    policy = new PolicyEngine(db, audit, { maxLevel: "A5", allowMainActions: true });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("merges an allowed green patch and audits policy.merge", async () => {
    const client = makeClient();
    const onMerged = vi.fn(async () => {});
    const merger = new AutoMerger({ client: client as never, policy, autonomy: cfg, audit, jobs, onMerged });
    const res = await merger.evaluateAndMerge(input());
    expect(res).toMatchObject({ merged: true, outcome: "merged", mergeSha: "m1" });
    expect(client.mergePullRequest).toHaveBeenCalledWith(5, { method: "squash", sha: "h1" });
    expect(onMerged).toHaveBeenCalledOnce();
    expect(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'policy.merge'")?.c).toBe(1);
    expect(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'autopilot.merged'")?.c).toBe(1);
  });

  it("denies red tests without touching GitHub", async () => {
    const client = makeClient();
    const merger = new AutoMerger({ client: client as never, policy, autonomy: cfg, audit, jobs });
    const res = await merger.evaluateAndMerge(input({ testsPassed: false }));
    expect(res).toMatchObject({ merged: false, outcome: "denied", reason: "tests_not_green" });
    expect(client.mergePullRequest).not.toHaveBeenCalled();
  });

  it("routes files outside auto_merge_paths to human_approval", async () => {
    const client = makeClient();
    const merger = new AutoMerger({ client: client as never, policy, autonomy: cfg, audit, jobs });
    const res = await merger.evaluateAndMerge(input({ files: ["apps/evolution/src/security/x.ts"] }));
    expect(res).toMatchObject({ merged: false, outcome: "human_approval" });
  });

  it("stops at the daily merge limit", async () => {
    const client = makeClient();
    const merger = new AutoMerger({ client: client as never, policy, autonomy: { ...cfg, max_merges_per_day: 1 }, audit, jobs });
    await merger.evaluateAndMerge(input());
    const res = await merger.evaluateAndMerge(input({ patchId: "patch_2", prNumber: 6 }));
    expect(res).toMatchObject({ merged: false, outcome: "limit_reached", reason: "daily_merge_limit" });
  });

  it("reports pr_failed when GitHub refuses the merge", async () => {
    const client = makeClient(false);
    const merger = new AutoMerger({ client: client as never, policy, autonomy: cfg, audit, jobs });
    const res = await merger.evaluateAndMerge(input());
    expect(res).toMatchObject({ merged: false, outcome: "pr_failed", reason: "conflict" });
  });

  it("returns already_merged for a merged PR", async () => {
    const client = makeClient(true, true);
    const merger = new AutoMerger({ client: client as never, policy, autonomy: cfg, audit, jobs });
    const res = await merger.evaluateAndMerge(input());
    expect(res).toMatchObject({ merged: true, outcome: "merged", reason: "already_merged" });
    expect(client.mergePullRequest).not.toHaveBeenCalled();
  });

  it("respects the live pause switch", async () => {
    const client = makeClient();
    const merger = new AutoMerger({ client: client as never, policy, autonomy: cfg, audit, jobs, isPaused: () => true });
    const res = await merger.evaluateAndMerge(input());
    expect(res).toMatchObject({ merged: false, reason: "autonomy_paused" });
  });

  it("enforces the daily token budget", async () => {
    const client = makeClient();
    const merger = new AutoMerger({ client: client as never, policy, autonomy: { ...cfg, max_tokens_per_day: 50 }, audit, jobs });
    const res = await merger.evaluateAndMerge(input({ tokensUsed: 100 }));
    expect(res).toMatchObject({ merged: false, outcome: "limit_reached", reason: "daily_token_limit" });
    expect(client.mergePullRequest).not.toHaveBeenCalled();
  });

  it("counts codegen tokens recorded on patch jobs against the daily budget", async () => {
    const client = makeClient();
    const job = jobs.enqueue("patch", { findingId: "fnd_x" });
    jobs.setPayload(job.job_id, { tokensUsed: 60 });
    jobs.complete(job.job_id);
    const merger = new AutoMerger({ client: client as never, policy, autonomy: { ...cfg, max_tokens_per_day: 50 }, audit, jobs });
    const res = await merger.evaluateAndMerge(input({ tokensUsed: 10 }));
    expect(res).toMatchObject({ merged: false, outcome: "limit_reached", reason: "daily_token_limit" });
    expect(client.mergePullRequest).not.toHaveBeenCalled();
  });
});
