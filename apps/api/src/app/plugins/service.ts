import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import type { SecretaryStore } from "@griha/secretary-data";

export interface PluginManifest {
  name: string;
  version: string;
  entry: string;
  description?: string;
  capabilities?: string[];
  hooks?: string[];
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
  const checksum = createHash("sha256").update(fs.readFileSync(entryPath)).digest("hex");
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
