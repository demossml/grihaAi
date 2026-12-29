import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

export type ApiSkillRisk = "read_only" | "mixed" | "write";

export interface ApiSkillAuth {
  type: "secret_ref";
  secret_ref: string;
  placement?: "header" | "bearer";
  header?: string;
}

export interface ApiSkillOperation {
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
  path: string;
  summary?: string;
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  risk?: "read_only" | "write";
  requires_approval?: boolean;
  cache_ttl_sec?: number;
  idempotency_key?: "required" | "optional";
}

export interface ApiSkillManifest {
  schema_version: 1;
  name: string;
  display_name: string;
  description?: string;
  base_url: string;
  auth?: ApiSkillAuth;
  allowed_hosts: string[];
  risk: ApiSkillRisk;
  operations: ApiSkillOperation[];
}

export interface CapturedApiCall {
  method: string;
  url: string;
  status: number;
  requestHeaders?: Record<string, string>;
  requestBody?: unknown;
  responseBody?: unknown;
  responseContentType?: string;
  durationMs?: number;
  capturedAt?: string;
}

export interface ApiSkillTestCase {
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

export interface ApiSkillPackage {
  manifest: ApiSkillManifest;
  files: Record<string, string>;
  tests: ApiSkillTestCase[];
  warnings: string[];
}

export interface ApiSkillProposal {
  proposalId: string;
  skillName: string;
  kind: "new" | "update" | "deprecate";
  version: string;
  manifest: ApiSkillManifest;
  files: Record<string, string>;
  reason: string;
  status: "pending" | "applied" | "rejected" | "superseded";
  createdBy: string;
  createdAt: string;
}

export interface ApiSkillRunResult {
  ok: boolean;
  status?: number;
  body?: unknown;
  error?: string;
  errorCode?: string;
  durationMs: number;
  cached?: boolean;
}

export class ApiSkillValidationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiSkillValidationError";
  }
}

const PRIVATE_HOSTS: Record<string, true> = { localhost: true, "127.0.0.1": true, "::1": true, "0.0.0.0": true, "169.254.169.254": true };
const SECRET_PATTERNS = [
  /\bsk-[a-z0-9_-]{8,}\b/i,
  /\bghp_[a-z0-9]{8,}\b/i,
  /\bgithub_pat_[a-z0-9_]{8,}\b/i,
  /\bBearer\s+[a-z0-9._~+/=-]{8,}/i,
];
const ALLOWED_METHODS = { GET: true, POST: true, PUT: true, PATCH: true, DELETE: true, HEAD: true };

function includesSecret(value: unknown): boolean {
  if (typeof value === "string") return SECRET_PATTERNS.some((pattern) => pattern.test(value));
  if (Array.isArray(value)) return value.some(includesSecret);
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).some(includesSecret);
  return false;
}

function isPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (PRIVATE_HOSTS[lower]) return true;
  if (/^(?:10|127)\./.test(lower) || /^192\.168\./.test(lower) || /^169\.254\./.test(lower)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(lower)) return true;
  if (lower.includes(":")) {
    if (lower === "::" || lower === "::1") return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(lower) || /^fe[89ab][0-9a-f]:/i.test(lower)) return true;
  }
  return false;
}

export function parseToolManifest(raw: string | Record<string, unknown>): ApiSkillManifest {
  const parsed = typeof raw === "string" ? YAML.parse(raw) : raw;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiSkillValidationError("manifest_invalid", "tool.yaml must be an object");
  }
  const manifest = parsed as ApiSkillManifest;
  validateApiSkillManifest(manifest);
  return manifest;
}

export function validateApiSkillManifest(manifest: ApiSkillManifest): void {
  if (!manifest || manifest.schema_version !== 1) throw new ApiSkillValidationError("manifest_schema", "schema_version must be 1");
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(manifest.name)) throw new ApiSkillValidationError("manifest_name", "invalid skill name");
  if (typeof manifest.display_name !== "string" || !manifest.display_name.trim()) throw new ApiSkillValidationError("manifest_display_name", "display_name is required");
  if (includesSecret(manifest)) throw new ApiSkillValidationError("manifest_secret", "secret values must not be stored in tool.yaml");
  let base: URL;
  try {
    base = new URL(manifest.base_url);
  } catch {
    throw new ApiSkillValidationError("manifest_base_url", "invalid base_url");
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") throw new ApiSkillValidationError("manifest_base_url", "unsupported protocol");
  if (isPrivateHostname(base.hostname)) throw new ApiSkillValidationError("manifest_ssrf", "private hosts are not allowed");
  if (!Array.isArray(manifest.allowed_hosts) || manifest.allowed_hosts.length === 0) {
    throw new ApiSkillValidationError("manifest_allowed_hosts", "allowed_hosts is required");
  }
  const hosts = new Set(manifest.allowed_hosts.map((host) => String(host).toLowerCase()));
  if (!hosts.has(base.hostname.toLowerCase())) throw new ApiSkillValidationError("manifest_allowed_hosts", "base_url host must be in allowed_hosts");
  for (const host of hosts) {
    if (!/^[a-z0-9.-]+$/i.test(host) || isPrivateHostname(host)) throw new ApiSkillValidationError("manifest_allowed_hosts", `invalid allowed host: ${host}`);
  }
  if (manifest.auth) {
    if (manifest.auth.type !== "secret_ref") throw new ApiSkillValidationError("manifest_auth", "auth.type must be secret_ref");
    if (!/^secret:[A-Za-z0-9_.-]+$/.test(manifest.auth.secret_ref)) throw new ApiSkillValidationError("manifest_auth", "auth.secret_ref must use secret:NAME");
    if (manifest.auth.placement === "header" && !manifest.auth.header) throw new ApiSkillValidationError("manifest_auth", "header is required for header placement");
  }
  if (!["read_only", "mixed", "write"].includes(manifest.risk)) throw new ApiSkillValidationError("manifest_risk", "invalid risk");
  if (!Array.isArray(manifest.operations) || manifest.operations.length === 0) throw new ApiSkillValidationError("manifest_operations", "operations are required");
  if (manifest.operations.length > 100) throw new ApiSkillValidationError("manifest_operations", "too many operations");
  const ids = new Set<string>();
  for (const op of manifest.operations) {
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(op.id) || ids.has(op.id)) throw new ApiSkillValidationError("manifest_operation", `invalid or duplicate operation id: ${op.id}`);
    ids.add(op.id);
    if (!ALLOWED_METHODS[op.method as keyof typeof ALLOWED_METHODS]) throw new ApiSkillValidationError("manifest_operation", `invalid method: ${String(op.method)}`);
    if (typeof op.path !== "string" || !op.path.startsWith("/") || op.path.startsWith("//") || op.path.includes("..") || op.path.includes("?") || op.path.includes("#")) {
      throw new ApiSkillValidationError("manifest_operation", `invalid operation path: ${String(op.path)}`);
    }
    const writeMethod = op.method !== "GET" && op.method !== "HEAD";
    if (writeMethod && (op.risk !== "write" || op.requires_approval !== true)) {
      throw new ApiSkillValidationError("manifest_approval", "write operations require risk: write and requires_approval: true");
    }
    if (op.cache_ttl_sec !== undefined && (!Number.isFinite(op.cache_ttl_sec) || op.cache_ttl_sec < 0 || op.cache_ttl_sec > 3600)) {
      throw new ApiSkillValidationError("manifest_cache", "cache_ttl_sec must be 0..3600");
    }
  }
  const writeOps = manifest.operations.filter((op) => op.risk === "write" || (op.method !== "GET" && op.method !== "HEAD"));
  if (manifest.risk === "read_only" && writeOps.length > 0) throw new ApiSkillValidationError("manifest_risk", "read_only manifest contains non-read operations");
  if (manifest.risk === "write" && !manifest.operations.some((op) => op.risk === "write")) throw new ApiSkillValidationError("manifest_risk", "write manifest has no write operation");
}

export function toolManifestYaml(manifest: ApiSkillManifest): string {
  validateApiSkillManifest(manifest);
  return YAML.stringify(manifest);
}

function normalizePathname(pathname: string): { path: string; params: string[] } {
  const params: string[] = [];
  const segments = pathname.split("/").map((segment) => {
    if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(segment) || /^\d+$/.test(segment)) {
      const name = `id${params.length ? params.length + 1 : ""}`;
      if (!params.includes(name)) params.push(name);
      return `{${name}}`;
    }
    return segment;
  });
  return { path: segments.join("/") || "/", params };
}

function commonBasePath(paths: string[]): string {
  if (paths.length === 0) return "";
  const dirs = paths.map((path) => path.split("/").filter(Boolean).slice(0, -1));
  const first = dirs[0]!;
  let length = first.length;
  for (const candidate of dirs.slice(1)) {
    let shared = 0;
    while (shared < length && shared < candidate.length && candidate[shared] === first[shared]) shared += 1;
    length = shared;
  }
  return length === 0 ? "" : `/${first.slice(0, length).join("/")}`;
}

function stripBasePath(path: string, basePath: string): string {
  if (!basePath) return path;
  if (path === basePath) return "/";
  if (path.startsWith(`${basePath}/`)) return path.slice(basePath.length) || "/";
  return path;
}

function operationId(method: string, path: string): string {
  const parts = path.split("/").filter(Boolean).map((part) => part.replace(/^\{|\}$/g, "").replace(/[^a-z0-9]+/gi, "_").toLowerCase());
  const tail = parts.slice(-2).join("_") || "root";
  const prefix = method === "GET" ? "get" : method === "POST" ? "create" : method.toLowerCase();
  const base = `${prefix}_${tail}`.replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 60);
  return /^[a-z]/.test(base) ? base : `op_${base}`;
}

function inferSchema(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return { type: "null" };
  if (Array.isArray(value)) return { type: "array", items: value.length ? inferSchema(value[0]) : {} };
  if (typeof value === "object") {
    const properties: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 80)) properties[key] = inferSchema(child);
    return { type: "object", properties };
  }
  if (typeof value === "number") return { type: "number" };
  if (typeof value === "boolean") return { type: "boolean" };
  return { type: "string" };
}

/** Sanitize a captured HTTP call before keeping it for skill generation. */
export function sanitizeCapturedCall(input: CapturedApiCall): CapturedApiCall {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.requestHeaders ?? {})) {
    const lower = key.toLowerCase();
    if (lower === "authorization" || lower === "cookie" || lower === "proxy-authorization" || lower.includes("token") || lower.includes("secret") || lower.includes("key")) continue;
    if (["content-type", "accept", "user-agent"].includes(lower)) headers[key] = String(value).slice(0, 200);
  }
  const scrub = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value
        .replace(/\bBearer\s+[a-z0-9._~+/=-]+/gi, "Bearer <REDACTED>")
        .replace(/\b(sk|ghp|github_pat)_[a-z0-9_-]{8,}/gi, "<REDACTED>")
        .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)([^\s"&]+)/gi, "$1<REDACTED>")
        .slice(0, 16_000);
    }
    if (Array.isArray(value)) return value.slice(0, 200).map(scrub);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 200)) {
        if (/token|secret|password|authorization|api[-_]?key/i.test(key)) out[key] = "<REDACTED>";
        else out[key] = scrub(child);
      }
      return out;
    }
    return value;
  };
  let scrubbedUrl = input.url;
  try {
    const parsed = new URL(input.url);
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (/token|secret|key|password|auth/i.test(key)) parsed.searchParams.set(key, "<REDACTED>");
    }
    scrubbedUrl = parsed.toString();
  } catch {
    // Keep original URL for later validation diagnostics.
  }
  const parseLoose = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        return JSON.parse(trimmed) as unknown;
      } catch {
        return value;
      }
    }
    return value;
  };
  return {
    method: input.method.toUpperCase(),
    url: scrubbedUrl,
    status: input.status,
    requestHeaders: headers,
    ...(input.requestBody !== undefined ? { requestBody: scrub(parseLoose(input.requestBody)) } : {}),
    ...(input.responseBody !== undefined ? { responseBody: scrub(parseLoose(input.responseBody)) } : {}),
    ...(input.responseContentType ? { responseContentType: input.responseContentType } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    capturedAt: input.capturedAt ?? new Date().toISOString(),
  };
}

export interface GenerateApiSkillInput {
  name?: string;
  displayName?: string;
  secretRef?: string;
  calls: CapturedApiCall[];
  version?: string;
  now?: () => Date;
}

export function generateApiSkillPackage(input: GenerateApiSkillInput): ApiSkillPackage {
  const calls = input.calls
    .map(sanitizeCapturedCall)
    .filter((call) => call.status >= 200 && call.status < 300);
  if (calls.length === 0) throw new ApiSkillValidationError("no_successful_calls", "at least one successful captured call is required");
  const parsedUrls = calls.map((call) => {
    try {
      const url = new URL(call.url);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("unsupported protocol");
      return { call, url };
    } catch {
      throw new ApiSkillValidationError("invalid_call_url", `invalid URL in captured call: ${call.url}`);
    }
  });
  const origin = parsedUrls[0]!.url.origin;
  if (parsedUrls.some((entry) => entry.url.origin !== origin)) throw new ApiSkillValidationError("multiple_origins", "captured calls must share one origin");
  // CLI-07: общий префикс пути — в base_url, пути операций — относительно него.
  const basePath = commonBasePath(parsedUrls.map((entry) => entry.url.pathname));
  const baseUrl = `${origin}${basePath}`;
  const base = new URL(baseUrl);
  const hosts = [...new Set(parsedUrls.map((entry) => entry.url.hostname.toLowerCase()))];
  const displayName = input.displayName?.trim() || base.hostname;
  const defaultName = displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "api-skill";
  const skillName = input.name?.trim() || defaultName;
  const secretRef = input.secretRef?.trim() || `secret:API_${base.hostname.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_TOKEN`;
  const operations = new Map<string, ApiSkillOperation>();
  const tests: ApiSkillTestCase[] = [];
  const warnings: string[] = [];
  for (const { call, url } of parsedUrls) {
    const method = call.method.toUpperCase();
    if (!ALLOWED_METHODS[method as keyof typeof ALLOWED_METHODS]) {
      warnings.push(`skipped unsupported method ${method}`);
      continue;
    }
    const normalized = normalizePathname(url.pathname);
    const query: Record<string, unknown> = {};
    for (const [key, value] of url.searchParams.entries()) {
      if (value === "<REDACTED>") continue;
      query[key] = value;
    }
    const body = call.requestBody && typeof call.requestBody === "object" && !Array.isArray(call.requestBody) ? call.requestBody : undefined;
    const inputSchema = inferSchema({ ...query, ...(body ?? {}) });
    if (normalized.params.length > 0) {
      const properties = inputSchema.properties && typeof inputSchema.properties === "object" ? inputSchema.properties as Record<string, unknown> : {};
      for (const param of normalized.params) properties[param] = { type: "string" };
      inputSchema.properties = properties;
    }
    const responseSchema = call.responseBody !== undefined ? inferSchema(call.responseBody) : undefined;
    const relativePath = stripBasePath(normalized.path, basePath);
    let id = operationId(method, normalized.path);
    if (operations.has(id)) {
      const existing = operations.get(id)!;
      if (existing.method !== method || existing.path !== relativePath) id = `${id}_${operations.size + 1}`;
    }
    const write = method !== "GET" && method !== "HEAD";
    const existing = operations.get(id);
    if (!existing) {
      operations.set(id, {
        id,
        method: method as ApiSkillOperation["method"],
        path: relativePath,
        summary: `${method} ${normalized.path}`,
        input_schema: inputSchema,
        ...(responseSchema ? { output_schema: responseSchema } : {}),
        risk: write ? "write" : "read_only",
        ...(write ? { requires_approval: true } : {}),
        ...(!write ? { cache_ttl_sec: 0 } : {}),
        ...(write ? { idempotency_key: "required" as const } : {}),
      });
    }
    tests.push({
      operationId: id,
      name: `captured_${tests.length + 1}_${method.toLowerCase()}`,
      request: {
        method,
        url: `${origin}${normalized.path}`,
        ...(Object.keys(query).length ? { query } : {}),
        ...(body ? { json: body } : {}),
      },
      expected: {
        status: call.status,
        ...(call.responseContentType ? { contentType: call.responseContentType } : {}),
      },
    });
  }
  const ops = [...operations.values()];
  if (ops.length === 0) throw new ApiSkillValidationError("no_operations", "no supported operations in captured calls");
  const risk: ApiSkillRisk = ops.some((op) => op.risk === "write") ? (ops.some((op) => op.risk === "read_only") ? "mixed" : "write") : "read_only";
  const manifest: ApiSkillManifest = {
    schema_version: 1,
    name: skillName,
    display_name: displayName,
    description: `Auto-generated API skill for ${displayName} with ${ops.length} operations`,
    base_url: baseUrl,
    auth: { type: "secret_ref", secret_ref: secretRef, placement: "bearer" },
    allowed_hosts: hosts,
    risk,
    operations: ops,
  };
  validateApiSkillManifest(manifest);
  const version = input.version ?? "0.1.0";
  const skillMd = [
    "---",
    `name: ${manifest.name}`,
    `description: ${manifest.description}`,
    `version: ${version}`,
    "autoCreated: true",
    "tags: [api, auto-generated]",
    "allowed-tools: [http_request]",
    "---",
    "",
    `# ${manifest.display_name}`,
    "",
    manifest.description,
    "",
    `Base URL: ${manifest.base_url}`,
    `Auth: ${manifest.auth?.secret_ref ?? "none"}`,
    "",
    "## Operations",
    "",
    ...ops.map((op) => `- \`${op.id}\`: ${op.method} ${op.path}${op.risk === "write" ? " (requires approval)" : ""}`),
    "",
    "## Usage",
    "",
    "Use the saved operation through the API skill executor. Never invent endpoints not listed in tool.yaml.",
    "Write operations require approval. Secrets are referenced as secret:NAME and are never stored in this skill.",
    "If an operation fails due to API changes, propose an updated skill instead of bypassing it.",
    "",
  ].join("\n");
  const files: Record<string, string> = {
    "SKILL.md": skillMd,
    "tool.yaml": toolManifestYaml(manifest),
    "tests/cases.json": JSON.stringify({ version, cases: tests }, null, 2),
    "CHANGELOG.md": `# Changelog\n\n## ${version}\n- Generated from ${calls.length} captured API calls.\n`,
  };
  return { manifest, files, tests, warnings };
}

export function readApiSkillPackageFromDir(dir: string): { manifest: ApiSkillManifest; files: Record<string, string> } | null {
  const toolPath = path.join(dir, "tool.yaml");
  if (!fs.existsSync(toolPath)) return null;
  const manifest = parseToolManifest(fs.readFileSync(toolPath, "utf8"));
  const files: Record<string, string> = {};
  for (const relative of ["SKILL.md", "tool.yaml", "tests/cases.json", "CHANGELOG.md"]) {
    const full = path.join(dir, relative);
    if (fs.existsSync(full)) files[relative] = fs.readFileSync(full, "utf8");
  }
  return { manifest, files };
}

export function writeApiSkillPackage(root: string, skillName: string, files: Record<string, string>): string {
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(skillName)) throw new ApiSkillValidationError("manifest_name", "invalid skill name");
  const allowed = new Set(["SKILL.md", "tool.yaml", "tests/cases.json", "CHANGELOG.md"]);
  const target = path.resolve(root, skillName);
  const rootResolved = path.resolve(root);
  if (!target.startsWith(`${rootResolved}${path.sep}`)) throw new ApiSkillValidationError("path_escape", "skill path escapes root");
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    for (const [relative, content] of Object.entries(files)) {
      if (!allowed.has(relative)) throw new ApiSkillValidationError("invalid_file", `unsupported skill file: ${relative}`);
      if (typeof content !== "string" || content.length > 512_000) throw new ApiSkillValidationError("invalid_file", `file too large: ${relative}`);
      const dest = path.resolve(tmp, relative);
      if (!dest.startsWith(`${path.resolve(tmp)}${path.sep}`)) throw new ApiSkillValidationError("path_escape", "file escapes package");
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, "utf8");
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(tmp, target);
    return target;
  } catch (error) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
}

export function buildOperationRequest(manifest: ApiSkillManifest, operationId: string, input: Record<string, unknown> = {}): {
  url: string;
  method: string;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean>;
  json?: unknown;
  auth?: ApiSkillAuth;
  operation: ApiSkillOperation;
} {
  validateApiSkillManifest(manifest);
  const operation = manifest.operations.find((op) => op.id === operationId);
  if (!operation) throw new ApiSkillValidationError("operation_not_found", `unknown operation: ${operationId}`);
  const used = new Set<string>();
  const pathWithValues = operation.path.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, name: string) => {
    const value = input[name];
    if (value === undefined || value === null || String(value).trim() === "") throw new ApiSkillValidationError("missing_input", `missing path parameter: ${name}`);
    used.add(name);
    return encodeURIComponent(String(value));
  });
  const url = new URL(`${manifest.base_url.replace(/\/+$/u, "")}${pathWithValues.startsWith("/") ? pathWithValues : `/${pathWithValues}`}`);
  const query: Record<string, string | number | boolean> = {};
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (used.has(key) || value === undefined) continue;
    if (operation.method === "GET" || operation.method === "HEAD") {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") query[key] = value;
      else query[key] = JSON.stringify(value);
    } else {
      body[key] = value;
    }
  }
  if (operation.method === "GET" || operation.method === "HEAD") {
    return { url: url.toString(), method: operation.method, ...(Object.keys(query).length ? { query } : {}), ...(manifest.auth ? { auth: manifest.auth } : {}), operation };
  }
  return {
    url: url.toString(),
    method: operation.method,
    ...(manifest.auth ? { auth: manifest.auth } : {}),
    ...(Object.keys(body).length ? { json: body } : {}),
    operation,
  };
}

export function classifyApiFailure(status: number | undefined, body: unknown): "auth" | "not_found" | "validation" | "server" | "schema" | "unknown" {
  if (status === 401 || status === 403) return "auth";
  if (status === 404 || status === 410) return "not_found";
  if (status === 400 || status === 409 || status === 422) return "validation";
  if (status !== undefined && status >= 500) return "server";
  if (typeof body === "string" && /schema|unexpected|missing field|required/i.test(body)) return "schema";
  return "unknown";
}

export function suggestUpdateProposal(manifest: ApiSkillManifest, calls: CapturedApiCall[], input: GenerateApiSkillInput = { calls }): { manifest: ApiSkillManifest; files: Record<string, string>; tests: ApiSkillTestCase[]; reason: string; changed: boolean; version: string } {
  const generated = generateApiSkillPackage({ ...input, name: manifest.name, displayName: manifest.display_name, secretRef: manifest.auth?.secret_ref });
  const nextVersion = bumpPatch(manifest.operations.length ? input.version ?? "0.1.0" : "0.1.0");
  const nextManifest: ApiSkillManifest = {
    ...generated.manifest,
    name: manifest.name,
    display_name: manifest.display_name,
    description: manifest.description || generated.manifest.description,
    operations: generated.manifest.operations,
  };
  const before = new Map(manifest.operations.map((op) => [op.id, JSON.stringify(op)]));
  const after = new Map(nextManifest.operations.map((op) => [op.id, JSON.stringify(op)]));
  const changed = before.size !== after.size || [...after.entries()].some(([id, value]) => before.get(id) !== value) || [...before.keys()].some((id) => !after.has(id));
  if (!changed) return { manifest, files: generated.files, tests: generated.tests, reason: "no_manifest_changes_detected", changed: false, version: "0.1.0" };
  const files = {
    ...generated.files,
    "SKILL.md": generated.files["SKILL.md"]!.replace(/version: .*/u, `version: ${nextVersion}`).replace(/^description: .*/mu, `description: ${nextManifest.description ?? generated.manifest.description ?? ""}`),
    "tool.yaml": toolManifestYaml(nextManifest),
    "CHANGELOG.md": `${generated.files["CHANGELOG.md"]}\n## ${nextVersion}\n- Updated from ${calls.length} new captured API calls.\n`,
  };
  return { manifest: nextManifest, files, tests: generated.tests, reason: "captured_api_calls_changed_manifest", changed: true, version: nextVersion };
}

function bumpPatch(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return "0.1.0";
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export interface ApiSkillExecutorDeps {
  request: (input: { url: string; method: string; headers?: Record<string, string>; query?: Record<string, string | number | boolean>; json?: unknown; auth?: ApiSkillAuth; timeoutMs?: number; maxBytes?: number; responseFormat?: "auto" | "text" | "json" }) => Promise<{ status: number; statusText?: string; headers?: Record<string, string>; body: string; durationMs: number; ok?: boolean }>;
  cache?: Map<string, { expiresAt: number; result: ApiSkillRunResult }>;
  /** Пространство кэша (например `tenantId:userId`): ответы разных пользователей не смешиваются. */
  cacheScope: string;
  now?: () => number;
}

export async function executeApiSkillOperation(manifest: ApiSkillManifest, operationId: string, input: Record<string, unknown>, deps: ApiSkillExecutorDeps): Promise<ApiSkillRunResult> {
  const started = (deps.now ?? Date.now)();
  const cacheScope = typeof deps.cacheScope === "string" ? deps.cacheScope.trim() : "";
  if (!cacheScope) throw new Error("cacheScope is required for executeApiSkillOperation");
  const built = buildOperationRequest(manifest, operationId, input);
  const op = built.operation;
  const cacheKey = `${cacheScope}::${manifest.name}:${manifest.base_url}:${operationId}:${JSON.stringify(input)}`;
  if (op.risk !== "write" && op.cache_ttl_sec && op.cache_ttl_sec > 0 && deps.cache) {
    const cached = deps.cache.get(cacheKey);
    if (cached && cached.expiresAt > started) return { ...cached.result, cached: true };
  }
  try {
    const response = await deps.request({
      url: built.url,
      method: built.method,
      ...(built.headers ? { headers: built.headers } : {}),
      ...(built.query ? { query: built.query } : {}),
      ...(built.json !== undefined ? { json: built.json } : {}),
      ...(built.auth ? { auth: built.auth } : {}),
      timeoutMs: 15_000,
      maxBytes: 256_000,
      responseFormat: "auto",
    });
    const parsedBody = (() => {
      try {
        return JSON.parse(response.body) as unknown;
      } catch {
        return response.body;
      }
    })();
    const ok = response.status >= 200 && response.status < 300;
    const schemaMismatch = ok && op.output_schema ? !matchesSchemaType(op.output_schema, parsedBody) : false;
    const result: ApiSkillRunResult = {
      ok: ok && !schemaMismatch,
      status: response.status,
      body: parsedBody,
      ...(ok && !schemaMismatch ? {} : { error: schemaMismatch ? "schema" : classifyApiFailure(response.status, response.body), errorCode: schemaMismatch ? "schema_mismatch" : `http_${response.status}` }),
      durationMs: Math.max(0, Math.round((deps.now ?? Date.now)() - started)),
    };
    if (ok && op.risk !== "write" && op.cache_ttl_sec && op.cache_ttl_sec > 0 && deps.cache) {
      deps.cache.set(cacheKey, { expiresAt: started + op.cache_ttl_sec * 1000, result });
    }
    return result;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "request_failed",
      errorCode: "request_failed",
      durationMs: Math.max(0, Math.round((deps.now ?? Date.now)() - started)),
    };
  }
}

function matchesSchemaType(schema: Record<string, unknown>, value: unknown): boolean {
  const type = schema.type;
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value) && (schema.items && typeof schema.items === "object" ? value.every((item) => matchesSchemaType(schema.items as Record<string, unknown>, item)) : true);
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const properties = schema.properties && typeof schema.properties === "object" ? schema.properties as Record<string, Record<string, unknown>> : {};
    return Object.entries(properties).every(([key, child]) => !(key in (value as Record<string, unknown>)) || matchesSchemaType(child, (value as Record<string, unknown>)[key]));
  }
  if (type === "number") return typeof value === "number";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "string") return typeof value === "string";
  return true;
}

export function scoreApiSkill(query: string, manifest: ApiSkillManifest): number {
  const q = query.toLowerCase().split(/[^a-zа-яё0-9_]+/i).filter((word) => word.length >= 3);
  if (q.length === 0) return 0;
  const haystack = `${manifest.name} ${manifest.display_name} ${manifest.description ?? ""} ${manifest.operations.map((op) => `${op.id} ${op.summary ?? ""} ${op.path}`).join(" ")}`.toLowerCase();
  return q.reduce((score, word) => score + (haystack.includes(word) ? 1 : 0), 0);
}
