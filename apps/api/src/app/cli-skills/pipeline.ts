import type { SecretaryStore } from "@griha/secretary-data";
import { validateCliSkillManifest, type CliSkillManifestV2, type SkillOperationV2 } from "@griha/skills";
import type { SkillScopeContext } from "./types.js";

export interface SkillPipelineDecision {
  allowed: boolean;
  error?: string;
  errorCode?: string;
  message?: string;
}

export interface SkillPreExecuteInput {
  tenantId: string;
  userId: string;
  userRole?: string;
  skillName: string;
  version: string;
  manifest: CliSkillManifestV2;
  operation: SkillOperationV2;
  args: Record<string, unknown>;
  scope?: SkillScopeContext;
}

const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bBearer\s+[a-z0-9._~+/=-]{8,}/gi, replacement: "Bearer <REDACTED>" },
  { pattern: /\bsk-[a-z0-9_-]{8,}\b/gi, replacement: "<REDACTED>" },
  { pattern: /\bghp_[a-z0-9]{8,}\b/gi, replacement: "<REDACTED>" },
  { pattern: /\bgithub_pat_[a-z0-9_]{8,}\b/gi, replacement: "<REDACTED>" },
  { pattern: /((?:api[_-]?key|token|secret|password)\s*[:=]\s*)([^\s"&]+)/gi, replacement: "$1<REDACTED>" },
];

export function cliSkillsV2Enabled(): boolean {
  return process.env.GRIHA_CLI_SKILLS_V2 !== "0";
}

export function skillWriteApprovalRequired(): boolean {
  return process.env.GRIHA_SKILL_WRITE_APPROVAL !== "0";
}

export function redactSkillText(value: string, knownSecrets: readonly string[] = []): string {
  let out = value;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6 && out.includes(secret)) out = out.split(secret).join("<REDACTED>");
  }
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, replacement);
    pattern.lastIndex = 0;
  }
  return out;
}

export function redactSkillValue(value: unknown, knownSecrets: readonly string[] = []): unknown {
  if (typeof value === "string") return redactSkillText(value, knownSecrets);
  if (Array.isArray(value)) return value.map((item) => redactSkillValue(item, knownSecrets));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (/^(?:authorization|proxy-authorization|cookie|set-cookie)$/i.test(key)) {
        out[key] = "<REDACTED>";
        continue;
      }
      out[key] = redactSkillValue(child, knownSecrets);
    }
    return out;
  }
  return value;
}

/**
 * Unified pipeline for every CLI skill execution:
 * pre-execute policy -> guards -> execute (runtime) -> post-execute -> audit/result.
 */
export class SkillExecutionPipeline {
  constructor(private readonly store: SecretaryStore) {}

  preExecute(input: SkillPreExecuteInput): SkillPipelineDecision {
    if (!cliSkillsV2Enabled()) return { allowed: false, error: "policy-denied", errorCode: "policy-denied", message: "CLI skills v2 disabled by GRIHA_CLI_SKILLS_V2=0" };
    try {
      validateCliSkillManifest(input.manifest);
    } catch (error) {
      return { allowed: false, error: "policy-denied", errorCode: "policy-denied", message: error instanceof Error ? error.message : "invalid manifest" };
    }
    if (input.manifest.runtime.sandbox !== "strict") {
      return { allowed: false, error: "policy-denied", errorCode: "policy-denied", message: "self-authored skills require strict sandbox" };
    }
    if (!this.scopeVisible(input.manifest, input.scope ?? { tenantId: input.tenantId, userId: input.userId, role: input.userRole }, input.manifest.name)) {
      return { allowed: false, error: "policy-denied", errorCode: "policy-denied", message: "skill is outside current scope" };
    }
    if (input.operation.requires_approval && !skillWriteApprovalRequired()) {
      return { allowed: false, error: "policy-denied", errorCode: "policy-denied", message: "write approval disabled is not allowed for write operations" };
    }
    this.store.appendAudit({
      tenantId: input.tenantId,
      userId: input.userId,
      action: "skill.policy.allowed",
      targetType: "cli_skill",
      targetId: input.skillName,
      meta: {
        version: input.version,
        operation: input.operation.id,
        risk: input.operation.risk,
        requires_approval: input.operation.requires_approval,
      },
    });
    return { allowed: true };
  }

  scopeVisible(_manifest: CliSkillManifestV2, scope: SkillScopeContext, skillName: string): boolean {
    const row = this.store.getActiveCliSkill(scope.tenantId, skillName);
    if (!row) return true; // callers operate on explicit rows; manager enforces listing
    const scopeType = String(row.scope_type ?? "tenant");
    if (scopeType === "tenant") return true;
    if (scopeType === "user") return String(row.scope_id ?? "") === scope.userId;
    if (scopeType === "workspace") return Boolean(scope.workspaceId) && String(row.scope_id ?? "") === scope.workspaceId;
    return false;
  }

  postExecute(input: { tenantId: string; userId: string; skillName: string; version: string; operationId: string; result: unknown; maxOutputBytes?: number }): unknown {
    const redacted = redactSkillValue(input.result);
    const serialized = JSON.stringify(redacted);
    if (input.maxOutputBytes && serialized && Buffer.byteLength(serialized, "utf8") > input.maxOutputBytes) {
      return {
        ok: false,
        error: "output-limit",
        errorCode: "output-limit",
        message: `result exceeds ${input.maxOutputBytes} bytes`,
      };
    }
    return redacted;
  }

  audit(input: { tenantId: string; userId: string; action: string; skillName: string; meta?: Record<string, unknown> }): void {
    this.store.appendAudit({
      tenantId: input.tenantId,
      userId: input.userId,
      action: input.action,
      targetType: "cli_skill",
      targetId: input.skillName,
      meta: input.meta ?? {},
    });
  }
}
