import {
  CliToolService,
  descriptorsFromEnabledEntries,
  dynamicManifestEntriesFromDescriptors,
  type CliToolDescriptor,
} from "@griha/cli-tools";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import type { ToolCatalogEntry } from "@griha/tool-catalog";

export const CLI_META_TOOL_NAMES = [
  "cli_install_prepare",
  "cli_install_apply",
  "cli_tools_list",
  "cli_tool_describe",
  "cli_tool_inspect",
  "cli_tool_register",
  "cli_tool_config",
  "cli_tool_update",
  "cli_tool_rollback",
  "cli_tool_remove",
  "cli_tool_enable",
  "cli_tool_disable",
  "cli_tool_call",
] as const;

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
  });
}

export function loadCliToolDescriptors(store: SecretaryStore, tenantId: string, userId: string): CliToolDescriptor[] {
  try {
    return descriptorsFromEnabledEntries(store.listEnabledCliTools(tenantId, userId));
  } catch {
    return [];
  }
}

export function dynamicManifestEntries(descriptors: readonly CliToolDescriptor[]) {
  return dynamicManifestEntriesFromDescriptors(descriptors);
}

export function dynamicPwaCatalogEntries(descriptors: readonly CliToolDescriptor[]): ToolCatalogEntry[] {
  return descriptors.map((descriptor) => ({
    name: descriptor.toolName,
    description: descriptor.description,
    parameters: descriptor.parameters,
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

export function cliToolDescriptorsForStore(store: SecretaryStore, tenantId: string, userId: string): CliToolDescriptor[] {
  return loadCliToolDescriptors(store, tenantId, userId);
}
