import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import type { FindingRepository } from "../findings/pipeline.js";

export interface ProposalDesign {
  current_behavior: string;
  target_behavior: string;
  minimal_fix: string;
  alternatives: string[];
  backward_compatibility: string;
  migrations: string;
  security_privacy_impact: string;
  operational_impact: string;
  new_tests: string[];
  rollback_strategy: string;
  estimate: string;
  confidence: number;
}

export interface CreateProposalInput {
  finding_id: string;
  title: string;
  design: ProposalDesign;
  risk_level: "R0" | "R1" | "R2" | "R3" | "R4" | "R5";
  affected_paths: string[];
  acceptance_criteria: string[];
}

export interface ProposalRecord extends Record<string, unknown> {
  proposal_id: string;
  finding_id: string;
  title: string;
  design_json: string;
  risk_level: string;
  affected_paths_json: string;
  acceptance_json: string;
  status: string;
  created_at: string;
  updated_at: string;
}

const REQUIRED_DESIGN_FIELDS: Array<keyof ProposalDesign> = [
  "current_behavior",
  "target_behavior",
  "minimal_fix",
  "alternatives",
  "backward_compatibility",
  "migrations",
  "security_privacy_impact",
  "operational_impact",
  "new_tests",
  "rollback_strategy",
  "estimate",
  "confidence",
];

export function validateProposalInput(input: CreateProposalInput): string[] {
  const errors: string[] = [];
  if (!input.finding_id) errors.push("finding_id_required");
  if (!input.title?.trim()) errors.push("title_required");
  if (!Array.isArray(input.affected_paths) || input.affected_paths.length === 0) errors.push("affected_paths_required");
  if (!Array.isArray(input.acceptance_criteria) || input.acceptance_criteria.length === 0) errors.push("acceptance_criteria_required");
  if (!input.design || typeof input.design !== "object") errors.push("design_required");
  else {
    for (const field of REQUIRED_DESIGN_FIELDS) {
      const value = input.design[field];
      if (value === undefined || value === null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && value.length === 0)) {
        errors.push(`design_${field}_required`);
      }
    }
    if (typeof input.design.confidence !== "number" || input.design.confidence < 0 || input.design.confidence > 1) {
      errors.push("design_confidence_invalid");
    }
  }
  return errors;
}

export class ProposalRepository {
  constructor(private readonly db: Database) {}

  create(input: CreateProposalInput): ProposalRecord {
    const errors = validateProposalInput(input);
    if (errors.length > 0) throw new Error(`invalid_proposal:${errors.join(",")}`);
    const id = newId("prop");
    const now = nowIso();
    this.db.execute(
      `INSERT INTO proposals (proposal_id, finding_id, title, design_json, risk_level, affected_paths_json, acceptance_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
      [id, input.finding_id, input.title, JSON.stringify(input.design), input.risk_level, JSON.stringify(input.affected_paths), JSON.stringify(input.acceptance_criteria), now, now],
    );
    return this.get(id)!;
  }

  get(id: string): ProposalRecord | null {
    return this.db.get<ProposalRecord>("SELECT * FROM proposals WHERE proposal_id = ?", [id]) ?? null;
  }

  list(filters: { findingId?: string; status?: string; limit?: number } = {}): ProposalRecord[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.findingId) {
      where.push("finding_id = ?");
      params.push(filters.findingId);
    }
    if (filters.status) {
      where.push("status = ?");
      params.push(filters.status);
    }
    params.push(Math.min(Math.max(filters.limit ?? 100, 1), 500));
    return this.db.all<ProposalRecord>(`SELECT * FROM proposals ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`, params);
  }

  updateStatus(id: string, status: string): ProposalRecord | null {
    this.db.execute("UPDATE proposals SET status = ?, updated_at = ? WHERE proposal_id = ?", [status, nowIso(), id]);
    return this.get(id);
  }
}

export class SolutionPlanner {
  constructor(
    private readonly findings: FindingRepository,
    private readonly proposals: ProposalRepository,
  ) {}

  planFromFinding(input: { findingId: string; baseCommit?: string | null }): ProposalRecord {
    const finding = this.findings.get(input.findingId);
    if (!finding) throw new Error("finding_not_found");
    const evidence = this.findings.evidence(finding.finding_id);
    if (evidence.length === 0) throw new Error("proposal_requires_evidence");
    const category = finding.category;
    const paths = category === "quality_defect" || category === "business_rule_violation"
      ? ["apps/api/src"]
      : category === "evolution_self_defect"
        ? ["apps/evolution/src"]
        : ["apps/api/src", "packages"];
    return this.proposals.create({
      finding_id: finding.finding_id,
      title: `Fix ${finding.finding_id}: ${finding.title}`.slice(0, 180),
      design: {
        current_behavior: finding.summary ?? finding.title,
        target_behavior: `Detected ${finding.category} is verified, covered by regression tests and no longer reproducible`,
        minimal_fix: `Locate the responsible path for ${finding.owner_module ?? "affected module"} using the linked evidence and add the smallest behavior fix with a regression test`,
        alternatives: ["Add a guard in the caller instead of the owning module", "Document as known limitation without code change"],
        backward_compatibility: "Preserve existing API contracts and event schemas; add fields additively",
        migrations: "No destructive migration; schema changes are additive and versioned",
        security_privacy_impact: "None expected beyond existing boundaries; redact secrets in logs/evidence",
        operational_impact: "No deployment changes; rollback by reverting the patch commit",
        new_tests: [`regression:${finding.category}:${finding.dedupe_key}`, "unit/integration coverage for the failing path"],
        rollback_strategy: "Revert patch commit on the evolution branch; no data migration rollback required",
        estimate: "small-to-medium",
        confidence: Math.min(0.9, Math.max(0.3, Number(finding.confidence ?? 0.5))),
      },
      risk_level: category === "evolution_self_defect" ? "R3" : "R2",
      affected_paths: paths,
      acceptance_criteria: [
        `Finding ${finding.finding_id} evidence reproduces the issue`,
        "Affected workspace typecheck/lint/unit gates pass",
        "Independent review confirms no regression in related contracts",
      ],
    });
  }
}
