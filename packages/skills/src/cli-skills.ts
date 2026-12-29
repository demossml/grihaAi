import fs from "node:fs";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import YAML from "yaml";
import { generateApiSkillPackage, sanitizeCapturedCall, type ApiSkillOperation, type CapturedApiCall } from "./api-skills.js";
import {
  DEFAULT_SKILL_LIMITS,
  isPrivateHostname,
  validateJsonSchema,
  type CliSkillManifestV2,
  type CliSkillPackageV2,
  type SkillLimits,
  type SkillOperationV2,
  type SkillProvenance,
  type SkillRisk,
  type SkillSourceType,
  type SkillTestCase,
} from "./contracts.js";

export type CliSkillManifest = CliSkillManifestV2;
export type CliSkillPackage = CliSkillPackageV2;

export interface GenerateCliSkillInput {
  name?: string;
  displayName?: string;
  description?: string;
  secretRef?: string;
  authHeader?: string;
  authPlacement?: "bearer" | "header";
  baseUrl?: string;
  allowedHosts?: string[];
  calls?: CapturedApiCall[];
  operations?: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }>;
  version?: string;
  risk?: SkillRisk;
  limits?: Partial<SkillLimits>;
  sourceType?: SkillSourceType;
  sourceCaptures?: string[];
  now?: () => Date;
}

const SECRET_PATTERNS = [
  /\bsk-[a-z0-9_-]{8,}\b/i,
  /\bghp_[a-z0-9]{8,}\b/i,
  /\bgithub_pat_[a-z0-9_]{8,}\b/i,
  /\bBearer\s+[a-z0-9._~+/=-]{8,}/i,
];

const ALLOWED_METHODS: Record<string, true> = { GET: true, POST: true, PUT: true, PATCH: true, DELETE: true, HEAD: true };

function includesSecret(value: unknown): boolean {
  if (typeof value === "string") return SECRET_PATTERNS.some((pattern) => pattern.test(value));
  if (Array.isArray(value)) return value.some(includesSecret);
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).some(includesSecret);
  return false;
}

export function cliSkillNameValid(name: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,63}$/.test(name);
}

export function nextCliSkillVersion(versions: readonly string[]): string {
  let best = [0, 0, 0];
  for (const version of versions) {
    const parts = version.replace(/^v/i, "").split(".").map((part) => Number(part));
    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) continue;
    if (parts[0]! > best[0]! || (parts[0] === best[0] && parts[1]! > best[1]!) || (parts[0] === best[0] && parts[1] === best[1] && parts[2]! > best[2]!)) {
      best = parts as [number, number, number];
    }
  }
  return best[0] === 0 && best[1] === 0 && best[2] === 0 ? "1.0.0" : `${best[0]}.${best[1]}.${best[2]! + 1}`;
}

function slugName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "api-skill";
}

export const DEFAULT_INPUT_SCHEMA: Record<string, unknown> = { type: "object", additionalProperties: true };
export const DEFAULT_OUTPUT_SCHEMA: Record<string, unknown> = {};

function ensureOperationV2(op: Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }, fallbackRisk?: SkillRisk): SkillOperationV2 {
  const method = String(op.method).toUpperCase() as SkillOperationV2["method"];
  const write = method !== "GET" && method !== "HEAD";
  const risk = op.risk ?? (write ? "write" : "read_only");
  const requiresApproval = write ? true : op.requires_approval === true;
  return {
    id: op.id,
    method,
    path: op.path,
    ...(op.summary ? { summary: op.summary } : {}),
    input_schema: op.input_schema && typeof op.input_schema === "object" && !Array.isArray(op.input_schema) ? op.input_schema : DEFAULT_INPUT_SCHEMA,
    output_schema: op.output_schema && typeof op.output_schema === "object" && !Array.isArray(op.output_schema) ? op.output_schema : DEFAULT_OUTPUT_SCHEMA,
    risk,
    requires_approval: requiresApproval,
    replay_policy: op.replay_policy ?? "replay",
    ...(op.cache_ttl_sec !== undefined ? { cache_ttl_sec: op.cache_ttl_sec } : {}),
    ...(write ? { idempotency_key: op.idempotency_key ?? "required" } : {}),
    ...(op.revert_ref ? { revert_ref: op.revert_ref } : {}),
    ...(fallbackRisk === "read_only" && write ? {} : {}),
  };
}

export function validateCliSkillManifest(manifest: CliSkillManifestV2): void {
  if (!manifest || manifest.schema_version !== 2) throw new Error("manifest_schema");
  if (!cliSkillNameValid(manifest.name)) throw new Error("manifest_name");
  if (typeof manifest.display_name !== "string" || !manifest.display_name.trim()) throw new Error("manifest_display_name");
  if (includesSecret(manifest)) throw new Error("manifest_secret");
  let base: URL;
  try {
    base = new URL(manifest.base_url);
  } catch {
    throw new Error("manifest_base_url");
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") throw new Error("manifest_base_url");
  if (isPrivateHostname(base.hostname)) throw new Error("manifest_ssrf");
  if (!Array.isArray(manifest.allowed_hosts) || manifest.allowed_hosts.length === 0) throw new Error("manifest_allowed_hosts");
  const hosts = new Set(manifest.allowed_hosts.map((host) => String(host).toLowerCase()));
  if (!hosts.has(base.hostname.toLowerCase())) throw new Error("manifest_allowed_hosts");
  for (const host of hosts) {
    if (!/^[a-z0-9.-]+$/i.test(host) || isPrivateHostname(host)) throw new Error("manifest_allowed_hosts");
  }
  if (manifest.auth) {
    if (manifest.auth.type !== "secret_ref") throw new Error("manifest_auth");
    if (!/^secret:[A-Za-z0-9_.-]+$/.test(manifest.auth.secret_ref)) throw new Error("manifest_auth");
    if (manifest.auth.placement === "header" && !manifest.auth.header) throw new Error("manifest_auth");
  }
  if (!["read_only", "mixed", "write"].includes(manifest.risk)) throw new Error("manifest_risk");
  if (!manifest.runtime || manifest.runtime.kind !== "node" || manifest.runtime.sandbox !== "strict") throw new Error("manifest_runtime");
  if (typeof manifest.runtime.entrypoint !== "string" || !manifest.runtime.entrypoint.startsWith("bin/") || manifest.runtime.entrypoint.includes("..")) throw new Error("manifest_runtime");
  if (typeof manifest.runtime.command !== "string" || !cliSkillNameValid(manifest.runtime.command)) throw new Error("manifest_runtime");
  if (!manifest.limits || typeof manifest.limits !== "object") throw new Error("manifest_limits");
  for (const key of ["timeout_ms", "max_output_bytes", "max_tool_calls", "max_parallel_calls"] as const) {
    const value = manifest.limits[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error("manifest_limits");
  }
  if (manifest.limits.timeout_ms > 600_000 || manifest.limits.max_output_bytes > 4_000_000 || manifest.limits.max_tool_calls > 500 || manifest.limits.max_parallel_calls > 64) {
    throw new Error("manifest_limits");
  }
  if (!manifest.provenance || typeof manifest.provenance.source_type !== "string") throw new Error("manifest_provenance");
  if (!Array.isArray(manifest.operations) || manifest.operations.length === 0) throw new Error("manifest_operations");
  if (manifest.operations.length > 100) throw new Error("manifest_operations");
  const ids = new Set<string>();
  for (const op of manifest.operations) {
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(op.id) || ids.has(op.id)) throw new Error(`manifest_operation:${op.id}`);
    ids.add(op.id);
    if (!ALLOWED_METHODS[op.method as keyof typeof ALLOWED_METHODS]) throw new Error("manifest_operation_method");
    if (typeof op.path !== "string" || !op.path.startsWith("/") || op.path.startsWith("//") || op.path.includes("..") || op.path.includes("?") || op.path.includes("#")) {
      throw new Error("manifest_operation_path");
    }
    const writeMethod = op.method !== "GET" && op.method !== "HEAD";
    if (writeMethod && (op.risk !== "write" || op.requires_approval !== true)) throw new Error("manifest_approval");
    if (!writeMethod && op.risk === "write" && op.requires_approval !== true) throw new Error("manifest_approval");
    if (!op.input_schema || typeof op.input_schema !== "object") throw new Error("manifest_input_schema");
    if (!op.output_schema || typeof op.output_schema !== "object") throw new Error("manifest_output_schema");
    if (op.replay_policy !== undefined && op.replay_policy !== "replay" && op.replay_policy !== "reexecute") throw new Error("manifest_replay_policy");
    if (op.cache_ttl_sec !== undefined && (!Number.isFinite(op.cache_ttl_sec) || op.cache_ttl_sec < 0 || op.cache_ttl_sec > 3600)) throw new Error("manifest_cache");
    if (op.revert_ref !== undefined) {
      if (typeof op.revert_ref !== "string" || op.revert_ref === op.id) throw new Error("manifest_revert_ref");
    }
  }
  for (const op of manifest.operations) {
    if (op.revert_ref && !ids.has(op.revert_ref)) throw new Error("manifest_revert_ref");
  }
  const writeOps = manifest.operations.filter((op) => op.risk === "write" || (op.method !== "GET" && op.method !== "HEAD"));
  if (manifest.risk === "read_only" && writeOps.length > 0) throw new Error("manifest_risk");
  if (manifest.risk === "write" && !manifest.operations.some((op) => op.risk === "write")) throw new Error("manifest_risk");
}

export function toolManifestYamlV2(manifest: CliSkillManifestV2): string {
  validateCliSkillManifest(manifest);
  return YAML.stringify(manifest);
}

function buildCliScript(manifest: CliSkillManifestV2): string {
  const manifestJson = JSON.stringify(manifest);
  return `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const manifest = ${manifestJson};
const __dir = path.dirname(fileURLToPath(import.meta.url));

function fail(error, code = 1, extra = {}) {
  process.stdout.write(JSON.stringify({ ok: false, error, skill: manifest.name, ...extra }));
  process.exit(code);
}

function validateValue(schema, value, at = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;
  const expected = typeof schema.type === "string" ? schema.type : undefined;
  if (expected) {
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? (Number.isInteger(value) && schema.type === "integer" ? "integer" : "number") : typeof value;
    if (expected === "number") { if (typeof value !== "number" || !Number.isFinite(value)) errors.push(at + ": expected number"); }
    else if (expected === "integer") { if (typeof value !== "number" || !Number.isInteger(value)) errors.push(at + ": expected integer"); }
    else if (expected !== actual) errors.push(at + ": expected " + expected + ", got " + actual);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(at + ": value is not in enum");
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) if (!(key in value)) errors.push(at + "." + key + ": required");
    const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const [key, child] of Object.entries(properties)) if (key in value) errors.push(...validateValue(child, value[key], at + "." + key));
    if (schema.additionalProperties === false) for (const key of Object.keys(value)) if (!(key in properties)) errors.push(at + "." + key + ": additional property not allowed");
  }
  if (Array.isArray(value) && schema.items !== undefined) for (let i = 0; i < value.length; i++) errors.push(...validateValue(schema.items, value[i], at + "[" + i + "]"));
  return errors.slice(0, 20);
}

function packageFilesOk() {
  const required = ["tool.yaml", "SKILL.md", "package.json", "tests/cases.json"];
  return required.every((file) => fs.existsSync(path.join(__dir, "..", file)));
}

function parseArgs() {
  const args = process.argv.slice(2);
  if (args.includes("--validate")) {
    const errors = [];
    if (manifest.schema_version !== 2) errors.push("schema_version");
    if (!manifest.operations || manifest.operations.length === 0) errors.push("operations");
    for (const op of manifest.operations || []) {
      if (!op.input_schema) errors.push(op.id + ":input_schema");
      if (!op.output_schema) errors.push(op.id + ":output_schema");
      if (op.method !== "GET" && op.method !== "HEAD" && op.requires_approval !== true) errors.push(op.id + ":requires_approval");
    }
    if (!packageFilesOk()) errors.push("package_files_missing");
    process.stdout.write(JSON.stringify({ ok: errors.length === 0, valid: errors.length === 0, skill: manifest.name, schema_version: manifest.schema_version, operations: (manifest.operations || []).length, errors }));
    process.exit(errors.length === 0 ? 0 : 1);
  }
  if (args.includes("--list") || args.includes("--help")) {
    process.stdout.write(JSON.stringify({
      ok: true,
      skill: manifest.name,
      version: manifest.cli?.version ?? manifest.runtime?.version ?? "1.0.0",
      risk: manifest.risk,
      operations: manifest.operations.map((op) => ({ id: op.id, method: op.method, path: op.path, summary: op.summary, risk: op.risk, requires_approval: op.requires_approval })),
    }));
    process.exit(0);
  }
  if (args[0] === "--describe") {
    const target = args[1];
    const ops = target ? manifest.operations.filter((op) => op.id === target) : manifest.operations;
    if (target && ops.length === 0) fail("skill_operation_not_found", 1, { operation: target });
    process.stdout.write(JSON.stringify({ ok: true, skill: manifest.name, base_url: manifest.base_url, operations: ops }));
    process.exit(0);
  }
  if (args.includes("--self-test")) {
    const tests = JSON.parse(fs.readFileSync(path.join(__dir, "..", "tests", "cases.json"), "utf8"));
    const fixturesPath = path.join(__dir, "..", "fixtures", "sample.json");
    const fixtures = fs.existsSync(fixturesPath) ? JSON.parse(fs.readFileSync(fixturesPath, "utf8")) : { responses: {} };
    const errors = [];
    const warnings = [];
    for (const op of manifest.operations) {
      if (!op.input_schema || typeof op.input_schema !== "object") errors.push(op.id + ":input_schema");
      if (!op.output_schema || typeof op.output_schema !== "object") errors.push(op.id + ":output_schema");
      if (fixtures.responses && op.id in fixtures.responses) {
        const found = validateValue(op.output_schema, fixtures.responses[op.id]);
        if (found.length) errors.push(op.id + ":output_schema:" + found[0]);
      } else if (fixtures.responses && Object.keys(fixtures.responses).length > 0) {
        warnings.push(op.id + ":fixture_missing");
      }
    }
    if (!Array.isArray(tests.cases) || tests.cases.length === 0) errors.push("tests_cases_missing");
    process.stdout.write(JSON.stringify({ ok: errors.length === 0, self_test: true, skill: manifest.name, operations: manifest.operations.length, cases: (tests.cases || []).length, errors, warnings }));
    process.exit(errors.length === 0 ? 0 : 1);
  }
  if (!args[0]) fail("skill_operation_required");
  try {
    const payload = JSON.parse(args[0]);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail("invalid_skill_payload");
    return payload;
  } catch {
    return fail("invalid_skill_payload");
  }
}

const payload = parseArgs();
const op = manifest.operations.find((item) => item.id === payload.operation);
if (!op) fail("skill_operation_not_found", 1, { operation: payload.operation });
if (payload.params !== undefined && (typeof payload.params !== "object" || payload.params === null || Array.isArray(payload.params))) fail("invalid_skill_payload");
const params = payload.params || {};

if (process.env.GRIHA_SKILL_BROKER !== "stdio") {
  fail("skill_broker_required", 1, { operation: op.id });
}

const requestId = "cli-" + process.pid + "-" + Date.now();
const callMessage = { type: "call", kind: "call", requestId, skill: manifest.name, operation: op.id, args: params };
const rl = readline.createInterface({ input: process.stdin, terminal: false });
const responsePromise = new Promise((resolve, reject) => {
  const timer = setTimeout(() => { rl.close(); reject(new Error("broker_timeout")); }, Number(manifest.limits?.timeout_ms || 15000) + 2000);
  let done = false;
  rl.on("line", (line) => {
    if (done) return;
    try {
      const message = JSON.parse(line);
      if (message && message.type === "response" && message.requestId === requestId) {
        done = true;
        clearTimeout(timer);
        rl.close();
        resolve(message);
      }
    } catch {}
  });
  rl.on("close", () => { if (!done) { clearTimeout(timer); reject(new Error("broker_closed")); } });
});
process.stdout.write(JSON.stringify(callMessage) + "\\n");
try {
  const response = await responsePromise;
  const finishOutput = (payload, code) => {
    process.stdout.write(JSON.stringify(payload), () => {
      try { rl.close(); } catch {}
      process.exit(code);
    });
  };
  if (response.ok === false) {
    finishOutput({ ok: false, error: response.error || "skill_broker_error", operation: op.id, ...(response.message ? { message: response.message } : {}) }, 1);
  } else {
    const result = response.result || {};
    finishOutput({ ...result, operation: op.id }, result.ok === false ? 1 : 0);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : "skill_broker_error", 1, { operation: op.id });
}
`;
}

function explicitManifest(input: GenerateCliSkillInput, version: string): CliSkillManifestV2 {
  if (!input.baseUrl) throw new Error("base_url_required");
  let base: URL;
  try {
    base = new URL(input.baseUrl);
  } catch {
    throw new Error("invalid_base_url");
  }
  const displayName = input.displayName?.trim() || base.hostname;
  const name = input.name?.trim() || slugName(displayName);
  const operations = (input.operations ?? []).map((op) => ensureOperationV2(op));
  if (operations.length === 0) throw new Error("operations_required");
  const hasWrite = operations.some((op) => op.risk === "write" || (op.method !== "GET" && op.method !== "HEAD"));
  const hasRead = operations.some((op) => op.risk === "read_only");
  const risk: SkillRisk = input.risk ?? (hasWrite ? (hasRead ? "mixed" : "write") : "read_only");
  const allowedHosts = input.allowedHosts?.length ? input.allowedHosts : [base.hostname.toLowerCase()];
  const limits: SkillLimits = { ...DEFAULT_SKILL_LIMITS, ...(input.limits ?? {}) };
  const runtime = { kind: "node" as const, version, entrypoint: `bin/${name}.mjs`, command: name, sandbox: "strict" as const };
  const normalizedBase = `${base.origin}${base.pathname === "/" ? "" : base.pathname.replace(/\/+$/, "")}`;
  const manifest: CliSkillManifestV2 = {
    schema_version: 2,
    name,
    display_name: displayName,
    description: input.description?.trim() || `CLI skill for ${displayName}`,
    base_url: normalizedBase,
    ...(input.secretRef
      ? {
          auth: {
            type: "secret_ref" as const,
            secret_ref: input.secretRef,
            placement: input.authPlacement ?? "bearer",
            ...(input.authPlacement === "header" && input.authHeader ? { header: input.authHeader } : {}),
          },
        }
      : {}),
    allowed_hosts: allowedHosts.map((host) => host.toLowerCase()),
    risk,
    runtime,
    cli: runtime,
    limits,
    operations,
    provenance: { source_type: input.sourceType ?? "explicit", ...(input.sourceCaptures?.length ? { source_captures: input.sourceCaptures } : {}), generator_version: 2 },
  };
  validateCliSkillManifest(manifest);
  return manifest;
}

export function generateCliSkillPackage(input: GenerateCliSkillInput): CliSkillPackageV2 {
  const version = input.version?.trim() || "1.0.0";
  let manifest: CliSkillManifestV2;
  let tests: SkillTestCase[];
  let warnings: string[] = [];
  const sanitizedCalls = input.calls?.map(sanitizeCapturedCall).filter((call) => typeof call.url === "string") ?? [];

  if (sanitizedCalls.length > 0 && input.operations?.length) {
    // Explicit operations take precedence when the caller supplies both; captured calls only feed fixtures/tests.
    manifest = explicitManifest(input, version);
    tests = manifest.operations.map((op, index) => ({
      operationId: op.id,
      name: `smoke_${index + 1}_${op.method.toLowerCase()}`,
      request: { method: op.method, url: `${manifest.base_url}${op.path}` },
      expected: { status: op.method === "GET" || op.method === "HEAD" ? 200 : 201 },
    }));
  } else if (sanitizedCalls.length > 0) {
    const base = generateApiSkillPackage({
      ...(input.name ? { name: input.name } : {}),
      ...(input.displayName ? { displayName: input.displayName } : {}),
      ...(input.secretRef ? { secretRef: input.secretRef } : {}),
      calls: sanitizedCalls,
      version,
      ...(input.now ? { now: input.now } : {}),
    });
    const name = base.manifest.name;
    const operations = base.manifest.operations.map((op) =>
      ensureOperationV2({
        id: op.id,
        method: op.method as SkillOperationV2["method"],
        path: op.path,
        ...(op.summary ? { summary: op.summary } : {}),
        ...(op.input_schema ? { input_schema: op.input_schema } : {}),
        ...(op.output_schema ? { output_schema: op.output_schema } : {}),
        risk: op.risk ?? "read_only",
        ...(op.requires_approval !== undefined ? { requires_approval: op.requires_approval } : {}),
        ...(op.cache_ttl_sec !== undefined ? { cache_ttl_sec: op.cache_ttl_sec } : {}),
        ...(op.idempotency_key ? { idempotency_key: op.idempotency_key } : {}),
      }),
    );
    const hasWrite = operations.some((op) => op.risk === "write");
    const hasRead = operations.some((op) => op.risk === "read_only");
    const risk: SkillRisk = input.risk ?? (hasWrite ? (hasRead ? "mixed" : "write") : "read_only");
    const runtime = { kind: "node" as const, version, entrypoint: `bin/${name}.mjs`, command: name, sandbox: "strict" as const };
    const limits: SkillLimits = { ...DEFAULT_SKILL_LIMITS, ...(input.limits ?? {}) };
    manifest = {
      schema_version: 2,
      name,
      display_name: input.displayName?.trim() || base.manifest.display_name,
      description: input.description?.trim() || base.manifest.description || `CLI skill for ${base.manifest.display_name}`,
      base_url: base.manifest.base_url,
      ...(base.manifest.auth
        ? {
            auth: {
              type: "secret_ref" as const,
              secret_ref: base.manifest.auth.secret_ref,
              placement: input.authPlacement ?? base.manifest.auth.placement ?? "bearer",
              ...(base.manifest.auth.header ? { header: base.manifest.auth.header } : {}),
            },
          }
        : input.secretRef
          ? { auth: { type: "secret_ref" as const, secret_ref: input.secretRef, placement: input.authPlacement ?? "bearer" } }
          : {}),
      allowed_hosts: input.allowedHosts?.length ? input.allowedHosts.map((host) => host.toLowerCase()) : base.manifest.allowed_hosts,
      risk,
      runtime,
      cli: runtime,
      limits,
      operations,
      provenance: {
        source_type: input.sourceType ?? "captures",
        ...(input.sourceCaptures?.length ? { source_captures: input.sourceCaptures } : {}),
        generator_version: 2,
      },
    };
    validateCliSkillManifest(manifest);
    tests = base.tests;
    warnings = base.warnings;
  } else {
    manifest = explicitManifest(input, version);
    tests = manifest.operations.map((op, index) => ({
      operationId: op.id,
      name: `smoke_${index + 1}_${op.method.toLowerCase()}`,
      request: { method: op.method, url: `${manifest.base_url}${op.path}` },
      expected: { status: op.method === "GET" || op.method === "HEAD" ? 200 : 201 },
    }));
  }

  if (!cliSkillNameValid(manifest.name)) throw new Error("invalid_skill_name");
  const entrypoint = manifest.runtime.entrypoint;
  const packageJson = {
    name: `griha-skill-${manifest.name}`,
    version,
    private: true,
    type: "module",
    bin: { [manifest.name]: `./${entrypoint}` },
  };

  // Build sanitized fixtures (responses) for self-test without network.
  const fixtures: Record<string, unknown> = {};
  for (const call of sanitizedCalls) {
    if (call.status < 200 || call.status >= 300) continue;
    try {
      const url = new URL(call.url);
      const paths = manifest.operations.map((op) => ({ op, match: matchOperationToCall(op, url.pathname, call.method.toUpperCase()) })).filter((entry) => entry.match);
      if (paths[0] && call.responseBody !== undefined) fixtures[paths[0].op.id] = call.responseBody;
    } catch {
      // ignore invalid fixture URL
    }
  }
  const fixturePayload = { generated: true, responses: fixtures };
  for (const op of manifest.operations) {
    const response = fixtures[op.id];
    if (response !== undefined) {
      const issues = validateJsonSchema(op.output_schema, response);
      if (issues.length > 0) warnings.push(`${op.id}: fixture does not match output_schema (${issues[0]})`);
    }
  }

  const skillMd = [
    `# ${manifest.display_name}`,
    "",
    manifest.description ?? "",
    "",
    `CLI skill \`${manifest.name}\` v${version} (schema v2).`,
    "",
    "## Operations",
    "",
    ...manifest.operations.map(
      (op) =>
        `- \`${op.id}\`: \`${op.method} ${op.path}\` — ${op.summary ?? ""} risk=${op.risk}${op.requires_approval ? " requires_approval" : ""}`,
    ),
    "",
    "## CLI",
    `Entrypoint: \`${entrypoint}\``,
    `Validate: \`node ${entrypoint} --validate\``,
    `List: \`node ${entrypoint} --list\``,
    `Describe: \`node ${entrypoint} --describe [operation]\``,
    `Self-test: \`node ${entrypoint} --self-test\``,
    "The CLI never receives API secrets. It calls the host broker over stdio (`GRIHA_SKILL_BROKER=stdio`); the host resolves `secret:NAME` per operation and enforces network policy.",
    "",
    "## Usage",
    "Call the skill through the host runtime (skill_run or skill_run_code). Never invent endpoints not listed in tool.yaml. Write operations require approval and durable replay.",
    "",
  ].join("\n");

  const files: Record<string, string> = {
    "tool.yaml": toolManifestYamlV2(manifest),
    "SKILL.md": skillMd,
    "package.json": JSON.stringify(packageJson, null, 2),
    "tests/cases.json": JSON.stringify({ version, cases: tests }, null, 2),
    "fixtures/sample.json": JSON.stringify(fixturePayload, null, 2),
    [entrypoint]: buildCliScript(manifest),
  };
  return { manifest, files, tests, warnings };
}

function matchOperationToCall(op: SkillOperationV2, pathname: string, method: string): boolean {
  if (op.method !== method) return false;
  const pattern = new RegExp(`^${op.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{[^}]+\\\}/g, "[^/]+")}$`);
  return pattern.test(pathname);
}

export function hashCliSkillFiles(files: Record<string, string>): string {
  return createHash("sha256")
    .update(
      Object.entries(files)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([file, content]) => `${file}\0${content}`)
        .join("\0"),
    )
    .digest("hex");
}

export function writeCliSkillPackage(rootDir: string, pkg: CliSkillPackageV2): string {
  mkdirSync(rootDir, { recursive: true });
  for (const [relative, content] of Object.entries(pkg.files)) {
    const target = path.resolve(rootDir, relative);
    if (!target.startsWith(`${path.resolve(rootDir)}${path.sep}`)) throw new Error("invalid_package_path");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  const entrypoint = path.resolve(rootDir, pkg.manifest.runtime.entrypoint);
  try {
    chmodSync(entrypoint, 0o755);
  } catch {
    /* chmod is best-effort on non-POSIX filesystems */
  }
  return path.resolve(rootDir);
}

export function removeCliSkillPackage(rootDir: string): boolean {
  const target = path.resolve(rootDir);
  if (!fs.existsSync(target)) return false;
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}

// Kept for backwards compatibility with callers that imported the v1 type helper.
export type { ApiSkillOperation, CapturedApiCall };
