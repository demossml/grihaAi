import { describe, it, expect } from "vitest";
import { evaluatePatch, type AutonomyConfig } from "../src/security/autonomyPolicy.js";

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
  auto_merge_paths: ["apps/evolution/src/codegen/", "apps/evolution/tests/", "docs/"],
};

const ok = { files: ["docs/RUNBOOK.md"], linesChanged: 10, testsPassed: true, tokensUsed: 0 };

describe("W3-1 — evaluatePatch", () => {
  it("allows a small green patch inside auto_merge_paths", () => {
    expect(evaluatePatch(ok, cfg)).toEqual({ allowed: true, outcome: "allow", reason: "autonomy_allowed" });
  });
  it("denies when paused", () => {
    expect(evaluatePatch(ok, { ...cfg, paused: true })).toMatchObject({ allowed: false, outcome: "deny", reason: "autonomy_paused" });
  });
  it("denies too many files", () => {
    expect(evaluatePatch({ ...ok, files: ["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md", "docs/e.md", "docs/f.md"] }, cfg)).toMatchObject({ outcome: "deny", reason: "too_many_files" });
  });
  it("denies too many lines", () => {
    expect(evaluatePatch({ ...ok, linesChanged: 301 }, cfg)).toMatchObject({ outcome: "deny", reason: "too_many_lines" });
  });
  it("denies red tests", () => {
    expect(evaluatePatch({ ...ok, testsPassed: false }, cfg)).toMatchObject({ outcome: "deny", reason: "tests_not_green" });
  });
  it("routes paths outside auto_merge_paths to human approval", () => {
    expect(evaluatePatch({ ...ok, files: ["apps/evolution/src/security/x.ts"] }, cfg)).toMatchObject({
      outcome: "human_approval",
      reason: "outside_auto_merge_paths:apps/evolution/src/security/x.ts",
    });
  });
});
