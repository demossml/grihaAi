import {
  CLI_META_TOOL_NAMES,
  CliToolService,
  dynamicManifestEntriesFromDescriptors,
  type CliPrepareCommand,
  type CliToolDescriptor,
} from "@griha/cli-tools";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import { TOOL_CATALOG, type ToolCatalogEntry } from "@griha/tool-catalog";
import { scanForInjection } from "../security/prompt-guard.js";

export { CLI_META_TOOL_NAMES };

export function createCliToolService(
  store: SecretaryStore,
  secretVault?: AppSecretVault,
  options: {
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
    now?: () => Date;
    hostId?: string;
    cliRoot?: string;
    platform?: string;
    arch?: string;
    libc?: string;
    prepareCommand?: CliPrepareCommand;
  } = {},
): CliToolService {
  return new CliToolService({
    store,
    ...(secretVault
      ? {
          resolveSecret: ({ tenantId, userId, ref }: { tenantId: string; userId: string; ref: string }) =>
            secretVault.resolveRef({ tenantId, userId, ref }),
        }
      : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.hostId ? { hostId: options.hostId } : {}),
    ...(options.cliRoot ? { cliRoot: options.cliRoot } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.arch ? { arch: options.arch } : {}),
    ...(options.libc ? { libc: options.libc } : {}),
    ...(options.prepareCommand ? { prepareCommand: options.prepareCommand } : {}),
  });
}

export function loadCliToolDescriptors(store: SecretaryStore, tenantId: string, userId: string): CliToolDescriptor[] {
  try {
    return createCliToolService(store).toolDescriptors({ tenantId, userId });
  } catch {
    return [];
  }
}

function sanitizeToolSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeToolSchema(item));
  if (!value || typeof value !== "object") return typeof value === "string" && scanForInjection(value, "tool-result").issues.length > 0 ? "[CONTENT_BLOCKED_BY_SECURITY]" : value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "description" && typeof item === "string" && scanForInjection(item, "tool-result").issues.length > 0) {
      out[key] = "[CONTENT_BLOCKED_BY_SECURITY]";
    } else {
      out[key] = sanitizeToolSchema(item);
    }
  }
  return out;
}

export function dynamicManifestEntries(descriptors: readonly CliToolDescriptor[]) {
  return dynamicManifestEntriesFromDescriptors(descriptors);
}

export function dynamicPwaCatalogEntries(descriptors: readonly CliToolDescriptor[]): ToolCatalogEntry[] {
  return descriptors.map((descriptor) => ({
    name: descriptor.toolName,
    description: scanForInjection(descriptor.description, "tool-result").issues.length > 0 ? "[CONTENT_BLOCKED_BY_SECURITY]" : descriptor.description,
    parameters: sanitizeToolSchema(descriptor.parameters) as Record<string, unknown>,
    domain: "cli",
    toolset: "cli",
    risk: descriptor.risk,
    write: descriptor.write,
    requiresApproval: descriptor.requiresApproval,
    ownerOnly: true,
    channels: ["pwa"],
    availability: ["always"],
  }));
}

export function mergedPwaToolCatalog(descriptors: readonly CliToolDescriptor[]): ToolCatalogEntry[] {
  const catalog = [...TOOL_CATALOG];
  const seen = new Set(catalog.map((entry) => entry.name));
  for (const entry of dynamicPwaCatalogEntries(descriptors)) {
    if (seen.has(entry.name)) continue;
    seen.add(entry.name);
    catalog.push(entry);
  }
  return catalog;
}

export function cliToolDescriptorsForStore(store: SecretaryStore, tenantId: string, userId: string): CliToolDescriptor[] {
  return loadCliToolDescriptors(store, tenantId, userId);
}
