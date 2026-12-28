import type { SkillOperationV2 } from "../contracts.js";

export interface OpenApiConversionInput {
  spec: unknown;
  baseUrl?: string;
  name?: string;
  displayName?: string;
  secretRef?: string;
  allowedHosts?: string[];
}

export interface OpenApiConversionResult {
  baseUrl: string;
  name: string;
  displayName: string;
  secretRef?: string;
  allowedHosts: string[];
  operations: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }>;
  warnings: string[];
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "openapi-skill";
}

function operationIdFrom(method: string, path: string, explicit?: unknown): string {
  if (typeof explicit === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(explicit)) return explicit;
  const parts = path.split("/").filter(Boolean).map((part) => part.replace(/^\{|\}$/g, "").replace(/[^a-z0-9]+/gi, "_").toLowerCase());
  const base = `${method}_${parts.slice(-2).join("_") || "root"}`.replace(/_+/g, "_").replace(/^_|_$/g, "").toLowerCase();
  return /^[a-z]/.test(base) ? base.slice(0, 60) : `op_${base}`.slice(0, 60);
}

function deref(spec: Record<string, unknown>, value: unknown, depth = 0): unknown {
  if (depth > 6 || !value || typeof value !== "object" || Array.isArray(value)) return value;
  const node = value as Record<string, unknown>;
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
    let current: unknown = spec;
    for (const segment of node.$ref.slice(2).split("/")) {
      if (current && typeof current === "object" && !Array.isArray(current)) current = (current as Record<string, unknown>)[segment.replace(/~1/g, "/").replace(/~0/g, "~")];
      else return value;
    }
    return deref(spec, current, depth + 1);
  }
  return value;
}

function normalizeSchema(schema: unknown, depth = 0): Record<string, unknown> {
  if (depth > 8 || !schema || typeof schema !== "object" || Array.isArray(schema)) return {};
  const node = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof node.type === "string") out.type = node.type;
  if (Array.isArray(node.enum)) out.enum = node.enum.slice(0, 50);
  if (Array.isArray(node.required)) out.required = node.required.filter((key): key is string => typeof key === "string");
  if (node.type === "array" && node.items) out.items = normalizeSchema(node.items, depth + 1);
  const properties = node.properties ?? (node.allOf ? undefined : undefined);
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    const propsOut: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(properties as Record<string, unknown>).slice(0, 100)) {
      propsOut[key] = normalizeSchema(child, depth + 1);
    }
    out.properties = propsOut;
  }
  if (Array.isArray(node.allOf)) {
    const merged: Record<string, unknown> = {};
    const required = new Set<string>();
    for (const part of node.allOf) {
      const normalized = normalizeSchema(part, depth + 1);
      if (normalized.properties && typeof normalized.properties === "object") Object.assign(merged, normalized.properties as Record<string, unknown>);
      if (Array.isArray(normalized.required)) for (const key of normalized.required) required.add(String(key));
    }
    if (Object.keys(merged).length > 0) {
      out.type = "object";
      out.properties = merged;
      if (required.size > 0) out.required = [...required];
    }
  }
  if (node.additionalProperties === false) out.additionalProperties = false;
  return out;
}

function jsonSchemaFromResponse(spec: Record<string, unknown>, responses: unknown): Record<string, unknown> {
  if (!responses || typeof responses !== "object" || Array.isArray(responses)) return {};
  const entries = Object.entries(responses as Record<string, unknown>);
  const success = entries.find(([code]) => /^2\d\d$/.test(code)) ?? entries.find(([code]) => code === "default");
  if (!success) return {};
  const response = deref(spec, success[1]) as Record<string, unknown> | null;
  if (!response || typeof response !== "object") return {};
  const content = response.content as Record<string, unknown> | undefined;
  if (content && typeof content === "object") {
    const json = (content["application/json"] ?? Object.values(content)[0]) as Record<string, unknown> | undefined;
    const schema = json?.schema;
    if (schema) {
      const normalized = normalizeSchema(deref(spec, schema));
      return normalized.type ? normalized : {};
    }
  }
  if (response.schema) {
    const normalized = normalizeSchema(deref(spec, response.schema));
    return normalized.type ? normalized : {};
  }
  return {};
}

export function convertOpenApiToSkill(input: OpenApiConversionInput): OpenApiConversionResult {
  const warnings: string[] = [];
  const spec = input.spec as Record<string, unknown>;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new Error("openapi_invalid_spec");
  const isSwagger2 = typeof spec.swagger === "string";
  const isOpenApi3 = typeof spec.openapi === "string";
  if (!isSwagger2 && !isOpenApi3) throw new Error("openapi_unsupported_version");

  let baseUrl = input.baseUrl?.trim() ?? "";
  if (!baseUrl && Array.isArray(spec.servers) && spec.servers[0] && typeof spec.servers[0] === "object") {
    const server = spec.servers[0] as Record<string, unknown>;
    if (typeof server.url === "string") baseUrl = server.url;
  }
  if (!baseUrl && isSwagger2) {
    const host = typeof spec.host === "string" ? spec.host : "";
    const basePath = typeof spec.basePath === "string" ? spec.basePath : "";
    const schemes = Array.isArray(spec.schemes) ? spec.schemes : [];
    const scheme = typeof schemes[0] === "string" ? schemes[0] : "https";
    if (host) baseUrl = `${scheme}://${host}${basePath}`;
  }
  if (!baseUrl) throw new Error("openapi_base_url_required");
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error("openapi_invalid_base_url");
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") throw new Error("openapi_invalid_base_url");
  baseUrl = base.origin + (base.pathname === "/" ? "" : base.pathname.replace(/\/+$/, ""));

  const info = spec.info && typeof spec.info === "object" && !Array.isArray(spec.info) ? (spec.info as Record<string, unknown>) : {};
  const displayName = input.displayName?.trim() || (typeof info.title === "string" && info.title.trim() ? info.title.trim() : base.hostname);
  const name = input.name?.trim() || slug(displayName);
  const paths = spec.paths && typeof spec.paths === "object" && !Array.isArray(spec.paths) ? (spec.paths as Record<string, unknown>) : {};
  const operations: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }> = [];
  const seenIds = new Set<string>();
  for (const [rawPath, pathItemRaw] of Object.entries(paths)) {
    if (!rawPath.startsWith("/")) continue;
    const pathItem = deref(spec, pathItemRaw) as Record<string, unknown> | null;
    if (!pathItem || typeof pathItem !== "object") continue;
    const pathLevelParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const) {
      const opRaw = pathItem[method.toLowerCase()] ?? pathItem[method] ?? (method === "HEAD" ? pathItem.head : undefined);
      if (!opRaw || typeof opRaw !== "object" || Array.isArray(opRaw)) continue;
      const op = opRaw as Record<string, unknown>;
      const write = method !== "GET" && method !== "HEAD";
      if (write && op["x-griha-read-only"] === true) continue;
      const pathTemplate = rawPath.includes("?") || rawPath.includes("#") || rawPath.includes("..") ? rawPath.split(/[?#]/)[0] : rawPath;
      const id = operationIdFrom(method.toLowerCase(), pathTemplate, op.operationId);
      let uniqueId = id;
      let suffix = 2;
      while (seenIds.has(uniqueId)) uniqueId = `${id}_${suffix++}`;
      seenIds.add(uniqueId);
      const params = [...pathLevelParams, ...(Array.isArray(op.parameters) ? op.parameters : [])].map((param) => deref(spec, param)).filter((param): param is Record<string, unknown> => Boolean(param) && typeof param === "object" && !Array.isArray(param));
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const param of params) {
        if (typeof param.name !== "string") continue;
        if (param.in === "header") continue;
        const schema = param.schema ? normalizeSchema(deref(spec, param.schema)) : normalizeSchema(param);
        properties[param.name] = Object.keys(schema).length > 0 ? schema : { type: "string" };
        if (param.required === true) required.push(param.name);
      }
      let bodySchema: Record<string, unknown> | undefined;
      if (op.requestBody) {
        const requestBody = deref(spec, op.requestBody) as Record<string, unknown> | null;
        const content = requestBody?.content as Record<string, unknown> | undefined;
        const json = content && typeof content === "object" ? (content["application/json"] ?? Object.values(content)[0]) as Record<string, unknown> | undefined : undefined;
        const schema = json?.schema ?? requestBody?.schema;
        if (schema) bodySchema = normalizeSchema(deref(spec, schema));
      }
      if (bodySchema && bodySchema.type === "object" && bodySchema.properties && typeof bodySchema.properties === "object") {
        Object.assign(properties, bodySchema.properties as Record<string, unknown>);
        if (Array.isArray(bodySchema.required)) for (const key of bodySchema.required) required.push(String(key));
      }
      const inputSchema: Record<string, unknown> = { type: "object", properties, ...(required.length ? { required: [...new Set(required)] } : {}), additionalProperties: true };
      const outputSchema = jsonSchemaFromResponse(spec, op.responses);
      operations.push({
        id: uniqueId,
        method,
        path: pathTemplate,
        ...(typeof op.summary === "string" ? { summary: op.summary } : typeof op.description === "string" ? { summary: op.description.slice(0, 200) } : {}),
        input_schema: inputSchema,
        output_schema: outputSchema,
        risk: write ? "write" : "read_only",
        requires_approval: write,
        ...(write ? { idempotency_key: "required" as const } : {}),
        replay_policy: "replay",
      });
    }
  }
  if (operations.length === 0) throw new Error("openapi_no_operations");
  if (operations.length > 100) {
    warnings.push(`truncated operations from ${operations.length} to 100`);
    operations.length = 100;
  }
  const secretRef = input.secretRef?.trim() || `secret:API_${base.hostname.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_TOKEN`;
  return {
    baseUrl,
    name,
    displayName,
    secretRef,
    allowedHosts: input.allowedHosts?.length ? input.allowedHosts.map((host) => host.toLowerCase()) : [base.hostname.toLowerCase()],
    operations,
    warnings,
  };
}
