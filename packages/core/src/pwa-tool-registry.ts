import {
  TOOL_CATALOG,
  getToolCatalogEntry,
  toToolDefinition,
  type ToolCatalogEntry,
} from "@griha/tool-catalog";
import {
  ToolRegistry,
  type ToolDefinitionLike,
  type ToolMeta,
} from "./tool-registry.js";

/**
 * Compatibility view derived from the single tool catalog. New code should use
 * `createToolRegistryFromCatalog` / `TOOL_CATALOG` instead of maintaining a
 * second metadata table by hand.
 */
export const PWA_TOOL_META: Record<string, ToolMeta> = Object.fromEntries(
  TOOL_CATALOG.filter((entry) => entry.channels.includes("pwa")).map((entry) => [
    entry.name,
    { risk: entry.risk, write: entry.write } satisfies ToolMeta,
  ]),
);

function metaResolverFor(name: string): ((args: Record<string, unknown>) => ToolMeta) | undefined {
  if (name === "http_request") {
    return (args) => {
      const method = typeof args.method === "string" ? args.method.toUpperCase() : "GET";
      const write = method !== "GET" && method !== "HEAD";
      return { risk: write ? "high" : "low", write };
    };
  }
  if (name === "invoice_set_status") {
    return (args) => {
      const status = typeof args.status === "string" ? args.status : "";
      const requiresApproval = status === "paid" || status === "cancelled";
      return { risk: requiresApproval ? "high" : "medium", write: true, ...(requiresApproval ? { requiresApproval: true } : {}) };
    };
  }
  return undefined;
}

function isCatalogEntry(value: ToolDefinitionLike | ToolCatalogEntry): value is ToolCatalogEntry {
  return !("type" in value) && "name" in value && "description" in value;
}

/**
 * Builds the PWA tool registry from the catalog. A legacy `ToolDefinitionLike[]`
 * input is still accepted for callers that construct ad-hoc registries in tests.
 */
export function createPwaToolRegistry(
  source: readonly (ToolDefinitionLike | ToolCatalogEntry)[] = TOOL_CATALOG,
): ToolRegistry {
  const registry = new ToolRegistry();
  for (const item of source) {
    if (isCatalogEntry(item)) {
      if (!item.channels.includes("pwa")) continue;
      registry.registerCatalogEntry(item, metaResolverFor(item.name));
      continue;
    }
    const name = item.function.name;
    const catalog = getToolCatalogEntry(name);
    if (catalog) {
      if (!catalog.channels.includes("pwa")) continue;
      registry.registerCatalogEntry(catalog, metaResolverFor(name));
      continue;
    }
    registry.registerDefinition(item, PWA_TOOL_META[name] ?? { risk: "low", write: false }, metaResolverFor(name));
  }
  return registry;
}

export function catalogEntryDefinition(name: string): ToolDefinitionLike | undefined {
  const entry = getToolCatalogEntry(name);
  return entry ? toToolDefinition(entry) : undefined;
}
