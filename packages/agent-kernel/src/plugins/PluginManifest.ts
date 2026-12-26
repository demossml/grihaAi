import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";

export type PluginSideEffect = "none" | "local" | "external" | "financial" | "communication";

export interface PluginManifest {
  readonly id: string;
  readonly version: string;
  readonly checksum: string;
  readonly signature?: string;
  readonly tools: readonly string[];
  readonly scopes: readonly string[];
  readonly envRefs: readonly string[];
  readonly secretRefs: readonly string[];
  readonly networkDestinations: readonly string[];
  readonly sideEffect: PluginSideEffect;
  readonly resourceLimits: {
    readonly maxMemoryMb: number;
    readonly maxCpuMs: number;
    readonly maxOutputBytes: number;
  };
  readonly healthCheck?: { readonly command: string; readonly args: readonly string[] };
  readonly uninstall: { readonly command: string; readonly args: readonly string[] };
  readonly rollback?: { readonly command: string; readonly args: readonly string[] };
}

export const pluginManifestSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9._-]*$/i),
  version: z.string().min(1),
  checksum: z.string().min(8),
  signature: z.string().min(1).optional(),
  tools: z.array(z.string().min(1)),
  scopes: z.array(z.string().min(1)),
  envRefs: z.array(z.string().min(1)),
  secretRefs: z.array(z.string().min(1)),
  networkDestinations: z.array(z.string().min(1)),
  sideEffect: z.enum(["none", "local", "external", "financial", "communication"]),
  resourceLimits: z.object({
    maxMemoryMb: z.number().int().positive().max(4096),
    maxCpuMs: z.number().int().positive().max(600_000),
    maxOutputBytes: z.number().int().positive().max(10 * 1024 * 1024),
  }),
  healthCheck: z.object({ command: z.string().min(1), args: z.array(z.string()) }).optional(),
  uninstall: z.object({ command: z.string().min(1), args: z.array(z.string()) }),
  rollback: z.object({ command: z.string().min(1), args: z.array(z.string()) }).optional(),
});

export interface PluginRecord {
  readonly manifest: PluginManifest;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly installedAt?: string;
  readonly enabledAt?: string;
  readonly approvedBy?: string;
  readonly disabledReason?: string;
}

export class PluginBoundary {
  private readonly records = new Map<string, PluginRecord>();
  private readonly now: () => Date;
  private readonly trustedPublicKey?: string;

  constructor(options: { readonly now?: () => Date; readonly trustedPublicKey?: string } = {}) {
    this.now = options.now ?? (() => new Date());
    this.trustedPublicKey = options.trustedPublicKey?.trim() || undefined;
  }

  parseManifest(value: unknown): PluginManifest {
    return pluginManifestSchema.parse(value) as unknown as PluginManifest;
  }

  validateManifest(manifest: PluginManifest, packageBytes: Buffer): { readonly ok: boolean; readonly errors: readonly string[] } {
    const errors: string[] = [];
    const parsed = pluginManifestSchema.safeParse(manifest);
    if (!parsed.success) errors.push("invalid_manifest");
    const digest = createHash("sha256").update(packageBytes).digest("hex");
    if (manifest.checksum !== digest && manifest.checksum !== `sha256:${digest}`) errors.push("checksum_mismatch");
    if (manifest.sideEffect !== "none" && manifest.networkDestinations.length === 0 && manifest.sideEffect === "external") {
      errors.push("external_plugin_requires_network_destinations");
    }
    if (manifest.signature) {
      if (!this.trustedPublicKey) {
        errors.push("signature_verification_key_missing");
      } else {
        try {
          const key = createPublicKey(this.trustedPublicKey);
          if (!verify(null, packageBytes, key, Buffer.from(manifest.signature, "base64"))) errors.push("signature_invalid");
        } catch {
          errors.push("signature_verification_key_invalid");
        }
      }
    } else if (this.trustedPublicKey) {
      errors.push("signature_required");
    }
    return { ok: errors.length === 0, errors };
  }

  install(manifest: PluginManifest, packageBytes: Buffer): PluginRecord {
    const validation = this.validateManifest(manifest, packageBytes);
    if (!validation.ok) throw new Error(`plugin_manifest_invalid:${validation.errors.join(",")}`);
    if (this.records.has(manifest.id)) throw new Error("plugin_already_installed");
    const record: PluginRecord = {
      manifest,
      installed: true,
      enabled: false,
      installedAt: this.now().toISOString(),
    };
    this.records.set(manifest.id, record);
    return record;
  }

  enable(pluginId: string, approval: { readonly approvedBy: string; readonly smokeTestPassed: boolean }): PluginRecord {
    const record = this.records.get(pluginId);
    if (!record) throw new Error("plugin_not_installed");
    if (!approval.approvedBy) throw new Error("plugin_enable_requires_approval");
    if (!approval.smokeTestPassed) throw new Error("plugin_smoke_test_required");
    const next: PluginRecord = { ...record, enabled: true, enabledAt: this.now().toISOString(), approvedBy: approval.approvedBy };
    this.records.set(pluginId, next);
    return next;
  }

  disable(pluginId: string, reason = "manual"): PluginRecord {
    const record = this.records.get(pluginId);
    if (!record) throw new Error("plugin_not_installed");
    const next: PluginRecord = { ...record, enabled: false, disabledReason: reason };
    this.records.set(pluginId, next);
    return next;
  }

  uninstall(pluginId: string): boolean {
    return this.records.delete(pluginId);
  }

  get(pluginId: string): PluginRecord | null {
    return this.records.get(pluginId) ?? null;
  }

  list(): readonly PluginRecord[] {
    return [...this.records.values()];
  }

  listEnabledTools(): readonly string[] {
    return this.list()
      .filter((record) => record.enabled)
      .flatMap((record) => record.manifest.tools);
  }
}
