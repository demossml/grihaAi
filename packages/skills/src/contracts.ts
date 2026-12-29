/**
 * Self-authored CLI Skills 2.0 — shared contracts.
 *
 * A skill is an artifact (manifest + CLI package + tests + version).
 * Execution happens through the host runtime/broker; the artifact never
 * receives raw secrets and never gets direct network access.
 */

export type SkillScopeType = "tenant" | "workspace" | "user";
export type SkillRisk = "read_only" | "mixed" | "write";
export type SkillOperationRisk = "read_only" | "write";
export type SkillStatus =
  | "draft"
  | "testing"
  | "tested"
  | "active"
  | "superseded"
  | "deprecated"
  | "rejected"
  | "deleted";
export type SkillReplayPolicy = "replay" | "reexecute";
export type SkillSourceType = "captures" | "explicit" | "openapi" | "mcp" | "import";

export type SkillFailureCode =
  | "exception"
  | "timeout"
  | "abort"
  | "invalid-output"
  | "output-limit"
  | "protocol"
  | "sandbox-unavailable"
  | "approval-required"
  | "replay-divergence"
  | "skill-not-found"
  | "skill-operation-not-found"
  | "policy-denied"
  | "validation-error"
  | "skill-secret-missing"
  | "upstream-http-error"
  | "invalid-skill-output"
  | "forbidden"
  | "skill-not-tested"
  | "skill-version-not-found"
  | "idempotency-conflict";

export const SKILL_FAILURE_CODES: readonly SkillFailureCode[] = [
  "exception",
  "timeout",
  "abort",
  "invalid-output",
  "output-limit",
  "protocol",
  "sandbox-unavailable",
  "approval-required",
  "replay-divergence",
  "skill-not-found",
  "skill-operation-not-found",
  "policy-denied",
  "validation-error",
  "skill-secret-missing",
  "upstream-http-error",
  "invalid-skill-output",
  "forbidden",
  "skill-not-tested",
  "skill-version-not-found",
  "idempotency-conflict",
];

export interface SkillRuntimeSpec {
  kind: "node";
  version: string;
  entrypoint: string;
  command: string;
  sandbox: "strict";
}

export interface SkillLimits {
  timeout_ms: number;
  max_output_bytes: number;
  max_tool_calls: number;
  max_parallel_calls: number;
}

export interface SkillProvenance {
  source_type: SkillSourceType;
  source_captures?: string[];
  generator_version: number;
}

export interface SkillOperationV2 {
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
  path: string;
  summary?: string;
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  risk: SkillOperationRisk;
  requires_approval: boolean;
  replay_policy?: SkillReplayPolicy;
  cache_ttl_sec?: number;
  idempotency_key?: "required" | "optional";
  revert_ref?: string;
}

export interface CliSkillManifestV2 {
  schema_version: 2;
  name: string;
  display_name: string;
  description?: string;
  base_url: string;
  auth?: {
    type: "secret_ref";
    secret_ref: string;
    placement?: "header" | "bearer";
    header?: string;
  };
  allowed_hosts: string[];
  risk: SkillRisk;
  runtime: SkillRuntimeSpec;
  limits: SkillLimits;
  operations: SkillOperationV2[];
  provenance: SkillProvenance;
  /** Compatibility aliases used by older helpers. */
  cli?: SkillRuntimeSpec;
}

export interface SkillTestCase {
  operationId: string;
  name: string;
  request: {
    method: string;
    url: string;
    query?: Record<string, unknown>;
    json?: unknown;
  };
  expected: {
    status: number;
    contentType?: string;
  };
}

export interface CliSkillPackageV2 {
  manifest: CliSkillManifestV2;
  files: Record<string, string>;
  tests: SkillTestCase[];
  warnings: string[];
}

export interface SandboxReport {
  /** "strict" = enforcement full on a real backend; "host-fallback" = partial / host execution. */
  mode: "strict" | "host-fallback";
  enforcement: "full" | "partial";
  backend: "seatbelt" | "bwrap" | "container" | "host";
  filesystem: string;
  network: "deny" | "host-bridge-only";
  limits: {
    wallMs: number;
    memoryMb: number;
    maxOutputBytes: number;
  };
  reasons?: string[];
}

export interface SkillExecutionRecord {
  executionId: string;
  tenantId: string;
  userId: string;
  skillName: string;
  version: string;
  operationId?: string;
  parentExecutionId?: string;
  subagentRunId?: string;
  status: "running" | "paused" | "completed" | "error" | "rejected" | "rolled_back";
  argsHash?: string;
  resultArtifactId?: string;
  errorCode?: string;
  sandboxReport?: SandboxReport;
}

export interface SkillExecutionLogEntry {
  executionId: string;
  seq: number;
  connector: string;
  method: string;
  argsJson: string;
  argsHash?: string;
  resultJson?: string;
  resultArtifactId?: string;
  requiresApproval: boolean;
  replayPolicy: SkillReplayPolicy;
  state: "executing" | "applied" | "pending" | "reverted" | "error";
}

export const DEFAULT_SKILL_LIMITS: SkillLimits = {
  timeout_ms: 15_000,
  max_output_bytes: 256_000,
  max_tool_calls: 20,
  max_parallel_calls: 4,
};

export interface CodeModeLimits {
  timeoutMs: number;
  maxOutputBytes: number;
  maxPendingCalls: number;
  maxSubCallsPerMinute: number;
  maxParallelSubCalls: number;
  maxMemoryMb: number;
}

export const DEFAULT_CODE_MODE_LIMITS: CodeModeLimits = {
  timeoutMs: 60_000,
  maxOutputBytes: 256_000,
  maxPendingCalls: 128,
  maxSubCallsPerMinute: 1024,
  maxParallelSubCalls: 10,
  maxMemoryMb: 256,
};

/** Minimal JSON-Schema (subset) validator shared by host and generated CLI. */
export function validateJsonSchema(schema: unknown, value: unknown, path = "$"): string[] {
  const errors: string[] = [];
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return errors;
  const node = schema as Record<string, unknown>;
  const expectedType = typeof node.type === "string" ? node.type : undefined;
  if (expectedType) {
    const actual =
      value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value === "number"
            ? Number.isInteger(value) && node.type === "integer"
              ? "integer"
              : "number"
            : typeof value;
    if (expectedType === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) errors.push(`${path}: expected number`);
    } else if (expectedType === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value)) errors.push(`${path}: expected integer`);
    } else if (expectedType !== actual) {
      errors.push(`${path}: expected ${expectedType}, got ${actual}`);
    }
  }
  if (Array.isArray(node.enum) && !node.enum.some((candidate) => candidate === value)) {
    errors.push(`${path}: value is not in enum`);
  }
  if (expectedType === "object" || (value && typeof value === "object" && !Array.isArray(value))) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return errors;
    const objectValue = value as Record<string, unknown>;
    const required = Array.isArray(node.required) ? node.required.filter((key): key is string => typeof key === "string") : [];
    for (const key of required) {
      if (!(key in objectValue)) errors.push(`${path}.${key}: required`);
    }
    const properties = node.properties && typeof node.properties === "object" && !Array.isArray(node.properties)
      ? (node.properties as Record<string, unknown>)
      : {};
    for (const [key, childSchema] of Object.entries(properties)) {
      if (key in objectValue) errors.push(...validateJsonSchema(childSchema, objectValue[key], `${path}.${key}`));
    }
    if (node.additionalProperties === false) {
      for (const key of Object.keys(objectValue)) {
        if (!(key in properties)) errors.push(`${path}.${key}: additional property not allowed`);
      }
    }
  }
  if (Array.isArray(value) && node.items !== undefined) {
    for (let i = 0; i < value.length; i += 1) {
      errors.push(...validateJsonSchema(node.items, value[i], `${path}[${i}]`));
      if (errors.length > 10) break;
    }
  }
  return errors.slice(0, 20);
}

export function isPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (["localhost", "127.0.0.1", "::1", "0.0.0.0", "169.254.169.254"].includes(lower)) return true;
  if (/^(?:10|127)\./.test(lower) || /^192\.168\./.test(lower) || /^169\.254\./.test(lower)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(lower)) return true;
  if (lower.includes(":")) {
    if (lower === "::" || lower === "::1") return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(lower) || /^fe[89ab][0-9a-f]:/i.test(lower)) return true;
  }
  return false;
}
