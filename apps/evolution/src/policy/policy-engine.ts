import { randomUUID } from "node:crypto";
import { nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import type { AuditLog } from "../security/audit.js";

export type AutonomyLevel = "A0" | "A1" | "A2" | "A3" | "A4" | "A5" | "A6";
export type RiskClass = "R0" | "R1" | "R2" | "R3" | "R4" | "R5";

export interface PolicyDecision {
  decisionId: string;
  action: string;
  risk: RiskClass;
  allowed: boolean;
  outcome: "allow" | "proposal_only" | "human_approval" | "deny";
  reason: string;
  required_gates: string[];
  policy_version: string;
  affected_paths: string[];
}

const LEVEL_ORDER: Record<AutonomyLevel, number> = { A0: 0, A1: 1, A2: 2, A3: 3, A4: 4, A5: 5, A6: 6 };
const ACTION_MIN_LEVEL: Record<string, AutonomyLevel> = {
  observe: "A0",
  investigate: "A1",
  code_read: "A1",
  propose: "A2",
  patch: "A3",
  validate: "A3",
  publish_pr: "A4",
  auto_approve: "A5",
  self_patch: "A6",
  merge: "A5",
  deploy: "A5",
  main_write: "A5",
};
const HARD_DENY_ACTIONS: Record<string, true> = { merge: true, deploy: true, main_write: true };
/** Skills and prompts change the agent's own instructions — never auto-merge. */
const SKILLS_OR_PROMPTS_PREFIXES = ["apps/evolution/skills/", "packages/skills/", "apps/evolution/prompts/"];
const SELF_GOVERNANCE_PREFIXES = [
  "apps/evolution/src/policy/",
  "apps/evolution/src/security/",
  "apps/evolution/src/validation/",
  "apps/evolution/src/engineering/sandbox",
  "apps/evolution/src/engineering/worktree",
  "apps/evolution/src/engineering/patch-controller",
  "apps/evolution/src/app/config",
  "apps/evolution/config/evolution.yaml",
  "apps/evolution/src/api/config",
];
const CRITICAL_PREFIXES = [
  "deploy/",
  ".github/workflows/",
  "apps/api/src/app/auth/",
  "apps/api/src/app/providers/",
  "packages/core/src/security",
  "packages/secretary-data/src/store.ts",
  "apps/evolution/src/storage/",
  "apps/api/src/app/plugins",
  "apps/evolution/src/github/",
];
const SECRET_OR_AUTH = /(^|\/)(\.env|master\.key|secrets?|credentials?|tokens?|billing|payments?|permissions?|auth)(\/|\.|$)/i;
const BUILD_OR_GATE_CONTROL = /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|\.npmrc|tsconfig[^/]*\.json|scripts\/)/i;
const DOCS_PATH = /(^|\/)(docs?\/|README|CHANGELOG|.*\.md$|.*\.mdx$)/i;
const TEST_PATH = /(^|\/)(tests?\/|__tests__\/|.*\.(test|spec)\.(ts|tsx|js|mjs))$/i;

export class PolicyEngine {
  readonly policyVersion: string;
  private readonly maxLevel: AutonomyLevel;
  /** W3-2: merge/deploy/main_write are allowed only when autonomy explicitly enables them. */
  private readonly allowMainActions: boolean;
  /** Self-patch (agent editing its own code) is opt-in and still blocklists governance files. */
  private readonly allowSelfPatch: boolean;

  constructor(
    private readonly db: Database,
    private readonly audit: AuditLog,
    opts: { policyVersion?: string; maxLevel?: AutonomyLevel; allowMainActions?: boolean; allowSelfPatch?: boolean } = {},
  ) {
    this.allowMainActions = opts.allowMainActions ?? false;
    this.allowSelfPatch = opts.allowSelfPatch ?? false;
    this.policyVersion = opts.policyVersion ?? "2.0.0";
    const envLevel = (process.env.EVOLUTION_AUTONOMY_LEVEL ?? "").toUpperCase();
    const resolved = opts.maxLevel ?? (envLevel in LEVEL_ORDER ? (envLevel as AutonomyLevel) : "A1");
    this.maxLevel = resolved;
    this.seedPolicies();
  }

  get maxAutonomyLevel(): AutonomyLevel {
    return this.maxLevel;
  }

  private seedPolicies(): void {
    const existing = this.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM autonomy_policies WHERE version = ?", [this.policyVersion]);
    if ((existing?.c ?? 0) > 0) return;
    const activeFrom = nowIso();
    const rows: Array<{ action: string; risk: string; glob: string | null; decision: string; gates: string[] }> = [
      { action: "observe", risk: "R0", glob: null, decision: "allow", gates: [] },
      { action: "investigate", risk: "R0", glob: null, decision: "allow", gates: [] },
      { action: "propose", risk: "R2", glob: null, decision: "allow", gates: ["evidence_manifest"] },
      { action: "patch", risk: "R0", glob: "**/*.md", decision: "allow", gates: ["typecheck", "lint", "unit"] },
      { action: "patch", risk: "R1", glob: "**/*.test.ts", decision: "allow", gates: ["typecheck", "lint", "unit"] },
      { action: "patch", risk: "R2", glob: null, decision: "allow", gates: ["typecheck", "lint", "unit", "integration", "independent_review"] },
      { action: "patch", risk: "R3", glob: null, decision: "human_approval", gates: ["typecheck", "lint", "unit", "integration", "golden_eval", "independent_review"] },
      { action: "patch", risk: "R4", glob: null, decision: "proposal_only", gates: ["independent_review"] },
      { action: "patch", risk: "R5", glob: null, decision: "deny", gates: [] },
      { action: "publish_pr", risk: "R3", glob: null, decision: "human_approval", gates: ["validation_passed"] },
      { action: "self_patch", risk: "R5", glob: null, decision: "deny", gates: [] },
    ];
    this.db.transaction(() => {
      for (const row of rows) {
        this.db.execute(
          `INSERT INTO autonomy_policies (policy_id, version, action, risk, path_glob, decision, required_gates_json, active_from)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [randomUUID(), this.policyVersion, row.action, row.risk, row.glob, row.decision, JSON.stringify(row.gates), activeFrom],
        );
      }
    });
  }

  classifyPath(pathValue: string): RiskClass {
    const normalized = pathValue.replace(/\\/g, "/").replace(/^\.\//, "");
    if (SELF_GOVERNANCE_PREFIXES.some((prefix) => normalized.startsWith(prefix)) || normalized.includes("autonomy")) return "R5";
    if (CRITICAL_PREFIXES.some((prefix) => normalized.startsWith(prefix)) || SECRET_OR_AUTH.test(normalized) || BUILD_OR_GATE_CONTROL.test(normalized)) return "R4";
    if (DOCS_PATH.test(normalized)) return "R0";
    if (TEST_PATH.test(normalized)) return "R1";
    if (/\.(ts|tsx|js|mjs)$/.test(normalized)) return "R2";
    return "R1";
  }

  classifyPaths(paths: string[]): RiskClass {
    let max: RiskClass = "R0";
    for (const path of paths) {
      const risk = this.classifyPath(path);
      if (LEVEL_ORDER_RISK[risk] > LEVEL_ORDER_RISK[max]) max = risk;
    }
    return max;
  }

  decide(input: {
    action: string;
    risk?: RiskClass;
    paths?: string[];
    actor?: string;
    targetType?: string;
    targetId?: string;
    proposedSelfChange?: boolean;
    validationPassed?: boolean;
  }): PolicyDecision {
    const paths = (input.paths ?? []).map((path) => path.replace(/\\/g, "/"));
    let risk = input.risk ?? this.classifyPaths(paths);
    if (input.action === "self_patch") risk = "R5";
    if (input.proposedSelfChange) risk = "R5";
    const action = input.action;
    const minLevel = ACTION_MIN_LEVEL[action];
    let allowed = false;
    let outcome: PolicyDecision["outcome"] = "deny";
    let reason = "default_deny";
    const requiredGates = this.gatesFor(action, risk);
    const touches = (prefixes: string[]): boolean => paths.some((p) => prefixes.some((prefix) => p.startsWith(prefix)));
    if (action === "self_patch") {
      if (!this.allowSelfPatch) {
        allowed = false;
        outcome = "human_approval";
        reason = "self_patch_not_enabled";
      } else if (minLevel && minLevel in LEVEL_ORDER && LEVEL_ORDER[this.maxLevel] < LEVEL_ORDER[minLevel]) {
        allowed = false;
        outcome = "deny";
        reason = `autonomy_level_too_low:${this.maxLevel}<${minLevel}`;
      } else if (touches(SELF_GOVERNANCE_PREFIXES)) {
        allowed = false;
        outcome = "deny";
        reason = "self_governance_hard_deny";
      } else if (touches(SKILLS_OR_PROMPTS_PREFIXES) || touches(CRITICAL_PREFIXES)) {
        allowed = false;
        outcome = "human_approval";
        reason = "self_patch_sensitive_paths";
      } else {
        allowed = true;
        outcome = "allow";
        reason = "policy_allowed";
      }
    } else if (HARD_DENY_ACTIONS[action] && !this.allowMainActions) {
      allowed = false;
      outcome = "deny";
      reason = "hard_deny_action";
    } else if (risk === "R5") {
      allowed = false;
      outcome = "deny";
      reason = "self_governance_hard_deny";
    } else if (action === "patch" && risk === "R4") {
      allowed = false;
      outcome = "proposal_only";
      reason = "critical_path_proposal_only";
    } else if (action === "patch" && risk === "R3") {
      allowed = false;
      outcome = "human_approval";
      reason = "cross_module_requires_human_approval";
    } else if (minLevel && minLevel in LEVEL_ORDER && LEVEL_ORDER[this.maxLevel] < LEVEL_ORDER[minLevel]) {
      allowed = false;
      outcome = "deny";
      reason = `autonomy_level_too_low:${this.maxLevel}<${minLevel}`;
    } else if (action === "publish_pr" && input.validationPassed !== true) {
      allowed = false;
      outcome = "deny";
      reason = "validation_required_before_publish";
    } else if ((action === "merge" || action === "main_write" || action === "deploy") && input.validationPassed !== true) {
      allowed = false;
      outcome = "deny";
      reason = "validation_required";
    } else if ((action === "merge" || action === "publish_pr") && touches(SKILLS_OR_PROMPTS_PREFIXES)) {
      allowed = false;
      outcome = "human_approval";
      reason = "skills_or_prompts_require_human_approval";
    } else if ((action === "merge" || action === "deploy") && risk !== "R0" && risk !== "R1" && risk !== "R2") {
      allowed = false;
      outcome = "human_approval";
      reason = `merge_risk_${risk}`;
    } else {
      allowed = true;
      outcome = "allow";
      reason = "policy_allowed";
    }
    const decisionId = randomUUID();
    this.auditRecord(decisionId, input, risk, allowed, outcome, reason, requiredGates, paths);
    return {
      decisionId,
      action,
      risk,
      allowed,
      outcome,
      reason,
      required_gates: outcome === "proposal_only" || outcome === "deny" ? [] : requiredGates,
      policy_version: this.policyVersion,
      affected_paths: paths,
    };
  }

  private auditRecord(decisionId: string, input: { action: string; actor?: string; targetType?: string; targetId?: string }, risk: RiskClass, allowed: boolean, outcome: string, reason: string, gates: string[], paths: string[]): void {
    try {
      this.audit.record(`policy.${input.action}`, {
        actor: input.actor ?? "evolution",
        success: allowed,
        details: { decision_id: decisionId, risk, outcome, reason, required_gates: gates, affected_paths: paths, policy_version: this.policyVersion, object_type: input.targetType, object_id: input.targetId },
      });
    } catch {
      // audit failure must not crash policy evaluation; caller gets decision
    }
  }

  private gatesFor(action: string, risk: RiskClass): string[] {
    const row = this.db.get<{ required_gates_json: string }>(
      `SELECT required_gates_json FROM autonomy_policies
       WHERE version = ? AND action = ? AND risk = ? ORDER BY active_from DESC LIMIT 1`,
      [this.policyVersion, action, risk],
    ) ?? this.db.get<{ required_gates_json: string }>(
      `SELECT required_gates_json FROM autonomy_policies
       WHERE version = ? AND action = ? AND risk = ? ORDER BY active_from DESC LIMIT 1`,
      [this.policyVersion, action, risk === "R4" ? "R3" : risk === "R5" ? "R4" : "R2"],
    );
    if (!row) return action === "patch" ? ["typecheck", "lint", "unit"] : [];
    try {
      const parsed = JSON.parse(row.required_gates_json) as unknown;
      if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      // fall through
    }
    return [];
  }
}

const LEVEL_ORDER_RISK: Record<RiskClass, number> = { R0: 0, R1: 1, R2: 2, R3: 3, R4: 4, R5: 5 };
