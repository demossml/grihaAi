import type { SkillOperationV2 } from "../contracts.js";
import type { ApiSkillManifest } from "../api-skills.js";

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  input_schema?: Record<string, unknown>;
  risk?: "read_only" | "write";
}

export interface McpConversionInput {
  tools: McpToolDescriptor[];
  baseUrl: string;
  pathPrefix?: string;
  name?: string;
  displayName?: string;
  secretRef?: string;
  allowedHosts?: string[];
}

export interface McpConversionResult {
  baseUrl: string;
  name: string;
  displayName: string;
  secretRef?: string;
  allowedHosts: string[];
  operations: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }>;
  warnings: string[];
}

const READ_HINT = /^(?:get|list|read|search|find|show|describe|fetch|status|query|lookup|count|summarize)/i;

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "mcp-skill";
}

export function convertMcpToolsToSkill(input: McpConversionInput): McpConversionResult {
  const warnings: string[] = [];
  if (!Array.isArray(input.tools) || input.tools.length === 0) throw new Error("mcp_no_tools");
  let base: URL;
  try {
    base = new URL(input.baseUrl);
  } catch {
    throw new Error("mcp_invalid_base_url");
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") throw new Error("mcp_invalid_base_url");
  const prefix = (input.pathPrefix ?? "/tools").replace(/\/+$/, "");
  const displayName = input.displayName?.trim() || base.hostname;
  const name = input.name?.trim() || slug(displayName);
  const operations: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }> = [];
  const used = new Set<string>();
  for (const tool of input.tools.slice(0, 100)) {
    if (!tool || typeof tool.name !== "string" || !tool.name.trim()) continue;
    const rawName = tool.name.trim();
    let id = rawName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!id || !/^[a-z]/.test(id)) id = `tool_${id || "mcp"}`;
    id = id.slice(0, 60);
    let unique = id;
    let suffix = 2;
    while (used.has(unique)) unique = `${id}_${suffix++}`;
    used.add(unique);
    const readHint = tool.risk === "read_only" || (tool.risk !== "write" && READ_HINT.test(rawName));
    const schema = tool.inputSchema ?? tool.input_schema ?? {};
    const inputSchema: Record<string, unknown> = schema && typeof schema === "object" && !Array.isArray(schema)
      ? { type: "object", ...(schema as Record<string, unknown>) }
      : { type: "object", additionalProperties: true };
    const write = !readHint;
    operations.push({
      id: unique,
      // Read-hinted tools use GET (query params); write/unclassified tools use POST and require approval.
      method: write ? "POST" : "GET",
      path: `${prefix}/${encodeURIComponent(rawName)}`,
      ...(tool.description ? { summary: tool.description.slice(0, 240) } : {}),
      input_schema: inputSchema,
      output_schema: {},
      risk: write ? "write" : "read_only",
      requires_approval: write,
      ...(write ? { idempotency_key: "required" as const } : {}),
      replay_policy: "replay",
    });
  }
  if (operations.length === 0) throw new Error("mcp_no_tools");
  const secretRef = input.secretRef?.trim() || `secret:API_${base.hostname.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_TOKEN`;
  return {
    baseUrl: `${base.origin}${base.pathname === "/" ? "" : base.pathname.replace(/\/+$/, "")}`,
    name,
    displayName,
    secretRef,
    allowedHosts: input.allowedHosts?.length ? input.allowedHosts.map((host) => host.toLowerCase()) : [base.hostname.toLowerCase()],
    operations,
    warnings,
  };
}

/** Import an existing v1 api-skill manifest into v2 operations. */
export function importApiSkillManifestToV2(manifest: ApiSkillManifest): {
  baseUrl: string;
  name: string;
  displayName: string;
  secretRef?: string;
  allowedHosts: string[];
  operations: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }>;
} {
  const operations = manifest.operations.map((op) => {
    const write = op.method !== "GET" && op.method !== "HEAD";
    return {
      id: op.id,
      method: op.method as SkillOperationV2["method"],
      path: op.path,
      ...(op.summary ? { summary: op.summary } : {}),
      input_schema: op.input_schema ?? { type: "object", additionalProperties: true },
      output_schema: op.output_schema ?? {},
      risk: op.risk ?? (write ? "write" : "read_only"),
      requires_approval: write || op.requires_approval === true,
      ...(write ? { idempotency_key: op.idempotency_key ?? "required" as const } : {}),
      ...(op.cache_ttl_sec !== undefined ? { cache_ttl_sec: op.cache_ttl_sec } : {}),
      replay_policy: "replay" as const,
    };
  });
  return {
    baseUrl: manifest.base_url,
    name: manifest.name,
    displayName: manifest.display_name,
    ...(manifest.auth?.secret_ref ? { secretRef: manifest.auth.secret_ref } : {}),
    allowedHosts: manifest.allowed_hosts,
    operations,
  };
}

/** Built-in 6.7 Coffee connector definition (migration path to the universal skill layer). */
export function buildCoffee67SkillInput(input: { baseUrl?: string; secretRef?: string } = {}): {
  baseUrl: string;
  name: string;
  displayName: string;
  secretRef?: string;
  allowedHosts: string[];
  operations: Array<Partial<SkillOperationV2> & { id: string; method: SkillOperationV2["method"]; path: string }>;
} {
  const baseUrl = (input.baseUrl?.trim() || "https://app.67coffee.ru/api/agent/v1").replace(/\/+$/, "");
  const base = new URL(baseUrl);
  const host = base.hostname.toLowerCase();
  const q = (props: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({
    type: "object",
    properties: props,
    ...(required.length ? { required } : {}),
    additionalProperties: true,
  });
  return {
    baseUrl,
    name: "coffee67",
    displayName: "6.7 Coffee",
    secretRef: input.secretRef ?? "secret:API_APP_67COFFEE_RU",
    allowedHosts: [host],
    operations: [
      { id: "me", method: "GET", path: "/me", summary: "Текущий пользователь/статус токена", input_schema: q({}), output_schema: {}, risk: "read_only", requires_approval: false },
      { id: "stores", method: "GET", path: "/stores", summary: "Точки, доступные токену", input_schema: q({}), output_schema: {}, risk: "read_only", requires_approval: false },
      {
        id: "sales_sellers",
        method: "GET",
        path: "/sales/sellers",
        summary: "Продажи по продавцам",
        input_schema: q({ storeUuid: { type: "string" }, month: { type: "string" } }, ["storeUuid"]),
        output_schema: {},
        risk: "read_only",
        requires_approval: false,
      },
      {
        id: "timesheet_periods",
        method: "GET",
        path: "/timesheet/periods",
        summary: "Периоды табеля",
        input_schema: q({ storeUuid: { type: "string" }, year: { type: "number" } }, ["storeUuid"]),
        output_schema: {},
        risk: "read_only",
        requires_approval: false,
      },
      {
        id: "timesheet",
        method: "GET",
        path: "/timesheet",
        summary: "Табель за месяц/день",
        input_schema: q({ storeUuid: { type: "string" }, month: { type: "string" }, day: { type: "string" }, staffId: { type: "number" } }, ["storeUuid"]),
        output_schema: {},
        risk: "read_only",
        requires_approval: false,
      },
    ],
  };
}
