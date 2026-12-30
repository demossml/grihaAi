/** @deprecated W0-4: legacy-адаптер для v2/service.ts. Новый код использует ../codegen/{worktreeSandbox,agentCodegen}. */
import { createHash } from "node:crypto";
import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import type { AuditLog } from "../security/audit.js";
import type { ArtifactStore } from "../artifacts/artifact-store.js";
import type { PolicyDecision, PolicyEngine, RiskClass } from "../policy/policy-engine.js";
import type { GitWorktreeManager, WorktreeInfo } from "./worktree.js";
import type { ValidationRunner, PatchVerdict } from "../validation/validation.js";
import type { ProposalRecord } from "./proposals.js";

export interface PatchAttemptRecord extends Record<string, unknown> {
  patch_id: string;
  proposal_id: string;
  base_commit: string | null;
  branch: string | null;
  worktree_path: string | null;
  diff_hash: string | null;
  diff_text: string | null;
  changed_paths_json: string;
  status: string;
  agent_profile: string | null;
  policy_decision_json: string | null;
  commit_sha: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreatePatchAttemptInput {
  proposalId: string;
  baseCommit: string;
  mutate: (worktreePath: string) => void | Promise<void>;
  agentProfile?: string;
  maxChangedFiles?: number;
  maxDiffBytes?: number;
}

export interface PatchAttemptResult {
  attempt: PatchAttemptRecord;
  policy: PolicyDecision;
  worktree?: WorktreeInfo;
  accepted: boolean;
  reason: string;
}

export class PatchController {
  constructor(
    private readonly opts: {
      db: Database;
      policy: PolicyEngine;
      worktrees: GitWorktreeManager;
      validation: ValidationRunner;
      audit: AuditLog;
      artifacts?: ArtifactStore;
      maxChangedFiles?: number;
      maxDiffBytes?: number;
    },
  ) {}

  get(patchId: string): PatchAttemptRecord | null {
    return this.opts.db.get<PatchAttemptRecord>("SELECT * FROM patch_attempts WHERE patch_id = ?", [patchId]) ?? null;
  }

  getProposal(proposalId: string): ProposalRecord | null {
    return this.opts.db.get<ProposalRecord>("SELECT * FROM proposals WHERE proposal_id = ?", [proposalId]) ?? null;
  }

  async createAttempt(input: CreatePatchAttemptInput): Promise<PatchAttemptResult> {
    const proposal = this.getProposal(input.proposalId);
    if (!proposal) throw new Error("proposal_not_found");
    const affectedPaths = (() => {
      try {
        const parsed = JSON.parse(proposal.affected_paths_json) as unknown;
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    })();
    const policy = this.opts.policy.decide({
      action: "patch",
      paths: affectedPaths,
      actor: input.agentProfile ?? "controller",
      targetType: "proposal",
      targetId: proposal.proposal_id,
    });
    const patchId = newId("pat");
    if (!policy.allowed) {
      const attempt = this.insertAttempt({ patchId, proposal, baseCommit: input.baseCommit, diff: "", changedPaths: [], policy, status: policy.outcome === "deny" ? "rejected_by_policy" : "waiting_human", agentProfile: input.agentProfile, worktree: null });
      this.opts.audit.record("patch.rejected_by_policy", { success: false, details: { patch_id: patchId, proposal_id: proposal.proposal_id, reason: policy.reason, risk: policy.risk } });
      return { attempt, policy, accepted: false, reason: policy.reason };
    }
    const branch = `evolution/fnd-${proposal.finding_id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 24)}-${patchId.slice(-6)}`;
    let worktree: WorktreeInfo | null = null;
    try {
      worktree = this.opts.worktrees.create({ baseCommit: input.baseCommit, branch });
      await input.mutate(worktree.path);
      const changedPaths = this.opts.worktrees.changedPaths(worktree.path);
      const diff = this.opts.worktrees.diff(worktree.path);
      const actualRisk = policy.risk === "R5" || policy.risk === "R4" ? policy.risk : this.opts.policy.classifyPaths(changedPaths);
      const actualPolicy = actualRisk !== policy.risk
        ? this.opts.policy.decide({ action: "patch", risk: actualRisk, paths: changedPaths, actor: input.agentProfile ?? "controller", targetType: "proposal", targetId: proposal.proposal_id })
        : policy;
      const maxFiles = input.maxChangedFiles ?? this.opts.maxChangedFiles ?? 30;
      const maxBytes = input.maxDiffBytes ?? this.opts.maxDiffBytes ?? 512 * 1024;
      const reasons: string[] = [];
      if (!actualPolicy.allowed) reasons.push(actualPolicy.reason);
      if (changedPaths.length === 0) reasons.push("empty_patch");
      if (changedPaths.length > maxFiles) reasons.push("too_many_changed_files");
      if (Buffer.byteLength(diff, "utf8") > maxBytes) reasons.push("diff_too_large");
      if (changedPaths.some((path) => path.startsWith("/") || path.includes(".."))) reasons.push("unsafe_path");
      if (reasons.length > 0) {
        const attempt = this.insertAttempt({ patchId, proposal, baseCommit: input.baseCommit, diff, changedPaths, policy: actualPolicy, status: "rejected_by_policy", agentProfile: input.agentProfile, worktree });
        this.opts.audit.record("patch.rejected", { success: false, details: { patch_id: patchId, proposal_id: proposal.proposal_id, reasons } });
        return { attempt, policy: actualPolicy, worktree, accepted: false, reason: reasons.join(",") };
      }
      const attempt = this.insertAttempt({ patchId, proposal, baseCommit: input.baseCommit, diff, changedPaths, policy: actualPolicy, status: "created", agentProfile: input.agentProfile, worktree });
      this.opts.audit.record("patch.created", { details: { patch_id: patchId, proposal_id: proposal.proposal_id, changed_paths: changedPaths, diff_hash: attempt.diff_hash, risk: actualPolicy.risk } });
      return { attempt, policy: actualPolicy, worktree, accepted: true, reason: "created" };
    } catch (err) {
      if (worktree) {
        try { this.opts.worktrees.remove(worktree, { deleteBranch: true }); } catch { /* best effort */ }
      }
      const attempt = this.insertAttempt({ patchId, proposal, baseCommit: input.baseCommit, diff: "", changedPaths: [], policy, status: "failed", agentProfile: input.agentProfile, worktree: null });
      this.opts.audit.record("patch.failed", { success: false, details: { patch_id: patchId, error: err instanceof Error ? err.message : String(err) } });
      return { attempt, policy, accepted: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  private insertAttempt(input: {
    patchId: string;
    proposal: ProposalRecord;
    baseCommit: string;
    diff: string;
    changedPaths: string[];
    policy: PolicyDecision;
    status: string;
    agentProfile?: string;
    worktree: WorktreeInfo | null;
  }): PatchAttemptRecord {
    const now = nowIso();
    const diffHash = createHash("sha256").update(input.diff).digest("hex");
    this.opts.db.execute(
      `INSERT INTO patch_attempts
       (patch_id, proposal_id, base_commit, branch, worktree_path, diff_hash, diff_text, changed_paths_json, status, agent_profile, policy_decision_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.patchId, input.proposal.proposal_id, input.baseCommit, input.worktree?.branch ?? null, input.worktree?.path ?? null,
        diffHash, input.diff, JSON.stringify(input.changedPaths), input.status, input.agentProfile ?? null,
        JSON.stringify(input.policy), now, now,
      ],
    );
    return this.get(input.patchId)!;
  }

  async validatePatch(patchId: string, opts: { goldenEval?: () => Promise<{ ok: boolean; detail?: string }>; migrationRestore?: () => Promise<{ ok: boolean; detail?: string }> } = {}): Promise<{
    attempt: PatchAttemptRecord;
    verdict: PatchVerdict;
    gates: Array<{ gate: string; status: string }>;
    validation_id: string;
  }> {
    const attempt = this.get(patchId);
    if (!attempt) throw new Error("patch_not_found");
    const proposal = this.getProposal(String(attempt.proposal_id));
    if (!proposal) throw new Error("proposal_not_found");
    if (!attempt.worktree_path) throw new Error("patch_worktree_missing");
    const policy = attempt.policy_decision_json ? JSON.parse(String(attempt.policy_decision_json)) as PolicyDecision : null;
    const risk = (policy?.risk ?? this.opts.policy.classifyPaths(JSON.parse(String(attempt.changed_paths_json ?? "[]")) as string[])) as RiskClass;
    const changedPaths = JSON.parse(String(attempt.changed_paths_json ?? "[]")) as string[];
    const result = await this.opts.validation.run({
      patchId,
      cwd: String(attempt.worktree_path),
      risk,
      changedPaths,
      proposal: {
        proposal_id: proposal.proposal_id,
        finding_id: proposal.finding_id,
        title: proposal.title,
        acceptance_json: proposal.acceptance_json,
        design_json: proposal.design_json,
        risk_level: proposal.risk_level,
      },
      diff: String(attempt.diff_text ?? ""),
      ...(opts.goldenEval ? { goldenEval: opts.goldenEval } : {}),
      ...(opts.migrationRestore ? { migrationRestore: opts.migrationRestore } : {}),
    });
    const status = result.verdict === "passed" || result.verdict === "passed_with_warnings" ? "validated" : result.verdict === "inconclusive" ? "inconclusive" : "validation_failed";
    this.opts.db.execute("UPDATE patch_attempts SET status = ?, updated_at = ?, policy_decision_json = ? WHERE patch_id = ?", [
      status,
      nowIso(),
      JSON.stringify({ ...(policy ?? {}), validation: { verdict: result.verdict, gates: result.gates.map((g) => ({ gate: g.gate, status: g.status })) } }),
      patchId,
    ]);
    if (result.verdict === "passed" || result.verdict === "passed_with_warnings") {
      try {
        const sha = this.opts.worktrees.commitAll(String(attempt.worktree_path), `fix(evolution): ${proposal.title.slice(0, 72)}`);
        this.opts.db.execute("UPDATE patch_attempts SET commit_sha = ?, updated_at = ? WHERE patch_id = ?", [sha, nowIso(), patchId]);
      } catch (err) {
        this.opts.db.execute("UPDATE patch_attempts SET status = 'commit_failed', updated_at = ? WHERE patch_id = ?", [nowIso(), patchId]);
        throw err;
      }
    }
    return { attempt: this.get(patchId)!, verdict: result.verdict, gates: result.gates.map((g) => ({ gate: g.gate, status: g.status })), validation_id: result.validation_id };
  }

  canPublishPatch(patchId: string): { ok: boolean; reason?: string; patch?: PatchAttemptRecord } {
    const attempt = this.get(patchId);
    if (!attempt) return { ok: false, reason: "patch_not_found" };
    if (!attempt.commit_sha) return { ok: false, reason: "patch_not_committed" };
    const policy = attempt.policy_decision_json ? JSON.parse(String(attempt.policy_decision_json)) as PolicyDecision : null;
    if (!policy || (policy.risk !== "R0" && policy.risk !== "R1" && policy.risk !== "R2")) return { ok: false, reason: "risk_not_allowed_for_pr" };
    const decision = this.opts.policy.decide({ action: "publish_pr", risk: policy.risk, paths: JSON.parse(String(attempt.changed_paths_json ?? "[]")) as string[], validationPassed: true });
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    return { ok: true, patch: attempt };
  }
}
