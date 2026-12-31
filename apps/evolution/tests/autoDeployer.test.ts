import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/storage/database.js";
import { AuditLog } from "../src/security/audit.js";
import { AutoDeployer, type AfterMergeInput } from "../src/github/autoDeployer.js";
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
  auto_merge_paths: ["docs/"],
};

const input: AfterMergeInput = {
  patchId: "patch_1",
  mergeSha: "m1",
  prNumber: 5,
  branch: "evolution/patch_1",
  title: "Fix docs",
  files: ["docs/x.md"],
  revertBase: { "docs/x.md": "old content" },
};

describe("W3-5 — AutoDeployer", () => {
  let dir: string;
  let db: Database;
  let audit: AuditLog;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "evo-ad-"));
    db = new Database(join(dir, "t.db"));
    db.connect();
    audit = new AuditLog(db);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const makeClient = () => ({
    getHeadSha: vi.fn(async () => "main-sha"),
    createBranch: vi.fn(async () => {}),
    commitFiles: vi.fn(async () => ({ commitSha: "c1" })),
    createPullRequest: vi.fn(async () => ({ url: "https://github.com/o/r/pull/9", number: 9 })),
  });

  it("deploys after a successful self-update and archives state", async () => {
    const updater = { apply: vi.fn(async () => ({ ok: true, reason: "applied" as const, fromSha: "f1", toSha: "m1", testLog: "" })) };
    const archiveState = vi.fn(async () => ({ prUrl: "https://github.com/o/r/pull/77" }));
    const d = new AutoDeployer({ updater, merger: {} as never, client: makeClient() as never, autonomy: cfg, audit, archiveState });
    const res = await d.afterMerge(input);
    expect(res).toEqual({ deployed: true, toSha: "m1" });
    expect(archiveState).toHaveBeenCalledWith("f1");
    expect(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'autopilot.deployed'")?.c).toBe(1);
  });

  it("auto-reverts on a failed self-update", async () => {
    const updater = { apply: vi.fn(async () => ({ ok: false, reason: "tests_failed" as const, fromSha: "f1", toSha: "m1", testLog: "" })) };
    const client = makeClient();
    const merger = { evaluateAndMerge: vi.fn(async () => ({ merged: true, outcome: "merged", reason: "merged", mergeSha: "r1" })) };
    const d = new AutoDeployer({ updater, merger: merger as never, client: client as never, autonomy: cfg, audit, archiveState: vi.fn(async () => ({})) });
    const res = await d.afterMerge(input);
    expect(res).toMatchObject({ deployed: false, reverted: true, revertPrUrl: "https://github.com/o/r/pull/9", reason: "tests_failed" });
    expect(client.createBranch).toHaveBeenCalledWith("evolution/revert-patch_1", "main-sha");
    expect(client.commitFiles).toHaveBeenCalledWith("evolution/revert-patch_1", "revert: Fix docs", { "docs/x.md": "old content" });
    expect(merger.evaluateAndMerge).toHaveBeenCalledOnce();
    expect(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'autopilot.auto_revert'")?.c).toBe(1);
  });

  it("does nothing when deploy is disabled", async () => {
    const updater = { apply: vi.fn() };
    const d = new AutoDeployer({ updater, merger: {} as never, client: makeClient() as never, autonomy: { ...cfg, allow_deploy: false }, audit, archiveState: vi.fn(async () => ({})) });
    const res = await d.afterMerge(input);
    expect(res).toEqual({ deployed: false, reason: "deploy_disabled" });
    expect(updater.apply).not.toHaveBeenCalled();
  });
});
