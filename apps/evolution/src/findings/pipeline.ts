import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import type { WorkItemRepository, WorkPriority } from "../queue/work-item-repository.js";
import { evaluateTaskEvent, TaskContractRegistry } from "../evaluation/task-contracts.js";
import { isExpectedNonFinding, type EvolutionEnvelopeV2 } from "../telemetry/schema.js";
import { SecretFilter } from "../security/secretFilter.js";

export const FINDING_CATEGORIES = [
  "runtime_reliability",
  "code_defect",
  "logic_defect",
  "business_rule_violation",
  "quality_defect",
  "capability_gap",
  "performance_regression",
  "security_defect",
  "architecture_debt",
  "evolution_self_defect",
] as const;
export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

export type FindingStatus =
  | "candidate"
  | "needs_evidence"
  | "investigating"
  | "confirmed"
  | "inconclusive"
  | "false_positive"
  | "duplicate"
  | "resolved"
  | "reopened";

export interface FindingSignal {
  fingerprint: string;
  dedupe_key: string;
  title: string;
  summary: string;
  category: FindingCategory;
  severity: "critical" | "high" | "medium" | "low" | "info";
  confidence: number;
  module: string | null;
  environment: string | null;
  commit_sha: string | null;
  event_id: string;
  event_name: string;
  priority_score: number;
  priority: "P0" | "P1" | "P2" | "P3" | "P4";
  contract_id?: string | null;
  reason_category?: string | null;
}

export interface FindingRecord extends Record<string, unknown> {
  finding_id: string;
  title: string;
  summary: string | null;
  category: FindingCategory;
  severity: string;
  status: FindingStatus;
  confidence: number;
  dedupe_key: string;
  root_cause_status: string;
  first_detected: string;
  last_seen: string;
  owner_module: string | null;
  fixed_by_commit: string | null;
  priority_score: number;
  priority: string;
  false_positive_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface IncidentRecord extends Record<string, unknown> {
  incident_id: string;
  fingerprint: string;
  status: string;
  first_seen: string;
  last_seen: string;
  occurrences: number;
  severity: string;
  environment: string | null;
  commit_sha: string | null;
  finding_id: string | null;
}

const TRANSITIONS: Record<FindingStatus, FindingStatus[]> = {
  candidate: ["needs_evidence", "investigating", "duplicate", "false_positive", "resolved"],
  needs_evidence: ["investigating", "inconclusive", "false_positive", "duplicate", "resolved"],
  investigating: ["confirmed", "inconclusive", "needs_evidence", "false_positive", "duplicate", "resolved"],
  confirmed: ["resolved", "reopened", "investigating"],
  inconclusive: ["investigating", "needs_evidence", "resolved", "false_positive"],
  false_positive: ["reopened"],
  duplicate: ["reopened"],
  resolved: ["reopened"],
  reopened: ["investigating", "needs_evidence", "confirmed", "false_positive", "duplicate", "resolved"],
};

export function canTransitionFinding(from: FindingStatus, to: FindingStatus): boolean {
  return from === to || (TRANSITIONS[from]?.includes(to) ?? false);
}

function sourceEventIds(event: EvolutionEnvelopeV2): string[] {
  const raw = event.attributes.source_event_ids ?? event.body.source_event_ids;
  if (Array.isArray(raw)) return raw.filter((id): id is string => typeof id === "string" && id.length > 0);
  return [];
}

function computeSignal(event: EvolutionEnvelopeV2, opts: { registry: TaskContractRegistry; db: Database; now: Date }): FindingSignal | null {
  if (isExpectedNonFinding(event)) return null;
  const attrs = event.attributes;
  const body = event.body;
  const taskId = typeof event.correlation.task_id === "string" ? event.correlation.task_id : typeof attrs.task_id === "string" ? attrs.task_id : null;
  const moduleName = typeof attrs.module === "string" ? attrs.module : typeof body.module === "string" ? body.module : null;
  const environment = event.environment ?? "production";
  const commit = event.release?.commit_sha ?? null;
  const safeText = new SecretFilter();
  const titleText = safeText.redactText(
    typeof attrs.title === "string"
      ? attrs.title
      : typeof body.safe_summary === "string"
        ? body.safe_summary
        : typeof attrs.safe_summary === "string"
          ? attrs.safe_summary
          : typeof body.error_message === "string"
            ? body.error_message
            : typeof attrs.error_message === "string"
              ? attrs.error_message
              : `${event.event_name} in ${moduleName ?? "core"}`,
  ).slice(0, 200);
  const summary = safeText.redactText(
    typeof attrs.summary === "string"
      ? attrs.summary
      : typeof body.safe_summary === "string"
        ? body.safe_summary
        : typeof attrs.error_message === "string"
          ? attrs.error_message
          : typeof body.error_message === "string"
            ? body.error_message
            : titleText,
  ).slice(0, 800);

    // Task contract evaluation is the primary source of business-quality findings.
    const terminalTaskEvent =
      event.event_name === "task.completed" ||
      event.event_name === "task.failed" ||
      event.event_name === "task.partial" ||
      event.event_name === "task.blocked" ||
      event.event_name === "task.verified" ||
      event.event_name === "task.unverified";
    if (terminalTaskEvent && taskId) {
      const evaluation = evaluateTaskEvent(event, { registry: opts.registry, db: opts.db });
    if (evaluation.applicable) {
      if (evaluation.outcome === "success" && evaluation.verified) return null;
      const failedChecks = evaluation.checks.filter((check) => check.required && !check.ok).map((check) => check.name);
      const category: FindingCategory =
        evaluation.technical_outcome === "success" || evaluation.technical_outcome === "completed"
          ? "quality_defect"
          : evaluation.reason_category === "missing_capability" || evaluation.reason_category === "missing_tool"
            ? "capability_gap"
            : "business_rule_violation";
      const contractId = evaluation.contract_id ?? "unknown";
      const reason = evaluation.reason_category ?? evaluation.outcome ?? "unverified";
      const impact = evaluation.outcome === "failed" || evaluation.outcome === "blocked" ? 4 : 3;
      const frequency = 2;
      const confidence = evaluation.checks.length > 0 ? 0.85 : 0.55;
      const exposure = environment === "production" ? 1 : 0.6;
      const cost = 1.5;
      const score = Math.round(((impact * frequency * confidence * exposure) / cost) * 100) / 100;
      const priority: FindingSignal["priority"] = score >= 8 ? "P0" : score >= 5 ? "P1" : score >= 3 ? "P2" : score >= 2 ? "P3" : "P4";
      const fingerprint = `task:${contractId}:${reason}:${moduleName ?? "core"}:${commit ?? "unknown"}`;
      return {
        fingerprint,
        dedupe_key: fingerprint,
        title: `Task contract ${contractId}: ${evaluation.outcome}${failedChecks.length ? ` (${failedChecks.join(", ")})` : ""}`,
        summary,
        category,
        severity: evaluation.outcome === "failed" || evaluation.outcome === "blocked" ? "high" : "medium",
        confidence,
        module: moduleName,
        environment,
        commit_sha: commit,
        event_id: event.event_id,
        event_name: event.event_name,
        priority_score: score,
        priority,
        contract_id: contractId,
        reason_category: evaluation.reason_category,
      };
    }
  }

  if (event.event_name === "user.feedback.corrected" || event.event_name === "quality.evaluation.failed") {
    const fingerprint = `quality:${moduleName ?? "core"}:${typeof attrs.rubric_id === "string" ? attrs.rubric_id : "feedback"}`;
    return {
      fingerprint,
      dedupe_key: fingerprint,
      title: event.event_name === "user.feedback.corrected" ? "Пользователь исправил ответ Гриши" : "Quality evaluation failed",
      summary,
      category: "quality_defect",
      severity: "medium",
      confidence: 0.7,
      module: moduleName,
      environment,
      commit_sha: commit,
      event_id: event.event_id,
      event_name: event.event_name,
      priority_score: 3.2,
      priority: "P2",
    };
  }

  if (event.event_name === "performance.metric" || attrs.performance_regression === true) {
    if (attrs.anomaly !== true && attrs.performance_regression !== true) return null;
    const metric = typeof attrs.metric_name === "string" ? attrs.metric_name : typeof attrs.operation === "string" ? attrs.operation : "duration_ms";
    const fingerprint = `perf:${metric}:${moduleName ?? "core"}:${String(attrs.workload ?? "default")}:${commit ?? "unknown"}`;
    return {
      fingerprint,
      dedupe_key: fingerprint,
      title: `Performance regression: ${metric}`,
      summary,
      category: "performance_regression",
      severity: "medium",
      confidence: 0.65,
      module: moduleName,
      environment,
      commit_sha: commit,
      event_id: event.event_id,
      event_name: event.event_name,
      priority_score: 3.5,
      priority: "P2",
    };
  }

  const errorLike =
    event.event_name === "runtime.exception" ||
    event.event_name === "turn.failed" ||
    event.event_name === "turn.empty_response" ||
    event.event_name === "tool.call.failed" ||
    event.event_name === "provider.request.failed" ||
    event.event_name === "message.delivery.failed" ||
    event.severity === "ERROR" ||
    event.severity === "CRITICAL" ||
    event.severity === "FATAL";
  if (!errorLike) return null;
  const errorType = typeof attrs.error_type === "string" ? attrs.error_type : typeof body.error_type === "string" ? body.error_type : "error";
  const fingerprint =
    typeof attrs.fingerprint === "string" && attrs.fingerprint
      ? attrs.fingerprint
      : `runtime:${errorType}:${moduleName ?? "core"}:${commit ?? "unknown"}:${typeof attrs.error_code === "string" ? attrs.error_code : ""}`;
  const severity = event.severity === "CRITICAL" || event.severity === "FATAL" ? "critical" : "high";
  const confidence = 0.75;
  const score = severity === "critical" ? 10 : 5.5;
  return {
    fingerprint,
    dedupe_key: fingerprint,
    title: titleText,
    summary,
    category:
      typeof attrs.finding_category === "string" && (FINDING_CATEGORIES as readonly string[]).includes(attrs.finding_category)
        ? (attrs.finding_category as FindingCategory)
        : "runtime_reliability",
    severity,
    confidence,
    module: moduleName,
    environment,
    commit_sha: commit,
    event_id: event.event_id,
    event_name: event.event_name,
    priority_score: score,
    priority: severity === "critical" ? "P0" : "P1",
  };
}

export class IncidentRepository {
  constructor(private readonly db: Database) {}

  upsert(input: { fingerprint: string; severity: string; environment?: string | null; commit_sha?: string | null }, now = nowIso()): IncidentRecord {
    return this.db.transaction(() => {
      const existing = this.db.get<IncidentRecord>("SELECT * FROM incidents WHERE fingerprint = ? AND status = 'open' ORDER BY last_seen DESC LIMIT 1", [input.fingerprint]);
      if (existing) {
        this.db.execute(
          "UPDATE incidents SET last_seen = ?, occurrences = occurrences + 1, severity = ?, environment = COALESCE(?, environment), commit_sha = COALESCE(?, commit_sha) WHERE incident_id = ?",
          [now, input.severity, input.environment ?? null, input.commit_sha ?? null, existing.incident_id],
        );
        return { ...existing, last_seen: now, occurrences: existing.occurrences + 1, severity: input.severity };
      }
      const id = newId("inc");
      this.db.execute(
        `INSERT INTO incidents (incident_id, fingerprint, status, first_seen, last_seen, occurrences, severity, environment, commit_sha)
         VALUES (?, ?, 'open', ?, ?, 1, ?, ?, ?)`,
        [id, input.fingerprint, now, now, input.severity, input.environment ?? null, input.commit_sha ?? null],
      );
      return { incident_id: id, fingerprint: input.fingerprint, status: "open", first_seen: now, last_seen: now, occurrences: 1, severity: input.severity, environment: input.environment ?? null, commit_sha: input.commit_sha ?? null, finding_id: null };
    });
  }

  list(limit = 100): IncidentRecord[] {
    return this.db.all<IncidentRecord>("SELECT * FROM incidents ORDER BY last_seen DESC LIMIT ?", [Math.min(Math.max(limit, 1), 500)]);
  }
}

export class FindingRepository {
  constructor(private readonly db: Database) {}

  get(findingId: string): FindingRecord | null {
    return this.db.get<FindingRecord>("SELECT * FROM findings WHERE finding_id = ?", [findingId]) ?? null;
  }

  findByDedupe(dedupeKey: string): FindingRecord | null {
    return this.db.get<FindingRecord>(
      "SELECT * FROM findings WHERE dedupe_key = ? AND status NOT IN ('resolved','false_positive','duplicate') ORDER BY created_at DESC LIMIT 1",
      [dedupeKey],
    ) ?? null;
  }

  createFromSignal(signal: FindingSignal, now = nowIso()): FindingRecord {
    return this.db.transaction(() => {
      const existing = this.findByDedupe(signal.dedupe_key);
      if (existing) {
        this.db.execute("UPDATE findings SET last_seen = ?, confidence = MAX(confidence, ?), priority_score = MAX(priority_score, ?) WHERE finding_id = ?", [now, signal.confidence, signal.priority_score, existing.finding_id]);
        return this.get(existing.finding_id)!;
      }
      const id = newId("fnd");
      this.db.execute(
        `INSERT INTO findings
         (finding_id, title, summary, category, severity, status, confidence, dedupe_key, root_cause_status,
          first_detected, last_seen, owner_module, priority_score, priority, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'candidate', ?, ?, 'unknown', ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, signal.title, signal.summary, signal.category, signal.severity, signal.confidence, signal.dedupe_key,
          now, now, signal.module, signal.priority_score, signal.priority, now, now,
        ],
      );
      return this.get(id)!;
    });
  }

  transition(findingId: string, to: FindingStatus, opts: { reason?: string; fixedByCommit?: string; rootCauseStatus?: string } = {}): FindingRecord {
    return this.db.transaction(() => {
      const current = this.get(findingId);
      if (!current) throw new Error("finding_not_found");
      if (!canTransitionFinding(current.status, to)) throw new Error(`invalid_finding_transition:${current.status}->${to}`);
      const now = nowIso();
      this.db.execute(
        `UPDATE findings SET status = ?, updated_at = ?, last_seen = ?,
           false_positive_reason = COALESCE(?, false_positive_reason),
           fixed_by_commit = COALESCE(?, fixed_by_commit),
           root_cause_status = COALESCE(?, root_cause_status)
         WHERE finding_id = ?`,
        [to, now, now, opts.reason ?? null, opts.fixedByCommit ?? null, opts.rootCauseStatus ?? null, findingId],
      );
      return this.get(findingId)!;
    });
  }

  addEvidence(input: {
    findingId: string;
    evidenceType: string;
    eventId?: string | null;
    filePath?: string | null;
    lineStart?: number | null;
    lineEnd?: number | null;
    commitSha?: string | null;
    artifactId?: string | null;
    claim: string;
    verificationStatus?: string;
  }): { evidenceId: string; created: boolean } {
    return this.db.transaction(() => {
      if (input.eventId) {
        const existing = this.db.get<{ evidence_id: string }>(
          "SELECT evidence_id FROM finding_evidence WHERE finding_id = ? AND event_id = ? AND evidence_type = ? LIMIT 1",
          [input.findingId, input.eventId, input.evidenceType],
        );
        if (existing) return { evidenceId: existing.evidence_id, created: false };
      }
      const id = newId("fev");
      this.db.execute(
        `INSERT INTO finding_evidence
         (evidence_id, finding_id, evidence_type, event_id, file_path, line_start, line_end, commit_sha, artifact_id, claim, verification_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, input.findingId, input.evidenceType, input.eventId ?? null, input.filePath ?? null,
          input.lineStart ?? null, input.lineEnd ?? null, input.commitSha ?? null, input.artifactId ?? null,
          input.claim.slice(0, 2000), input.verificationStatus ?? "unverified", nowIso(),
        ],
      );
      return { evidenceId: id, created: true };
    });
  }

  evidence(findingId: string): Record<string, unknown>[] {
    return this.db.all("SELECT * FROM finding_evidence WHERE finding_id = ? ORDER BY created_at ASC", [findingId]);
  }

  timeline(findingId: string): Record<string, unknown>[] {
    return this.db.all("SELECT * FROM finding_evidence WHERE finding_id = ? ORDER BY created_at ASC", [findingId]);
  }

  list(filters: { status?: string; category?: string; severity?: string; limit?: number } = {}): FindingRecord[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.status) {
      where.push("status = ?");
      params.push(filters.status);
    }
    if (filters.category) {
      where.push("category = ?");
      params.push(filters.category);
    }
    if (filters.severity) {
      where.push("severity = ?");
      params.push(filters.severity);
    }
    params.push(Math.min(Math.max(filters.limit ?? 100, 1), 500));
    return this.db.all<FindingRecord>(
      `SELECT * FROM findings ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY priority_score DESC, last_seen DESC LIMIT ?`,
      params,
    );
  }

  updatePriority(findingId: string, score: number, priority: string): void {
    this.db.execute("UPDATE findings SET priority_score = ?, priority = ?, updated_at = ? WHERE finding_id = ?", [score, priority, nowIso(), findingId]);
  }
}

export interface FindingPipelineResult {
  signal: FindingSignal;
  incident: IncidentRecord;
  finding: FindingRecord;
  evidenceCreated: boolean;
  investigationWorkId: string | null;
}

export class FindingPipeline {
  readonly incidents: IncidentRepository;
  readonly findings: FindingRepository;
  private readonly registry: TaskContractRegistry;

  constructor(
    private readonly db: Database,
    private readonly workItems: WorkItemRepository,
    opts: { registry?: TaskContractRegistry } = {},
  ) {
    this.incidents = new IncidentRepository(db);
    this.findings = new FindingRepository(db);
    this.registry = opts.registry ?? new TaskContractRegistry();
  }

  handleEvent(event: EvolutionEnvelopeV2, now = new Date()): FindingPipelineResult | null {
    const nowValue = now.toISOString();
    const signal = computeSignal(event, { registry: this.registry, db: this.db, now });
    if (!signal) return null;
    const incident = this.incidents.upsert(
      { fingerprint: signal.fingerprint, severity: signal.severity, environment: signal.environment, commit_sha: signal.commit_sha },
      nowValue,
    );
    return this.db.transaction(() => {
      const finding = this.findings.createFromSignal(signal, nowValue);
      this.db.execute("UPDATE incidents SET finding_id = ? WHERE incident_id = ?", [finding.finding_id, incident.incident_id]);
      const sourceIds = sourceEventIds(event);
      const allSource = [signal.event_id, ...sourceIds];
      let evidenceCreated = false;
      for (const eventId of allSource) {
        const added = this.findings.addEvidence({
          findingId: finding.finding_id,
          evidenceType: "event",
          eventId,
          commitSha: signal.commit_sha,
          claim: `Signal ${signal.event_name}: ${signal.summary.slice(0, 300)}`,
          verificationStatus: "verified",
        });
        evidenceCreated = evidenceCreated || added.created;
      }
      const evidenceCount = this.findings.evidence(finding.finding_id).length;
      const refreshed = this.findings.get(finding.finding_id)!;
      let current = refreshed;
      let workId: string | null = null;
      if (evidenceCount > 0) {
        if (current.status === "candidate") {
          current = this.findings.transition(current.finding_id, "investigating", { reason: "evidence_sufficient" });
        } else if (current.status === "needs_evidence") {
          current = this.findings.transition(current.finding_id, "investigating", { reason: "evidence_sufficient" });
        }
        if (current.status === "investigating") {
          const work = this.workItems.enqueue({
            kind: "investigation",
            priority: (Number(signal.priority.slice(1)) as WorkPriority),
            dedupeKey: `finding:${current.finding_id}:investigate`,
            payload: { finding_id: current.finding_id, trigger: "signal", event_id: signal.event_id, contract_id: signal.contract_id ?? null },
            maxAttempts: 3,
          });
          workId = work.created ? work.workId : work.workId;
        }
      } else {
        if (current.status === "candidate") {
          current = this.findings.transition(current.finding_id, "needs_evidence", { reason: "evidence_missing" });
        }
      }
      return { signal, incident: { ...incident, finding_id: current.finding_id }, finding: current, evidenceCreated, investigationWorkId: workId };
    });
  }
}
