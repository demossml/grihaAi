import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import type { AuditLog } from "../security/audit.js";
import type { ArtifactStore } from "../artifacts/artifact-store.js";
import type { RiskClass } from "../policy/policy-engine.js";
import type { SandboxResult } from "../engineering/sandbox.js";

export type PatchVerdict = "passed" | "passed_with_warnings" | "failed" | "inconclusive" | "rejected_by_policy";

export interface GateExecutionResult {
  gate: string;
  status: "passed" | "failed" | "skipped" | "inconclusive";
  exit_code: number | null;
  output: string;
  duration_ms: number;
  timed_out?: boolean;
}

export type GateRunner = (gate: string, cwd: string) => Promise<GateExecutionResult> | GateExecutionResult;

export interface IndependentReviewInput {
  proposal: {
    proposal_id: string;
    finding_id: string;
    title: string;
    acceptance_json: string;
    design_json: string;
    risk_level: string;
  };
  changedPaths: string[];
  diff: string;
  gates: GateExecutionResult[];
}

export interface IndependentReviewResult {
  verdict: "approved" | "rejected" | "inconclusive";
  findings: string[];
  missing_acceptance: string[];
  reviewer: "controller" | "independent_agent";
}

const GATE_COMMANDS: Record<string, string> = {
  typecheck: "typecheck",
  lint: "lint",
  unit: "evolution-test",
  integration: "test",
  security: "lint",
};

export class ValidationPlanner {
  plan(input: { risk: RiskClass; changedPaths: string[]; migration?: boolean; golden?: boolean }): string[] {
    const gates = ["typecheck", "lint", "unit"];
    if (input.risk === "R2" || input.risk === "R3" || input.risk === "R4") gates.push("integration", "independent_review");
    if (input.risk === "R3" || input.risk === "R4" || input.changedPaths.some((p) => /auth|security|provider|permission/i.test(p))) gates.push("security");
    if (input.golden || input.changedPaths.some((p) => /apps\/api|packages\/(core|agent-kernel|providers)/.test(p))) gates.push("golden_eval");
    if (input.migration || input.changedPaths.some((p) => /storage|migrations|\.sql$/.test(p))) gates.push("migration_restore");
    gates.push("independent_review");
    return [...new Set(gates)];
  }
}

/** The controller owns test execution; agent summaries are never trusted as gate results. */
export class ValidationRunner {
  constructor(
    private readonly db: Database,
    private readonly opts: {
      gateRunner: GateRunner;
      audit?: AuditLog;
      artifacts?: ArtifactStore;
      reviewer?: (input: IndependentReviewInput) => IndependentReviewResult | Promise<IndependentReviewResult>;
      planner?: ValidationPlanner;
    },
  ) {}

  async run(input: {
    patchId: string;
    cwd: string;
    risk: RiskClass;
    changedPaths: string[];
    proposal: IndependentReviewInput["proposal"];
    diff: string;
    gates?: string[];
    goldenEval?: () => Promise<{ ok: boolean; detail?: string }> | { ok: boolean; detail?: string };
    migrationRestore?: () => Promise<{ ok: boolean; detail?: string }> | { ok: boolean; detail?: string };
  }): Promise<{ validation_id: string; verdict: PatchVerdict; gates: GateExecutionResult[]; report_artifact_id: string | null }> {
    const planner = this.opts.planner ?? new ValidationPlanner();
    const gates = input.gates ?? planner.plan({ risk: input.risk, changedPaths: input.changedPaths });
    const results: GateExecutionResult[] = [];
    for (const gate of gates) {
      if (gate === "golden_eval") {
        const started = Date.now();
        if (!input.goldenEval) {
          results.push({ gate, status: "inconclusive", exit_code: null, output: "golden_eval_runner_unavailable", duration_ms: Date.now() - started });
        } else {
          try {
            const golden = await input.goldenEval();
            results.push({ gate, status: golden.ok ? "passed" : "failed", exit_code: golden.ok ? 0 : 1, output: golden.detail ?? (golden.ok ? "golden eval passed" : "golden eval failed"), duration_ms: Date.now() - started });
          } catch (err) {
            results.push({ gate, status: "failed", exit_code: 1, output: err instanceof Error ? err.message : String(err), duration_ms: Date.now() - started });
          }
        }
        continue;
      }
      if (gate === "migration_restore") {
        const started = Date.now();
        if (!input.migrationRestore) {
          results.push({ gate, status: "inconclusive", exit_code: null, output: "migration_restore_runner_unavailable", duration_ms: Date.now() - started });
        } else {
          try {
            const restore = await input.migrationRestore();
            results.push({ gate, status: restore.ok ? "passed" : "failed", exit_code: restore.ok ? 0 : 1, output: restore.detail ?? (restore.ok ? "migration restore passed" : "migration restore failed"), duration_ms: Date.now() - started });
          } catch (err) {
            results.push({ gate, status: "failed", exit_code: 1, output: err instanceof Error ? err.message : String(err), duration_ms: Date.now() - started });
          }
        }
        continue;
      }
      if (gate === "independent_review") {
        const started = Date.now();
        const review = await this.review({
          proposal: input.proposal,
          changedPaths: input.changedPaths,
          diff: input.diff,
          gates: results,
        });
        results.push({
          gate,
          status: review.verdict === "approved" ? "passed" : review.verdict === "rejected" ? "failed" : "inconclusive",
          exit_code: review.verdict === "approved" ? 0 : 1,
          output: JSON.stringify(review),
          duration_ms: Date.now() - started,
        });
        continue;
      }
      const commandId = GATE_COMMANDS[gate];
      if (!commandId) {
        results.push({ gate, status: "inconclusive", exit_code: null, output: `gate_not_implemented:${gate}`, duration_ms: 0 });
        continue;
      }
      try {
        const raw = await this.opts.gateRunner(commandId, input.cwd);
        results.push({ gate, status: raw.status, exit_code: raw.exit_code, output: raw.output.slice(0, 8000), duration_ms: raw.duration_ms, ...(raw.timed_out ? { timed_out: true } : {}) });
      } catch (err) {
        results.push({ gate, status: "failed", exit_code: 1, output: err instanceof Error ? err.message : String(err), duration_ms: 0 });
      }
    }
    const verdict = this.verdictFromGates(results);
    let reportArtifactId: string | null = null;
    let primaryValidationId: string | null = null;
    for (const result of results) {
      const report = this.opts.artifacts?.put({
        kind: "validation-report",
        data: { gate: result.gate, status: result.status, exit_code: result.exit_code, output: result.output, patch_id: input.patchId, verdict },
        retentionClass: "standard",
      });
      const validationId = newId("val");
      if (!primaryValidationId) primaryValidationId = validationId;
      this.db.execute(
        `INSERT INTO validation_runs (validation_id, patch_id, suite, status, exit_code, report_artifact_id, details_json, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          validationId, input.patchId, result.gate, result.status, result.exit_code, report?.artifact_id ?? null,
          JSON.stringify({ duration_ms: result.duration_ms, timed_out: result.timed_out === true, verdict, output_excerpt: result.output.slice(0, 1000) }),
          new Date(Date.now() - result.duration_ms).toISOString(), nowIso(),
        ],
      );
      if (report) reportArtifactId = report.artifact_id;
    }
    this.opts.audit?.record("validation.completed", {
      details: { patch_id: input.patchId, verdict, gates: results.map((r) => ({ gate: r.gate, status: r.status })) },
      success: verdict === "passed" || verdict === "passed_with_warnings",
    });
    return { validation_id: primaryValidationId ?? newId("valrun"), verdict, gates: results, report_artifact_id: reportArtifactId };
  }

  verdictFromGates(gates: GateExecutionResult[]): PatchVerdict {
    if (gates.some((gate) => gate.status === "failed")) return "failed";
    if (gates.some((gate) => gate.status === "inconclusive" || gate.status === "skipped")) return "inconclusive";
    if (gates.length === 0) return "inconclusive";
    return "passed";
  }

  async review(input: IndependentReviewInput): Promise<IndependentReviewResult> {
    if (this.opts.reviewer) return this.opts.reviewer(input);
    const findings: string[] = [];
    const acceptance = (() => {
      try {
        const parsed = JSON.parse(input.proposal.acceptance_json) as unknown;
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    })();
    if (acceptance.length === 0) findings.push("proposal_acceptance_missing");
    if (!input.diff.trim()) findings.push("empty_diff");
    if (input.changedPaths.length === 0) findings.push("no_changed_paths");
    const failed = input.gates.filter((gate) => gate.status !== "passed");
    if (failed.length > 0) findings.push(`non_passing_gates:${failed.map((g) => g.gate).join(",")}`);
    if (findings.length > 0) return { verdict: "rejected", findings, missing_acceptance: acceptance, reviewer: "controller" };
    return { verdict: "approved", findings: [], missing_acceptance: [], reviewer: "controller" };
  }
}

export function sandboxResultToGate(gate: string, result: SandboxResult): GateExecutionResult {
  return {
    gate,
    status: result.ok ? "passed" : "failed",
    exit_code: result.exit_code,
    output: result.output,
    duration_ms: result.duration_ms,
    timed_out: result.timed_out,
  };
}
