import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import type { FindingPipeline, FindingSignal } from "../findings/pipeline.js";
import type { RepositoryTools } from "../code/repository-tools.js";

export interface InspectionScope {
  scopeId: string;
  pathGlob: string;
  purpose: string;
  criticality: "critical" | "high" | "medium" | "low";
  lastScannedCommit: string | null;
  lastScannedAt: string | null;
  scannerVersion: string | null;
  rulesetVersion: string | null;
  nextScanReason: string | null;
}

export interface InspectionFindingCandidate {
  title: string;
  summary: string;
  category: FindingSignal["category"];
  severity: FindingSignal["severity"];
  fingerprint: string;
  dedupe_key?: string;
  file_path?: string;
  line_start?: number;
  line_end?: number;
  claim: string;
  module?: string | null;
}

export type InspectionScanner = (input: {
  scope: InspectionScope;
  baseCommit: string;
}) => InspectionFindingCandidate[] | Promise<InspectionFindingCandidate[]>;

export interface InspectionRunResult {
  inspection_id: string;
  scope_id: string;
  base_commit: string | null;
  status: string;
  findings_count: number;
  skipped: boolean;
  reason: string;
  finding_ids: string[];
}

export class InspectionPlanner {
  constructor(
    private readonly db: Database,
    private readonly opts: { scannerVersion?: string; rulesetVersion?: string } = {},
  ) {}

  registerScope(input: { scopeId?: string; pathGlob: string; purpose?: string; criticality?: InspectionScope["criticality"] }): InspectionScope {
    const id = input.scopeId ?? newId("scp");
    const now = nowIso();
    this.db.execute(
      `INSERT INTO inspection_scopes (scope_id, path_glob, purpose, criticality, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(scope_id) DO UPDATE SET path_glob = excluded.path_glob, purpose = excluded.purpose, criticality = excluded.criticality, updated_at = excluded.updated_at`,
      [id, input.pathGlob, input.purpose ?? "", input.criticality ?? "medium", now],
    );
    return this.getScope(id)!;
  }

  getScope(scopeId: string): InspectionScope | null {
    const row = this.db.get<Record<string, unknown>>("SELECT * FROM inspection_scopes WHERE scope_id = ?", [scopeId]);
    if (!row) return null;
    return {
      scopeId: String(row.scope_id),
      pathGlob: String(row.path_glob),
      purpose: String(row.purpose ?? ""),
      criticality: (String(row.criticality) as InspectionScope["criticality"]) ?? "medium",
      lastScannedCommit: row.last_scanned_commit ? String(row.last_scanned_commit) : null,
      lastScannedAt: row.last_scanned_at ? String(row.last_scanned_at) : null,
      scannerVersion: row.scanner_version ? String(row.scanner_version) : null,
      rulesetVersion: row.ruleset_version ? String(row.ruleset_version) : null,
      nextScanReason: row.next_scan_reason ? String(row.next_scan_reason) : null,
    };
  }

  listScopes(): InspectionScope[] {
    return this.db
      .all<Record<string, unknown>>("SELECT * FROM inspection_scopes ORDER BY criticality, scope_id")
      .map((row) => this.getScope(String(row.scope_id))!)
      .filter(Boolean);
  }

  /** Decide whether a scope needs scanning at a commit; prevents unbounded re-scans. */
  shouldScan(scope: InspectionScope, input: { baseCommit: string; changedPaths?: string[]; openFindings?: number; now?: Date }): { should: boolean; reason: string } {
    const scannerVersion = this.opts.scannerVersion ?? "1";
    const rulesetVersion = this.opts.rulesetVersion ?? "1";
    const changed = input.changedPaths?.some((pathValue) => {
      const prefix = scope.pathGlob.includes("*") ? scope.pathGlob.slice(0, scope.pathGlob.indexOf("*")) : scope.pathGlob;
      return pathValue.startsWith(prefix);
    }) ?? false;
    if (changed) return { should: true, reason: "scope_changed" };
    if (scope.lastScannedCommit !== input.baseCommit) return { should: true, reason: "commit_changed" };
    if (scope.scannerVersion !== scannerVersion) return { should: true, reason: "scanner_version_changed" };
    if (scope.rulesetVersion !== rulesetVersion) return { should: true, reason: "ruleset_version_changed" };
    if ((input.openFindings ?? 0) > 0 && scope.nextScanReason) return { should: true, reason: scope.nextScanReason };
    return { should: false, reason: "unchanged" };
  }

  async runInspection(input: {
    scopeId: string;
    baseCommit: string;
    changedPaths?: string[];
    scanner: InspectionScanner;
    pipeline: FindingPipeline;
    strategy?: string;
    now?: Date;
  }): Promise<InspectionRunResult> {
    const scope = this.getScope(input.scopeId);
    if (!scope) throw new Error("inspection_scope_not_found");
    const now = input.now ?? new Date();
    const nowValue = now.toISOString();
    const decision = this.shouldScan(scope, { baseCommit: input.baseCommit, changedPaths: input.changedPaths ?? [], now });
    if (!decision.should) {
      return { inspection_id: newId("ins"), scope_id: scope.scopeId, base_commit: input.baseCommit, status: "skipped", findings_count: 0, skipped: true, reason: decision.reason, finding_ids: [] };
    }
    const inspectionId = newId("ins");
    this.db.execute(
      `INSERT INTO inspection_runs (inspection_id, scope_id, base_commit, scope, strategy, status, started_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?)`,
      [inspectionId, scope.scopeId, input.baseCommit, scope.pathGlob, input.strategy ?? "static", nowValue],
    );
    try {
      const candidates = await input.scanner({ scope, baseCommit: input.baseCommit });
      const findingIds: string[] = [];
      for (const candidate of candidates) {
        const eventId = `inspection:${inspectionId}:${candidate.fingerprint}`;
        const event = {
          event_id: eventId,
          schema_version: "2.0" as const,
          occurred_at: nowValue,
          event_name: "runtime.exception",
          event_type: "runtime.exception",
          severity: candidate.severity === "critical" ? "CRITICAL" : candidate.severity === "high" ? "ERROR" : "WARNING",
          source: "grisha_evolution",
          service: "evolution",
          environment: "production",
          release: { commit_sha: input.baseCommit },
          correlation: { trace_id: `inspection:${scope.scopeId}`, task_id: inspectionId },
          attributes: {
            module: candidate.module ?? scope.scopeId,
            fingerprint: candidate.fingerprint,
            title: candidate.title,
            summary: candidate.summary,
            finding_category: candidate.category,
            source_event_ids: [eventId],
            inspection_file: candidate.file_path ?? null,
            line_start: candidate.line_start ?? null,
            line_end: candidate.line_end ?? null,
            claim: candidate.claim,
          },
          body: { safe_summary: candidate.summary },
          privacy: { redacted: true, truncated: false, classification: "internal" },
        };
        const result = input.pipeline.handleEvent(event, now);
        if (result) {
          findingIds.push(result.finding.finding_id);
          if (candidate.file_path) {
            input.pipeline.findings.addEvidence({
              findingId: result.finding.finding_id,
              evidenceType: "source_location",
              eventId,
              filePath: candidate.file_path,
              lineStart: candidate.line_start ?? null,
              lineEnd: candidate.line_end ?? null,
              commitSha: input.baseCommit,
              claim: candidate.claim,
              verificationStatus: "verified",
            });
          }
        }
      }
      this.db.execute("UPDATE inspection_runs SET status = 'completed', findings_count = ?, details_json = ?, completed_at = ? WHERE inspection_id = ?", [
        findingIds.length,
        JSON.stringify({ finding_ids: findingIds, scope_id: scope.scopeId }),
        nowIso(),
        inspectionId,
      ]);
      this.db.execute(
        `UPDATE inspection_scopes SET last_scanned_commit = ?, last_scanned_at = ?, scanner_version = ?, ruleset_version = ?, next_scan_reason = NULL, updated_at = ? WHERE scope_id = ?`,
        [input.baseCommit, nowValue, this.opts.scannerVersion ?? "1", this.opts.rulesetVersion ?? "1", nowIso(), scope.scopeId],
      );
      return { inspection_id: inspectionId, scope_id: scope.scopeId, base_commit: input.baseCommit, status: "completed", findings_count: findingIds.length, skipped: false, reason: decision.reason, finding_ids: findingIds };
    } catch (err) {
      this.db.execute("UPDATE inspection_runs SET status = 'failed', details_json = ?, completed_at = ? WHERE inspection_id = ?", [
        JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
        nowIso(),
        inspectionId,
      ]);
      throw err;
    }
  }

  listRuns(limit = 100): Record<string, unknown>[] {
    return this.db.all("SELECT * FROM inspection_runs ORDER BY started_at DESC LIMIT ?", [Math.min(Math.max(limit, 1), 500)]);
  }
}

/** Basic deterministic static scanner: only explicit markers; no LLM. */
export function defaultStaticScanner(tools: RepositoryTools): InspectionScanner {
  return ({ scope }) => {
    const prefix = scope.pathGlob.includes("*") ? scope.pathGlob.slice(0, scope.pathGlob.indexOf("*")) : scope.pathGlob;
    const search = tools.searchText("TODO", { pathPrefix: prefix || ".", maxResults: 50 });
    const matches = typeof (search.data as Record<string, unknown> | undefined)?.matches === "string" ? String((search.data as Record<string, unknown>).matches) : "";
    const out: InspectionFindingCandidate[] = [];
    for (const line of matches.split(/\r?\n/).filter(Boolean).slice(0, 10)) {
      const m = /^([^:]+):(\d+):/.exec(line);
      if (!m) continue;
      const path = m[1]!;
      const lineNo = Number(m[2]);
      out.push({
        title: `Unresolved TODO in ${path}:${lineNo}`,
        summary: `Static inspection found unresolved marker at ${path}:${lineNo}`,
        category: "architecture_debt",
        severity: "low",
        fingerprint: `static:todo:${path}:${lineNo}`,
        file_path: path,
        line_start: lineNo,
        line_end: lineNo,
        claim: `TODO marker found at ${path}:${lineNo}`,
        module: scope.scopeId,
      });
    }
    return out;
  };
}
