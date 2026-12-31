import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import type { Database } from "../storage/database.js";
import type { AuditLog } from "../security/audit.js";
import type { StorageManager } from "../storage/storageManager.js";
import type { LlmClient } from "../llm/openAiCompatibleClient.js";
import { nowIso } from "../collector/eventModels.js";
import { WorkItemRepository } from "../queue/work-item-repository.js";
import { DispatchWorker, EventDispatchRepository, IngestService, IngestStorageFullError, type IngestResponse } from "../telemetry/ingest-service.js";
import { FindingPipeline, type FindingRecord, type FindingStatus } from "../findings/pipeline.js";
import { InvestigationOrchestrator } from "../investigation/orchestrator.js";
import { ArtifactStore } from "../artifacts/artifact-store.js";
import { RepositoryTools } from "../code/repository-tools.js";
import { ModuleRegistry } from "../code/module-registry.js";
import { InspectionPlanner, defaultStaticScanner, type InspectionRunResult, type InspectionScanner } from "../inspection/planner.js";
import { KnowledgeRepository } from "../knowledge/repository.js";
import { ProposalRepository, SolutionPlanner, type CreateProposalInput } from "../engineering/proposals.js";
import { PolicyEngine, type AutonomyLevel, type PolicyDecision } from "../policy/policy-engine.js";
import { GitWorktreeManager } from "../engineering/worktree.js";
import { SandboxRunner } from "../engineering/sandbox.js";
import { ValidationPlanner, ValidationRunner, sandboxResultToGate } from "../validation/validation.js";
import { PatchController } from "../engineering/patch-controller.js";
import { defaultGoldenSuite, type GoldenEvaluationSuite } from "../evaluation/task-contracts.js";

export interface EvolutionV2Options {
  db: Database;
  audit: AuditLog;
  storageManager?: StorageManager;
  llm?: LlmClient;
  repoRoot?: string;
  artifactsRoot?: string;
  worktreeRoot?: string;
  autonomyLevel?: AutonomyLevel;
  allowMainActions?: boolean;
  allowSelfPatch?: boolean;
  gateRunner?: (gate: string, cwd: string) => Promise<{ gate: string; status: "passed" | "failed" | "skipped" | "inconclusive"; exit_code: number | null; output: string; duration_ms: number; timed_out?: boolean }> | { gate: string; status: "passed" | "failed" | "skipped" | "inconclusive"; exit_code: number | null; output: string; duration_ms: number; timed_out?: boolean };
  modelProfile?: string;
}

export class EvolutionV2Service {
  readonly workItems: WorkItemRepository;
  readonly ingest: IngestService;
  readonly dispatchRepo: EventDispatchRepository;
  readonly findings: FindingPipeline;
  readonly investigation: InvestigationOrchestrator;
  readonly artifacts: ArtifactStore;
  readonly codeTools: RepositoryTools;
  readonly modules: ModuleRegistry;
  readonly inspection: InspectionPlanner;
  readonly knowledge: KnowledgeRepository;
  readonly proposals: ProposalRepository;
  readonly planner: SolutionPlanner;
  readonly policy: PolicyEngine;
  readonly worktrees: GitWorktreeManager;
  readonly sandbox: SandboxRunner;
  readonly validation: ValidationRunner;
  readonly patches: PatchController;
  readonly golden: GoldenEvaluationSuite;
  private readonly dispatchWorker: DispatchWorker;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly audit: AuditLog;
  readonly db: Database;
  private readonly repoRoot: string;

  constructor(private readonly opts: EvolutionV2Options) {
    this.db = opts.db;
    this.audit = opts.audit;
    this.repoRoot = resolve(opts.repoRoot ?? process.cwd());
    this.workItems = new WorkItemRepository(opts.db);
    this.artifacts = new ArtifactStore(opts.db, { root: opts.artifactsRoot ?? join(this.repoRoot, "apps/evolution/data/artifacts") });
    this.ingest = new IngestService(opts.db, { canAccept: opts.storageManager ? () => opts.storageManager!.canAccept() : undefined });
    this.dispatchRepo = new EventDispatchRepository(opts.db);
    this.findings = new FindingPipeline(opts.db, this.workItems);
    this.codeTools = new RepositoryTools(this.repoRoot);
    this.investigation = new InvestigationOrchestrator({
      db: opts.db,
      workItems: this.workItems,
      findings: this.findings.findings,
      artifacts: this.artifacts,
      audit: opts.audit,
      codeTools: this.codeTools,
      ...(opts.llm ? { llm: opts.llm } : {}),
      ...(opts.modelProfile ? { modelProfile: opts.modelProfile } : {}),
    });
    this.modules = new ModuleRegistry(opts.db);
    this.inspection = new InspectionPlanner(opts.db);
    this.knowledge = new KnowledgeRepository(opts.db);
    this.proposals = new ProposalRepository(opts.db);
    this.planner = new SolutionPlanner(this.findings.findings, this.proposals);
    this.policy = new PolicyEngine(opts.db, opts.audit, {
      ...(opts.autonomyLevel ? { maxLevel: opts.autonomyLevel } : {}),
      allowMainActions: opts.allowMainActions ?? false,
      allowSelfPatch: opts.allowSelfPatch ?? false,
    });
    this.worktrees = new GitWorktreeManager({ repoRoot: this.repoRoot, ...(opts.worktreeRoot ? { worktreeRoot: opts.worktreeRoot } : {}) });
    this.sandbox = new SandboxRunner(this.worktrees.worktreeRoot);
    const gateRunner = opts.gateRunner ?? (async (gate: string, cwd: string) => {
      const raw = this.sandbox.run(cwd, gate);
      return sandboxResultToGate(gate, raw);
    });
    this.validation = new ValidationRunner(opts.db, {
      gateRunner,
      audit: opts.audit,
      artifacts: this.artifacts,
      planner: new ValidationPlanner(),
    });
    this.patches = new PatchController({
      db: opts.db,
      policy: this.policy,
      worktrees: this.worktrees,
      validation: this.validation,
      audit: opts.audit,
      artifacts: this.artifacts,
    });
    this.golden = defaultGoldenSuite();
    if (this.modules.list().length === 0) {
      this.modules.seedDefaults(this.codeTools.snapshot().data?.base_commit ?? "unknown");
    }
    this.dispatchWorker = new DispatchWorker(
      opts.db,
      this.dispatchRepo,
      {
        signals: (event) => {
          const result = this.findings.handleEvent(event);
          if (result) {
            opts.audit.record("evolution.finding.created", {
              details: { finding_id: result.finding.finding_id, category: result.finding.category, incident_id: result.incident.incident_id, event_id: event.event_id },
            });
          }
        },
        quarantine: (event) => {
          opts.audit.record("evolution.event.quarantined", {
            details: { event_id: event.event_id, original_event_name: event.attributes.original_event_name ?? event.event_name },
          });
        },
      },
      { pollIntervalMs: 1000 },
    );
  }

  start(): void {
    if (this.timer) return;
    this.dispatchWorker.start();
    this.timer = setInterval(() => {
      void this.pollOnce().catch(() => undefined);
    }, 1000);
    this.timer.unref?.();
  }

  stop(): void {
    this.dispatchWorker.stop();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollOnce(limit = 50): Promise<{ dispatch: number; work: number }> {
    const dispatch = await this.dispatchWorker.pollOnce(limit);
    const work = await this.processWorkItems(limit);
    return { dispatch, work };
  }

  async processWorkItems(limit = 20): Promise<number> {
    let processed = 0;
    const workerId = `v2_${process.pid}`;
    for (let i = 0; i < limit; i += 1) {
      const item = this.workItems.claimNext({ workerId, kinds: ["investigation"], leaseMs: 60_000 });
      if (!item) break;
      try {
        const result = await this.investigation.processWorkItem(item, workerId);
        if (result.status !== "completed" && result.status !== "inconclusive") {
          this.workItems.retry(item.work_id, workerId, `investigation_${result.status}`, 1000);
        }
      } catch (err) {
        const status = this.workItems.retry(item.work_id, workerId, err instanceof Error ? err.message : String(err), 1000);
        if (status === "dead_letter") {
          this.audit.record("work_item.dead_letter", { success: false, details: { work_id: item.work_id, kind: item.kind, error: err instanceof Error ? err.message : String(err) } });
        }
      }
      processed += 1;
    }
    return processed;
  }

  ingestBatch(rawEvents: unknown[], requestId?: string): IngestResponse {
    const response = this.ingest.ingestBatch(rawEvents, { ...(requestId ? { requestId } : {}), consumers: ["signals"] });
    this.audit.record("events.ingest.v2", {
      details: {
        request_id: response.request_id,
        accepted: response.accepted_event_ids.length,
        duplicates: response.duplicate_event_ids.length,
        rejected: response.rejected.length,
      },
    });
    return response;
  }

  getEvent(eventId: string): unknown {
    return this.ingest.getEnvelope(eventId);
  }

  createManualFinding(body: Record<string, unknown>): { event: unknown; response: IngestResponse } | null {
    const title = typeof body.title === "string" ? body.title : "Manual finding";
    const summary = typeof body.summary === "string" ? body.summary : title;
    const category = typeof body.finding_category === "string"
      ? body.finding_category
      : typeof body.category === "string"
        ? body.category
        : "runtime_reliability";
    const severityRaw = typeof body.severity === "string" ? body.severity.toUpperCase() : "WARNING";
    const severity = severityRaw === "CRITICAL" || severityRaw === "ERROR" || severityRaw === "WARNING" || severityRaw === "INFO" ? severityRaw : "WARNING";
    const event = {
      event_id: typeof body.event_id === "string" && body.event_id ? body.event_id : `evt_manual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      schema_version: "2.0",
      occurred_at: new Date().toISOString(),
      event_name: "runtime.exception",
      severity,
      source: "external_signal",
      service: "evolution",
      environment: typeof body.environment === "string" ? body.environment : "production",
      release: typeof body.commit_sha === "string" ? { commit_sha: body.commit_sha } : null,
      correlation: {
        ...(typeof body.trace_id === "string" ? { trace_id: body.trace_id } : {}),
      },
      attributes: {
        title,
        summary,
        finding_category: category,
        module: typeof body.module === "string" ? body.module : null,
        fingerprint: typeof body.fingerprint === "string" ? body.fingerprint : undefined,
        source_event_ids: Array.isArray(body.source_event_ids) ? body.source_event_ids.map(String) : [],
      },
      body: { safe_summary: summary },
      privacy: { redacted: true, truncated: false, classification: "internal" },
    };
    const response = this.ingestBatch([event], typeof body.request_id === "string" ? body.request_id : undefined);
    return response.accepted_event_ids.length > 0 || response.duplicate_event_ids.length > 0 ? { event, response } : null;
  }

  getFindingDetail(findingId: string): Record<string, unknown> | null {
    const finding = this.findings.findings.get(findingId);
    if (!finding) return null;
    return {
      ...finding,
      evidence: this.findings.findings.evidence(findingId),
      timeline: this.findings.findings.timeline(findingId),
      incidents: this.db.all("SELECT * FROM incidents WHERE finding_id = ? ORDER BY last_seen DESC", [findingId]),
      investigation_runs: this.db.all("SELECT * FROM investigation_runs WHERE finding_id = ? ORDER BY created_at DESC", [findingId]),
      proposals: this.db.all("SELECT * FROM proposals WHERE finding_id = ? ORDER BY created_at DESC", [findingId]),
    };
  }

  transitionFinding(findingId: string, status: FindingStatus, opts: { reason?: string; fixedByCommit?: string } = {}): FindingRecord {
    const updated = this.findings.findings.transition(findingId, status, opts);
    this.audit.record("finding.transitioned", { details: { finding_id: findingId, status, reason: opts.reason ?? null } });
    return updated;
  }

  createProposal(input: CreateProposalInput): Record<string, unknown> | null {
    const finding = this.findings.findings.get(input.finding_id);
    if (!finding) throw new Error("finding_not_found");
    const proposal = this.proposals.create(input);
    this.audit.record("proposal.created", { details: { proposal_id: proposal.proposal_id, finding_id: proposal.finding_id, risk: proposal.risk_level } });
    return proposal;
  }

  planProposal(findingId: string): Record<string, unknown> {
    const proposal = this.planner.planFromFinding({ findingId });
    this.audit.record("proposal.planned", { details: { proposal_id: proposal.proposal_id, finding_id: findingId } });
    return proposal;
  }

  async createPatchAttemptFromDiff(input: { proposalId: string; baseCommit: string; diff: string; agentProfile?: string }): Promise<Record<string, unknown>> {
    assertSafePatchDiff(input.diff);
    const result = await this.patches.createAttempt({
      proposalId: input.proposalId,
      baseCommit: input.baseCommit,
      ...(input.agentProfile ? { agentProfile: input.agentProfile } : {}),
      mutate: (worktreePath) => {
        if (!input.diff.trim()) return;
        execFileSync("git", ["apply", "--whitespace=nowarn", "-"], {
          cwd: worktreePath,
          input: input.diff,
          encoding: "utf8",
          timeout: 30_000,
          env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LANG: process.env.LANG ?? "C.UTF-8" },
        });
      },
    });
    this.audit.record("patch_attempt.created_via_api", {
      success: result.accepted,
      details: { patch_id: result.attempt.patch_id, proposal_id: input.proposalId, accepted: result.accepted, reason: result.reason },
    });
    return { ...result.attempt, policy: result.policy, accepted: result.accepted, reason: result.reason };
  }

  async validatePatch(patchId: string, opts: { goldenEval?: () => Promise<{ ok: boolean; detail?: string }>; migrationRestore?: () => Promise<{ ok: boolean; detail?: string }> } = {}): Promise<Record<string, unknown>> {
    const result = await this.patches.validatePatch(patchId, opts);
    this.audit.record("patch.validated", { details: { patch_id: patchId, verdict: result.verdict } });
    return result;
  }

  async publishPatch(patchId: string, opts: { publisher?: (input: { patchId: string; proposalId: string; branch: string | null; commitSha: string; diff: string }) => Promise<{ status: "published" | "local_only" | "pending_remote" | "failed"; url?: string; error?: string }> } = {}): Promise<Record<string, unknown>> {
    const check = this.patches.canPublishPatch(patchId);
    if (!check.ok || !check.patch) {
      return { ok: false, reason: check.reason ?? "publish_not_allowed" };
    }
    const patch = check.patch;
    const changedPaths = JSON.parse(String(patch.changed_paths_json ?? "[]")) as string[];
    const policy = patch.policy_decision_json ? JSON.parse(String(patch.policy_decision_json)) as PolicyDecision : null;
    const decision = this.policy.decide({
      action: "publish_pr",
      ...(policy ? { risk: policy.risk } : {}),
      paths: changedPaths,
      actor: "controller",
      targetType: "patch_attempt",
      targetId: patch.patch_id,
      validationPassed: true,
    });
    if (!decision.allowed) {
      this.audit.record("patch.publish_denied", { success: false, details: { patch_id: patchId, reason: decision.reason } });
      return { ok: false, decision, reason: decision.reason };
    }
    const report = this.artifacts.put({
      kind: "patch-publication",
      data: {
        patch_id: patch.patch_id,
        proposal_id: patch.proposal_id,
        branch: patch.branch,
        commit_sha: patch.commit_sha,
        changed_paths: changedPaths,
        diff: patch.diff_text,
        policy: decision,
      },
      mime: "application/json",
      retentionClass: "standard",
    });
    const publication: { status: "published" | "local_only" | "pending_remote" | "failed"; url?: string; error?: string } = opts.publisher
      ? await opts.publisher({
          patchId: patch.patch_id,
          proposalId: String(patch.proposal_id),
          branch: patch.branch ?? null,
          commitSha: String(patch.commit_sha ?? ""),
          diff: String(patch.diff_text ?? ""),
        })
      : {
          status: "local_only" as const,
        };
    const finalStatus = publication.status === "published" ? "pr_published" : publication.status;
    this.db.execute("UPDATE patch_attempts SET status = ?, updated_at = ? WHERE patch_id = ?", [finalStatus, nowIso(), patchId]);
    this.audit.record("patch.published", {
      success: publication.status === "published" || publication.status === "local_only" || publication.status === "pending_remote",
      details: { patch_id: patchId, proposal_id: patch.proposal_id, status: publication.status, artifact_id: report.artifact_id },
    });
    return {
      ok: publication.status !== "failed",
      status: publication.status,
      decision,
      artifact_id: report.artifact_id,
      ...(publication.url ? { url: publication.url } : {}),
      ...(publication.error ? { error: publication.error } : {}),
    };
  }

  async runInspection(input: { scopeId: string; baseCommit: string; changedPaths?: string[]; scanner?: InspectionScanner }): Promise<InspectionRunResult> {
    return this.inspection.runInspection({
      scopeId: input.scopeId,
      baseCommit: input.baseCommit,
      ...(input.changedPaths ? { changedPaths: input.changedPaths } : {}),
      scanner: input.scanner ?? defaultStaticScanner(this.codeTools),
      pipeline: this.findings,
    });
  }

  registerScope(input: { scopeId?: string; pathGlob: string; purpose?: string; criticality?: "critical" | "high" | "medium" | "low" }) {
    return this.inspection.registerScope(input);
  }

  health(): Record<string, unknown> {
    const counts = this.workItems.counts();
    const events = this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM events")?.c ?? 0;
    return {
      ok: true,
      storage_full: this.opts.storageManager ? !this.opts.storageManager.canAccept() : false,
      events_total: events,
      event_dispatch: this.dispatchRepo.stats(),
      work_items: { by_status: counts, expired_lease: this.workItems.metrics().expired_lease },
      findings: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM findings")?.c ?? 0,
      investigation_runs: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM investigation_runs")?.c ?? 0,
      artifacts: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM artifacts")?.c ?? 0,
      policy_version: this.policy.policyVersion,
      autonomy_level: this.policy.maxAutonomyLevel,
    };
  }

  metrics(): Record<string, unknown> {
    return {
      events_received_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM events")?.c ?? 0,
      events_dead_letter_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM event_dispatch WHERE status = 'dead_letter'")?.c ?? 0,
      event_dispatch_lag_ms: this.lag("event_dispatch", "created_at"),
      work_items_queued: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM work_items WHERE status IN ('queued','retry_wait')")?.c ?? 0,
      work_items_running: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM work_items WHERE status IN ('claimed','running')")?.c ?? 0,
      work_items_dead_letter: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM work_items WHERE status = 'dead_letter'")?.c ?? 0,
      findings_created_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM findings")?.c ?? 0,
      findings_confirmed_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM findings WHERE status = 'confirmed'")?.c ?? 0,
      findings_false_positive_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM findings WHERE status = 'false_positive'")?.c ?? 0,
      findings_reopened_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM findings WHERE status = 'reopened'")?.c ?? 0,
      investigation_runs_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM investigation_runs")?.c ?? 0,
      patch_attempts_total: this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM patch_attempts")?.c ?? 0,
      db_bytes: this.db.sizeBytes(),
      policy_version: this.policy.policyVersion,
    };
  }

  private lag(table: string, column: string): number | null {
    const row = this.db.get<{ ts: string | null }>(`SELECT MIN(${column}) AS ts FROM ${table} WHERE status IN ('pending','queued','retry_wait')`);
    if (!row?.ts) return null;
    const parsed = Date.parse(row.ts);
    return Number.isFinite(parsed) ? Math.max(0, Date.now() - parsed) : null;
  }
}

function assertSafePatchDiff(diff: string): void {
  if (diff.length > 2 * 1024 * 1024) throw new Error("unsafe_diff:too_large");
  if (/^(?:new|old) (?:file )?mode 120000|^new symlink/m.test(diff)) {
    throw new Error("unsafe_diff:symlink_forbidden");
  }
  for (const line of diff.split(/\r?\n/)) {
    if (!line.startsWith("+++ ") && !line.startsWith("--- ")) continue;
    const rawPath = line.slice(4).trim().split("\t")[0] ?? "";
    const path = rawPath.replace(/^[ab]\//, "");
    if (!path || path === "/dev/null") continue;
    if (path.startsWith("/") || path.includes("..") || path.includes("\\") || path === ".git" || path.startsWith(".git/")) {
      throw new Error(`unsafe_diff:path:${path}`);
    }
  }
}

export { IngestStorageFullError };
export type { PolicyDecision };
