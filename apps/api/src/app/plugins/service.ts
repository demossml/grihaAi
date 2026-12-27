import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import type { SecretaryStore } from "@griha/secretary-data";
import { PluginBoundary, type PluginManifest as KernelPluginManifest } from "@griha/agent-kernel";
import { validatePluginManifestV2, type PluginContractDefinition, type PluginHost } from "./contracts.js";

export interface PluginManifest {
  name: string;
  version: string;
  entry: string;
  description?: string;
  capabilities?: string[];
  hooks?: string[];
  /** PR-11 kernel plugin contract (optional for legacy packages). */
  id?: string;
  checksum?: string;
  signature?: string;
  tools?: string[];
  scopes?: string[];
  envRefs?: string[];
  secretRefs?: string[];
  networkDestinations?: string[];
  sideEffect?: "none" | "local" | "external" | "financial" | "communication";
  resourceLimits?: { maxMemoryMb: number; maxCpuMs: number; maxOutputBytes: number };
  healthCheck?: { command: string; args: readonly string[] };
  uninstall?: { command: string; args: readonly string[] };
  rollback?: { command: string; args: readonly string[] };
  deferEnable?: boolean;
  facets?: Partial<Record<PluginHost, string>>;
  contracts?: PluginContractDefinition[];
}

const WORKER_CODE = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const mod = await import(workerData.entryUrl);
  const hooks = (mod.default && mod.default.hooks) || mod.hooks || {};
  const fn = hooks[workerData.hook];
  if (typeof fn !== "function") {
    parentPort.postMessage({ ok: true, result: { decision: "allow", skipped: true } });
    return;
  }
  const result = await fn(workerData.payload);
  parentPort.postMessage({ ok: true, result: result === undefined ? { decision: "allow" } : result });
})().catch((error) => parentPort.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }));
`;

export interface PluginInvocationResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
}

export function installLocalPlugin(store: SecretaryStore, input: { tenantId: string; userId: string; sourcePath: string }): { plugin: Record<string, unknown>; manifest: PluginManifest } {
  const sourcePath = fs.realpathSync(path.resolve(input.sourcePath));
  const manifestPath = path.join(sourcePath, "manifest.json");
  if (!fs.existsSync(manifestPath)) throw new Error("plugin_manifest_missing");
  const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Partial<PluginManifest>;
  if (!parsed.name || !parsed.version || !parsed.entry) throw new Error("plugin_manifest_invalid");
  if (!/^[a-z0-9._-]{1,64}$/i.test(parsed.name) || !/^[0-9A-Za-z._-]{1,32}$/.test(parsed.version)) throw new Error("plugin_manifest_invalid");
  const resolvedEntry = path.resolve(sourcePath, parsed.entry);
  if (resolvedEntry !== sourcePath && !resolvedEntry.startsWith(`${sourcePath}${path.sep}`)) throw new Error("plugin_entry_outside_package");
  if (!fs.existsSync(resolvedEntry)) throw new Error("plugin_entry_missing");
  const entryPath = fs.realpathSync(resolvedEntry);
  if (entryPath !== sourcePath && !entryPath.startsWith(`${sourcePath}${path.sep}`)) throw new Error("plugin_entry_symlink_escape");
  const manifest: PluginManifest = {
    name: parsed.name,
    version: parsed.version,
    entry: parsed.entry,
    ...(parsed.description ? { description: parsed.description } : {}),
    capabilities: Array.isArray(parsed.capabilities) ? parsed.capabilities.map(String) : [],
    hooks: Array.isArray(parsed.hooks) ? parsed.hooks.map(String) : [],
  };
  const v2 = validatePluginManifestV2({
    name: manifest.name,
    version: manifest.version,
    ...(parsed.facets ? { facets: parsed.facets } : {}),
    ...(Array.isArray(parsed.contracts) ? { contracts: parsed.contracts } : {}),
  });
  if (!v2.ok) throw new Error(`plugin_manifest_invalid:${v2.errors.join(",")}`);
  if (parsed.facets) manifest.facets = parsed.facets;
  if (Array.isArray(parsed.contracts)) manifest.contracts = parsed.contracts.map((contract) => ({ id: contract.id, version: contract.version, ...(contract.accepts ? { accepts: contract.accepts } : {}) }));
  const entryBytes = fs.readFileSync(entryPath);
  const checksum = createHash("sha256").update(entryBytes).digest("hex");
  let kernelManifest: KernelPluginManifest | undefined;
  if (parsed.id) {
    const boundary = new PluginBoundary({ ...(process.env.GRIHA_PLUGIN_PUBLIC_KEY ? { trustedPublicKey: process.env.GRIHA_PLUGIN_PUBLIC_KEY } : {}) });
    kernelManifest = boundary.parseManifest({
      id: parsed.id,
      version: parsed.version,
      checksum: parsed.checksum ?? checksum,
      ...(parsed.signature ? { signature: parsed.signature } : {}),
      tools: parsed.tools ?? [],
      scopes: parsed.scopes ?? parsed.capabilities ?? [],
      envRefs: parsed.envRefs ?? [],
      secretRefs: parsed.secretRefs ?? [],
      networkDestinations: parsed.networkDestinations ?? [],
      sideEffect: parsed.sideEffect ?? "local",
      resourceLimits: parsed.resourceLimits ?? { maxMemoryMb: 128, maxCpuMs: 5_000, maxOutputBytes: 64 * 1024 },
      ...(parsed.healthCheck ? { healthCheck: parsed.healthCheck } : {}),
      uninstall: parsed.uninstall ?? { command: "rm", args: ["-rf", "."] },
      ...(parsed.rollback ? { rollback: parsed.rollback } : {}),
    });
    const validation = boundary.validateManifest(kernelManifest, entryBytes);
    if (!validation.ok) throw new Error(`plugin_manifest_invalid:${validation.errors.join(",")}`);
    manifest.id = kernelManifest.id;
    manifest.checksum = kernelManifest.checksum;
    manifest.tools = [...kernelManifest.tools];
    manifest.scopes = [...kernelManifest.scopes];
    manifest.envRefs = [...kernelManifest.envRefs];
    manifest.secretRefs = [...kernelManifest.secretRefs];
    manifest.networkDestinations = [...kernelManifest.networkDestinations];
    manifest.sideEffect = kernelManifest.sideEffect;
    manifest.resourceLimits = kernelManifest.resourceLimits;
    manifest.uninstall = kernelManifest.uninstall;
    if (kernelManifest.signature) manifest.signature = kernelManifest.signature;
    if (kernelManifest.healthCheck) manifest.healthCheck = kernelManifest.healthCheck;
    if (kernelManifest.rollback) manifest.rollback = kernelManifest.rollback;
  }
  const plugin = store.upsertPlugin({
    tenantId: input.tenantId,
    userId: input.userId,
    name: manifest.name,
    version: manifest.version,
    source: "local",
    sourceRef: sourcePath,
    manifest: { ...manifest, entryPath, sourceRoot: sourcePath },
    capabilities: manifest.capabilities ?? [],
    checksum,
  });
  if (parsed.deferEnable === true) store.setPluginStatus(manifest.name, input.tenantId, "installed");
  return { plugin, manifest };
}

export async function invokePluginHook(input: { store: SecretaryStore; tenantId: string; name: string; hook: string; payload: Record<string, unknown>; timeoutMs?: number; scopeType?: string; scopeId?: string }): Promise<PluginInvocationResult> {
  const started = Date.now();
  const plugin = input.store.getPlugin(input.name, input.tenantId);
  if (!plugin) return { ok: false, error: "plugin_not_found", durationMs: Date.now() - started };
  if (String(plugin.status ?? "enabled") !== "enabled") return { ok: false, error: "plugin_disabled", durationMs: Date.now() - started };
  if (input.scopeType && input.scopeId && !input.store.isPluginEnabled({ tenantId: input.tenantId, scopeType: input.scopeType, scopeId: input.scopeId, pluginName: input.name })) {
    return { ok: false, error: "plugin_disabled_for_scope", durationMs: Date.now() - started };
  }
  let manifest: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(String(plugin.manifest_json ?? "{}"));
    manifest = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { ok: false, error: "plugin_manifest_corrupt", durationMs: Date.now() - started };
  }
  const entryPath = typeof manifest.entryPath === "string" ? manifest.entryPath : "";
  if (!entryPath || !fs.existsSync(entryPath)) return { ok: false, error: "plugin_entry_missing", durationMs: Date.now() - started };
  const realEntry = fs.realpathSync(entryPath);
  const packageRoot = typeof manifest.sourceRoot === "string" ? fs.realpathSync(manifest.sourceRoot) : typeof manifest.sourceRef === "string" ? fs.realpathSync(manifest.sourceRef) : path.dirname(realEntry);
  if (realEntry !== packageRoot && !realEntry.startsWith(`${packageRoot}${path.sep}`)) return { ok: false, error: "plugin_entry_outside_package", durationMs: Date.now() - started };
  const timeoutMs = Math.min(30_000, Math.max(100, input.timeoutMs ?? 5000));
  const { promise, resolve } = Promise.withResolvers<PluginInvocationResult>();
  const worker = new Worker(WORKER_CODE, {
    eval: true,
    workerData: { entryUrl: pathToFileURL(realEntry).href, hook: input.hook, payload: input.payload },
    env: {
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
    },
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
  });
  let settled = false;
  const finish = (result: PluginInvocationResult): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    void worker.terminate();
    resolve(result);
  };
  const timer = setTimeout(() => finish({ ok: false, error: "plugin_timeout", durationMs: Date.now() - started }), timeoutMs);
  worker.once("message", (message: unknown) => {
    if (message && typeof message === "object" && "ok" in message) {
      const record = message as { ok?: boolean; result?: unknown; error?: string };
      finish(record.ok ? { ok: true, result: record.result, durationMs: Date.now() - started } : { ok: false, error: record.error ?? "plugin_error", durationMs: Date.now() - started });
    } else {
      finish({ ok: false, error: "plugin_invalid_response", durationMs: Date.now() - started });
    }
  });
  worker.once("error", (error) => finish({ ok: false, error: `plugin_worker_error:${error instanceof Error ? error.message : String(error)}`, durationMs: Date.now() - started }));
  worker.once("exit", (code) => { if (!settled && code !== 0) finish({ ok: false, error: `plugin_exit:${code}`, durationMs: Date.now() - started }); });
  return promise;
}
