export type PluginHost = "server" | "worker" | "web";

export interface PluginContractDefinition {
  id: string;
  version: number;
  accepts?: readonly number[];
  evolve?: (input: unknown) => unknown;
}

export interface PluginFacetDefinition {
  host: PluginHost;
  name: string;
  run: (...args: unknown[]) => unknown;
}

export interface PluginManifestV2 {
  name: string;
  version: string;
  entry?: string;
  facets?: Partial<Record<PluginHost, string>>;
  contracts?: readonly PluginContractDefinition[];
}

export interface PluginApplyPlan {
  action: "reload" | "restart_needed" | "noop";
  facets: PluginHost[];
  reason: string;
}

export function defineFacet<F extends PluginFacetDefinition>(facet: F): F {
  if (!facet.host || !facet.name || typeof facet.run !== "function") {
    throw new Error("invalid_facet_definition");
  }
  return facet;
}

export class FacetRegistry {
  private readonly facets = new Map<string, PluginFacetDefinition>();

  register(facet: PluginFacetDefinition): () => void {
    const key = `${facet.host}:${facet.name}`;
    this.facets.set(key, facet);
    return () => {
      if (this.facets.get(key) === facet) this.facets.delete(key);
    };
  }

  list(host?: PluginHost): PluginFacetDefinition[] {
    const all = [...this.facets.values()];
    return (host ? all.filter((facet) => facet.host === host) : all).sort((a, b) => `${a.host}:${a.name}`.localeCompare(`${b.host}:${b.name}`));
  }

  async apply(host: PluginHost, name: string, ...args: unknown[]): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const facet = this.facets.get(`${host}:${name}`);
    if (!facet) return { ok: false, error: "facet_not_found" };
    try {
      return { ok: true, result: await facet.run(...args) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

export function validatePluginManifestV2(manifest: PluginManifestV2): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!/^[a-z0-9._-]{1,64}$/i.test(manifest.name ?? "")) errors.push("invalid_name");
  if (!/^[0-9A-Za-z._-]{1,32}$/.test(manifest.version ?? "")) errors.push("invalid_version");
  const hosts = ["server", "worker", "web"] as const;
  if (manifest.facets) {
    for (const host of hosts) {
      const file = manifest.facets[host];
      if (file === undefined) continue;
      if (!file || file.includes("..") || file.startsWith("/") || file.includes("\\")) errors.push(`invalid_facet:${host}`);
    }
  }
  for (const contract of manifest.contracts ?? []) {
    if (!contract.id || !Number.isInteger(contract.version) || contract.version < 1) errors.push(`invalid_contract:${contract.id || "unknown"}`);
    for (const accepted of contract.accepts ?? []) {
      if (!Number.isInteger(accepted) || accepted < 1) errors.push(`invalid_contract_accepts:${contract.id}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function evolveContractValue(contract: PluginContractDefinition, input: unknown): unknown {
  let version = contract.version;
  if (input !== null && typeof input === "object" && "version" in input && typeof input.version === "number") {
    version = input.version;
  }
  if (version === contract.version) return input;
  if (contract.accepts && !contract.accepts.includes(version)) throw new Error(`contract_version_unsupported:${version}`);
  if (!contract.evolve) throw new Error(`contract_evolve_missing:${version}`);
  return contract.evolve(input);
}

export function planPluginApply(changedPaths: readonly string[]): PluginApplyPlan {
  if (changedPaths.length === 0) return { action: "noop", facets: [], reason: "no_changes" };
  if (changedPaths.some((file) => file.startsWith("src/") || file === "package.json" || file.endsWith("tsconfig.json"))) {
    return { action: "restart_needed", facets: [], reason: "base_runtime_changed" };
  }
  const facets: PluginHost[] = [];
  for (const file of changedPaths) {
    if (file.includes("server.")) facets.push("server");
    if (file.includes("worker.")) facets.push("worker");
    if (file.includes("web.")) facets.push("web");
  }
  if (facets.length === 0) return { action: "reload", facets: [], reason: "plugin_source_changed" };
  return { action: "reload", facets: [...new Set(facets)], reason: "facet_changed" };
}
