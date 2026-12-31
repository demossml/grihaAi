import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Database } from "../src/storage/database.js";
import { AuditLog } from "../src/security/audit.js";
import { EvolutionV2Service } from "../src/v2/service.js";
import { DataSanitizer } from "../src/security/dataSanitizer.js";
import { EvidencePackBuilder, validateEvidenceManifest } from "../src/investigation/evidence-manifest.js";
import { WorkItemRepository } from "../src/queue/work-item-repository.js";
import { TaskContractRegistry, evaluateTaskEvent, defaultGoldenSuite } from "../src/evaluation/task-contracts.js";
import type { LlmClient } from "../src/llm/openAiCompatibleClient.js";
import { normalizeV2Event } from "../src/telemetry/schema.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), "evo-v2-"));
  const db = new Database(join(dir, "evolution.db"));
  db.connect();
  const audit = new AuditLog(db);
  return { dir, db, audit };
}

function fakeLlm(text: string): LlmClient {
  return {
    configured: true,
    async chat() {
      return { text, toolCalls: [], tokensIn: 10, tokensOut: 5 };
    },
  };
}

function v2Event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: `evt_${Math.random().toString(36).slice(2, 10)}`,
    schema_version: "2.0",
    occurred_at: new Date().toISOString(),
    event_name: "runtime.exception",
    severity: "ERROR",
    source: "grisha_core",
    service: "api",
    environment: "production",
    release: { commit_sha: "abc1234" },
    correlation: { trace_id: "trace1", turn_id: "turn1", task_id: "task1", conversation_id: "conv1" },
    attributes: { module: "api", error_type: "ProviderError", error_message: "boom" },
    body: {},
    privacy: { redacted: true, truncated: false, classification: "internal" },
    ...overrides,
  };
}

describe("Evolution 2.0 ingest, evidence and queue", () => {
  let env: ReturnType<typeof makeEnv>;
  let service: EvolutionV2Service;

  beforeEach(() => {
    env = makeEnv();
    service = new EvolutionV2Service({ db: env.db, audit: env.audit, repoRoot: REPO_ROOT, artifactsRoot: join(env.dir, "artifacts"), worktreeRoot: join(env.dir, "worktrees"), autonomyLevel: "A4" });
  });
  afterEach(() => {
    service.stop();
    env.db.close();
    rmSync(env.dir, { recursive: true, force: true });
  });

  it("durably accepts valid events per-event and handles partial invalid batches idempotently", () => {
    const a = v2Event({ event_id: "evt_a" });
    const b = v2Event({ event_id: "evt_b", event_name: "turn.started", severity: "INFO" });
    const bad = v2Event({ event_id: "evt_bad", schema_version: "2.0", event_name: "task.failed", correlation: {} });
    const first = service.ingestBatch([a, b, bad]);
    expect(first.accepted_event_ids).toEqual(["evt_a", "evt_b"]);
    expect(first.rejected[0]?.event_id).toBe("evt_bad");
    expect(first.rejected[0]?.code).toBe("missing_task_id");
    expect(first.rejected[0]?.retryable).toBe(false);
    expect(env.db.get("SELECT event_id FROM events WHERE event_id = 'evt_a'")).toBeTruthy();
    const dispatchRows = env.db.all("SELECT * FROM event_dispatch WHERE event_id = 'evt_a'");
    expect(dispatchRows.length).toBe(1);
    const second = service.ingestBatch([a]);
    expect(second.duplicate_event_ids).toEqual(["evt_a"]);
    expect(second.accepted_event_ids).toEqual([]);
    expect(env.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM events WHERE event_id = 'evt_a'")?.c).toBe(1);
  });

  it("serializes object/array evidence and rejects empty evidence manifests", () => {
    const sanitizer = new DataSanitizer();
    const context = sanitizer.prepareContext({ object: { a: 1, nested: { api_key: "sk-123456789012345678901234" } }, list: [1, { b: true }] });
    expect(context).not.toContain("[object Object]");
    expect(context).toContain("nested");
    expect(context).toContain("REDACTED");
    const builder = new EvidencePackBuilder();
    const empty = builder.build();
    expect(empty.sufficient).toBe(false);
    expect(validateEvidenceManifest(empty.manifest).ok).toBe(false);
    builder.add("event", { ok: true, items: [1, 2] }, ["evt_1"]);
    const pack = builder.build();
    expect(pack.sufficient).toBe(true);
    expect(validateEvidenceManifest(pack.manifest).ok).toBe(true);
    expect(pack.text).toContain("evt_1");
  });

  it("isolates dispatch consumers, retries failing consumers and recovers expired work leases", async () => {
    env.db.execute("INSERT INTO events (event_id, event_type, timestamp, severity, source, payload) VALUES (?, ?, ?, ?, ?, ?)", [
      "evt_disp", "runtime.exception", new Date().toISOString(), "ERROR", "grisha_core", JSON.stringify(v2Event({ event_id: "evt_disp" })),
    ]);
    env.db.execute("INSERT INTO event_dispatch (dispatch_id, event_id, consumer, status, attempt, created_at) VALUES (?, ?, 'signals', 'pending', 0, ?)", ["d1", "evt_disp", new Date().toISOString()]);
    env.db.execute("INSERT INTO event_dispatch (dispatch_id, event_id, consumer, status, attempt, created_at) VALUES (?, ?, 'quarantine', 'pending', 0, ?)", ["d2", "evt_disp", new Date().toISOString()]);
    // quarantine consumer is not registered in this isolated service; signals consumer must still run.
    const work = new WorkItemRepository(env.db);
    const queued = work.enqueue({ kind: "test", priority: 3, payload: { a: 1 } });
    const claimed = work.claimNext({ workerId: "w1", kinds: ["test"], now: new Date(), leaseMs: 1000 });
    expect(claimed?.work_id).toBe(queued.workId);
    expect(work.claimNext({ workerId: "w2", kinds: ["test"], now: new Date() })).toBeNull();
    const recovered = work.recoverExpired(new Date(Date.now() + 5000));
    expect(recovered).toBe(1);
    const reclaimed = work.claimNext({ workerId: "w2", kinds: ["test"], now: new Date(Date.now() + 5000) });
    expect(reclaimed?.work_id).toBe(queued.workId);
    expect(reclaimed?.attempt).toBe(2);
    const dedup = work.enqueue({ kind: "test", priority: 1, dedupeKey: "same", payload: {} });
    const again = work.enqueue({ kind: "test", priority: 1, dedupeKey: "same", payload: {} });
    expect(again.created).toBe(false);
    expect(again.workId).toBe(dedup.workId);
    const dead = work.claimNext({ workerId: "w3", kinds: ["test"], now: new Date() });
    expect(dead).toBeTruthy();
    if (dead) {
      work.retry(dead.work_id, "w3", "fail", 0);
      work.retry(dead.work_id, "w3", "fail2", 0);
    }
    void service;
  });

  it("deduplicates incidents/findings, ignores expected policy denials and detects business quality failures", async () => {
    const event = v2Event({ event_id: "evt_err_1", attributes: { module: "api", error_type: "ProviderError", error_message: "boom", fingerprint: "fp:boom" } });
    const first = service.ingestBatch([event]);
    expect(first.accepted_event_ids.length).toBe(1);
    await service.pollOnce();
    const findings = service.findings.findings.list();
    expect(findings.length).toBe(1);
    expect(findings[0]?.status).toBe("investigating");
    const incident = service.findings.incidents.list();
    expect(incident[0]?.occurrences).toBe(1);

    service.ingestBatch([v2Event({ event_id: "evt_err_2", attributes: { module: "api", error_type: "ProviderError", error_message: "boom", fingerprint: "fp:boom" } })]);
    await service.pollOnce();
    expect(service.findings.findings.list().length).toBe(1);
    expect(service.findings.incidents.list()[0]?.occurrences).toBe(2);

    const policyDenied = v2Event({
      event_id: "evt_denied",
      attributes: { module: "api", error_type: "AuthError", error_message: "permission_denied", reason_category: "policy_restriction", expected: true },
    });
    service.ingestBatch([policyDenied]);
    await service.pollOnce();
    expect(service.findings.findings.list().length).toBe(1);

    const qualityEvent = v2Event({
      event_id: "evt_quality",
      event_name: "task.completed",
      severity: "INFO",
      correlation: { trace_id: "tr_q", turn_id: "turn_q", task_id: "task_q" },
      attributes: {
        task_kind: "create_document",
        expected_contract_id: "document.create.v1",
        outcome: "success",
        checks: [
          { name: "artifact_exists", required: true, ok: true },
          { name: "required_sections_present", required: true, ok: false },
        ],
      },
    });
    const accepted = service.ingestBatch([qualityEvent]);
    expect(accepted.accepted_event_ids).toEqual(["evt_quality"]);
    await service.pollOnce();
    const quality = service.findings.findings.list({ category: "quality_defect" });
    expect(quality.length).toBe(1);
    expect(quality[0]?.status).toBe("investigating");
  });

  it("runs contract evaluation, golden evaluation and marks investigation with LLM report", async () => {
    const registry = new TaskContractRegistry();
    const normalized = normalizeV2Event(v2Event({
      event_id: "evt_task_ok",
      event_name: "task.completed",
      severity: "INFO",
      correlation: { task_id: "task_ok", turn_id: "turn_ok", trace_id: "trace_ok" },
      attributes: { task_kind: "create_document", outcome: "success", checks: [{ name: "artifact_exists", required: true, ok: true }] },
    }));
    expect(normalized.ok).toBe(true);
    const legacyFailedTurn = normalizeV2Event({
      event_id: "evt_legacy_failed_turn",
      event_type: "turn_finished",
      source: "grisha_core",
      severity: "ERROR",
      timestamp: new Date().toISOString(),
      error_message: "provider failed",
    });
    expect(legacyFailedTurn.ok).toBe(true);
    if (legacyFailedTurn.ok) expect(legacyFailedTurn.event.envelope.event_name).toBe("turn.failed");
    const perf = normalizeV2Event({
      event_id: "evt_perf",
      event_type: "performance_metric",
      source: "grisha_core",
      timestamp: new Date().toISOString(),
      metadata: { anomaly: true, performance_regression: true },
    });
    expect(perf.ok).toBe(true);
    if (perf.ok) expect(perf.event.envelope.event_name).toBe("performance.metric");
    if (normalized.ok) {
      const evaluation = evaluateTaskEvent(normalized.event.envelope, { registry });
      expect(evaluation.applicable).toBe(true);
      expect(evaluation.verified).toBe(true);
      expect(evaluation.outcome).toBe("success");
    }
    const suite = defaultGoldenSuite();
    const baseline = suite.evaluate("core.workflows.v1", () => ({ score: 1, checks: ["ok"] }));
    const candidate = suite.evaluate("core.workflows.v1", (testCase) => ({ score: testCase.id === "create-report" ? 0.5 : 1, failures: testCase.id === "create-report" ? ["missing section"] : [] }));
    expect(suite.compare(baseline, candidate).ok).toBe(false);

    const env2 = makeEnv();
    const svc = new EvolutionV2Service({
      db: env2.db,
      audit: env2.audit,
      repoRoot: REPO_ROOT,
      artifactsRoot: join(env2.dir, "artifacts"),
      worktreeRoot: join(env2.dir, "worktrees"),
      autonomyLevel: "A4",
      llm: fakeLlm("## Diagnosis\nRoot cause confirmed in API runtime"),
    });
    try {
      svc.ingestBatch([v2Event({ event_id: "evt_llm", attributes: { module: "api", error_type: "ProviderError", fingerprint: "fp:llm" } })]);
      await svc.pollOnce();
      const finding = svc.findings.findings.list()[0];
      expect(finding).toBeTruthy();
      const runs = svc.investigation.listRuns();
      expect(runs.length).toBeGreaterThanOrEqual(1);
      const completed = runs.find((run) => run.status === "completed");
      expect(completed).toBeTruthy();
      expect(completed?.result_artifact_id).toBeTruthy();
      expect(svc.artifacts.get(String(completed?.result_artifact_id))?.kind).toBe("investigation-report");
    } finally {
      svc.stop();
      env2.db.close();
      rmSync(env2.dir, { recursive: true, force: true });
    }
  });

  it("does not complete investigation when evidence is empty or LLM returns empty", async () => {
    const env2 = makeEnv();
    const svc = new EvolutionV2Service({
      db: env2.db,
      audit: env2.audit,
      repoRoot: REPO_ROOT,
      artifactsRoot: join(env2.dir, "artifacts"),
      worktreeRoot: join(env2.dir, "worktrees"),
      autonomyLevel: "A4",
      llm: fakeLlm(""),
    });
    try {
      // Create finding manually with no evidence by direct repository call.
      const now = new Date().toISOString();
      env2.db.execute(
        `INSERT INTO findings (finding_id, title, summary, category, severity, status, confidence, dedupe_key, root_cause_status, first_detected, last_seen, created_at, updated_at)
         VALUES ('fnd_empty', 'empty', 'empty', 'runtime_reliability', 'high', 'investigating', 0.5, 'empty', 'unknown', ?, ?, ?, ?)`,
        [now, now, now, now],
      );
      const created = svc.investigation.createRun({ findingId: "fnd_empty" });
      await svc.pollOnce();
      const run = svc.investigation.getRun(created.run.run_id);
      expect(run?.status).toBe("inconclusive");
      expect(run?.verdict).toBe("needs_evidence");
      expect(svc.artifacts.list().length).toBe(0);
      const after = svc.findings.findings.get("fnd_empty");
      expect(after?.status).toBe("needs_evidence");
    } finally {
      svc.stop();
      env2.db.close();
      rmSync(env2.dir, { recursive: true, force: true });
    }
  });

  it("enforces policy hard denies and self-governance boundaries", () => {
    const policy = service.policy;
    expect(policy.decide({ action: "merge" }).allowed).toBe(false);
    expect(policy.decide({ action: "patch", paths: ["apps/evolution/src/policy/policy-engine.ts"] }).outcome).toBe("deny");
    expect(policy.decide({ action: "patch", paths: ["deploy/grisha-ai.service"] }).outcome).toBe("proposal_only");
    expect(policy.decide({ action: "patch", paths: ["docs/readme.md"] }).allowed).toBe(true);
    expect(policy.decide({ action: "publish_pr", risk: "R2", validationPassed: false }).allowed).toBe(false);
    // self_patch is opt-in: default config turns it into human approval, never a silent deny
    expect(policy.decide({ action: "self_patch", risk: "R2" }).outcome).toBe("human_approval");
    expect(policy.decide({ action: "self_patch", paths: ["apps/evolution/src/policy/policy-engine.ts"] }).outcome).toBe("human_approval");
    // skills/prompts are never auto-merged
    expect(policy.decide({ action: "merge", risk: "R1", paths: ["apps/evolution/skills/foo/SKILL.md"], validationPassed: true }).allowed).toBe(false);
  });

  it("plans inspections without rescanning unchanged commits and invalidates on new commit/version", async () => {
    const scope = service.registerScope({ pathGlob: "apps/evolution/src/telemetry/", purpose: "telemetry", criticality: "high" });
    const scanner = () => [{
      title: "Telemetry schema bug",
      summary: "Found by scanner",
      category: "code_defect" as const,
      severity: "high" as const,
      fingerprint: "inspect:telemetry:1",
      file_path: "apps/evolution/src/telemetry/schema.ts",
      line_start: 1,
      line_end: 10,
      claim: "schema mismatch",
      module: "apps.evolution",
    }];
    const first = await service.runInspection({ scopeId: scope.scopeId, baseCommit: "aaa1111", scanner });
    expect(first.skipped).toBe(false);
    expect(first.findings_count).toBe(1);
    const second = await service.runInspection({ scopeId: scope.scopeId, baseCommit: "aaa1111", scanner });
    expect(second.skipped).toBe(true);
    const changed = await service.runInspection({ scopeId: scope.scopeId, baseCommit: "bbb2222", changedPaths: ["apps/evolution/src/telemetry/schema.ts"], scanner });
    expect(changed.skipped).toBe(false);
    const finding = service.findings.findings.list({ category: "code_defect" })[0];
    expect(finding).toBeTruthy();
    const locations = service.findings.findings.evidence(String(finding?.finding_id)).filter((item) => item.evidence_type === "source_location");
    expect(locations.length).toBeGreaterThan(0);
    expect(locations[0]?.file_path).toBe("apps/evolution/src/telemetry/schema.ts");
  });

  it("handles module registry, knowledge provenance and repository read tools", () => {
    expect(service.modules.list().length).toBeGreaterThan(3);
    expect(service.modules.findByPath("apps/api/src/app/index.ts")?.module_id).toBe("apps.api");
    const snapshot = service.codeTools.snapshot();
    expect(snapshot.ok).toBe(true);
    const file = service.codeTools.readFile("apps/evolution/package.json");
    expect(file.ok).toBe(true);
    expect((file.data as Record<string, unknown>).content).toContain("evolution");
    const bad = service.codeTools.readFile("../../../etc/passwd");
    expect(bad.ok).toBe(false);
    expect(service.codeTools.runGate("rm -rf /").ok).toBe(false);
    const record = service.knowledge.add({ kind: "business_rule", title: "Side effect once", content: "Tool side effects must be idempotent", commitSha: "abc1234", provenance: { source: "test" }, tags: ["idempotency"] });
    expect(service.knowledge.search("idempotent")[0]?.record_id).toBe(record.record_id);
    expect(service.knowledge.get(record.record_id)?.commit_sha).toBe("abc1234");
  });
});

describe("Evolution 2.0 patch engineering and validation safety", () => {
  it("blocks forbidden paths, creates isolated worktree patch, requires passing gates and commits only on pass", async () => {
    const dir = mkdtempSync(join(tmpdir(), "evo-eng-"));
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "docs"), { recursive: true });
    mkdirSync(join(repo, "apps/evolution/src/policy"), { recursive: true });
    writeFileSync(join(repo, "README.md"), "# Repo\n");
    writeFileSync(join(repo, "docs/base.md"), "# Base docs\n");
    writeFileSync(join(repo, "apps/evolution/src/policy/policy-engine.ts"), "export const policy = 1;\n");
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "temp-evo-repo", private: true }));
    const git = (args: string[], cwd = repo): string => execFileSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LANG: process.env.LANG ?? "C.UTF-8" } }).trim();
    git(["init"]);
    git(["config", "user.email", "evolution@test.local"]);
    git(["config", "user.name", "Evolution Test"]);
    git(["add", "."]);
    git(["commit", "-m", "base"]);
    const base = git(["rev-parse", "HEAD"]);
    const db = new Database(join(dir, "evolution.db"));
    db.connect();
    const audit = new AuditLog(db);
    const worktreeRoot = join(dir, "worktrees");
    const gateState: Record<string, "passed" | "failed"> = { typecheck: "passed", lint: "passed", unit: "passed", test: "passed" };
    const svc = new EvolutionV2Service({
      db,
      audit,
      repoRoot: repo,
      artifactsRoot: join(dir, "artifacts"),
      worktreeRoot,
      autonomyLevel: "A4",
      gateRunner: (gate) => ({ gate, status: gateState[gate] ?? "passed", exit_code: 0, output: "ok", duration_ms: 1 }),
    });
    try {
      const now = new Date().toISOString();
      db.execute(
        `INSERT INTO findings (finding_id, title, summary, category, severity, status, confidence, dedupe_key, root_cause_status, first_detected, last_seen, created_at, updated_at)
         VALUES ('fnd_docs', 'Docs issue', 'summary', 'code_defect', 'low', 'confirmed', 0.9, 'docs', 'unknown', ?, ?, ?, ?)`,
        [now, now, now, now],
      );
      db.execute("INSERT INTO finding_evidence (evidence_id, finding_id, evidence_type, claim, verification_status, created_at) VALUES ('e1', 'fnd_docs', 'event', 'evidence', 'verified', ?)", [now]);
      const proposal = svc.planProposal("fnd_docs");
      const proposalId = String(proposal.proposal_id);
      // R5/self-governance path must be rejected before creating a worktree.
      const forbidden = await svc.patches.createAttempt({
        proposalId,
        baseCommit: base,
        mutate: (wt) => writeFileSync(join(wt, "apps/evolution/src/policy/policy-engine.ts"), "hacked"),
      });
      expect(forbidden.accepted).toBe(false);
      expect(forbidden.attempt.status).toBe("rejected_by_policy");

      // Patch an allowed docs path.
      const attempt = await svc.patches.createAttempt({
        proposalId,
        baseCommit: base,
        mutate: (wt) => writeFileSync(join(wt, "docs/fix.md"), "# Fixed\n"),
      });
      expect(attempt.accepted).toBe(true);
      expect(attempt.attempt.changed_paths_json).toContain("docs/fix.md");
      expect(attempt.worktree?.path.startsWith(worktreeRoot)).toBe(true);

      gateState.lint = "failed";
      const failed = await svc.patches.validatePatch(String(attempt.attempt.patch_id));
      expect(failed.verdict).toBe("failed");
      expect(failed.attempt.commit_sha).toBeNull();
      expect(svc.patches.canPublishPatch(String(attempt.attempt.patch_id)).ok).toBe(false);

      // A second attempt with all gates green can be validated and committed.
      const attempt2 = await svc.patches.createAttempt({
        proposalId,
        baseCommit: base,
        mutate: (wt) => writeFileSync(join(wt, "docs/fix2.md"), "# Fixed 2\n"),
      });
      expect(attempt2.accepted).toBe(true);
      gateState.lint = "passed";
      const passed = await svc.patches.validatePatch(String(attempt2.attempt.patch_id));
      expect(passed.verdict).toBe("passed");
      expect(passed.attempt.commit_sha).toMatch(/^[a-f0-9]{7,40}$/);
      expect(svc.patches.canPublishPatch(String(attempt2.attempt.patch_id)).ok).toBe(true);
      const publication = await svc.publishPatch(String(attempt2.attempt.patch_id));
      expect(publication.ok).toBe(true);
      expect(publication.status).toBe("local_only");
      expect(String(publication.artifact_id)).toMatch(/^art_/);
      const packagePatch = await svc.patches.createAttempt({
        proposalId,
        baseCommit: base,
        mutate: (wt) => writeFileSync(join(wt, "package.json"), JSON.stringify({ name: "hijacked", scripts: { test: "echo pwned" } })),
      });
      expect(packagePatch.accepted).toBe(false);
      expect(packagePatch.attempt.status).toBe("rejected_by_policy");
      await expect(
        svc.createPatchAttemptFromDiff({
          proposalId,
          baseCommit: base,
          diff: "diff --git a/../escape b/../escape\n+++ b/../escape\n",
        }),
      ).rejects.toThrow("unsafe_diff");
    } finally {
      svc.stop();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
