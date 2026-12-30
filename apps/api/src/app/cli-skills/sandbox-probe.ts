import { spawnSync } from "node:child_process";
import { isExecutableOnPath, type SandboxBackend } from "@griha/runtime";
import { resolveSkillSandboxMode, type SkillSandboxMode } from "./executor.js";

export interface SandboxBackendProbe {
  backend: SandboxBackend | null;
  binary: "bwrap" | "sandbox-exec" | "docker" | "podman" | null;
  reason?: string;
}

const BWRAP_PROBE_ARGS = [
  "--ro-bind", "/", "/",
  "--dev", "/dev",
  "--proc", "/proc",
  "--unshare-pid",
  "--die-with-parent",
  "/bin/true",
];
const PROBE_TIMEOUT_MS = 5_000;
const PROBE_CACHE_TTL_MS = 60_000;
const PROBE_CACHE = new Map<string, { probe: SandboxBackendProbe; expiresAt: number }>();

export interface SandboxProbeOptions {
  ttlMs?: number;
  nowMs?: number;
}

function probeBinary(binary: string, args: string[], env: NodeJS.ProcessEnv): { ok: boolean; reason?: string } {
  const run = spawnSync(binary, args, { env, encoding: "utf8", timeout: PROBE_TIMEOUT_MS });
  if (run.status === 0) return { ok: true };
  const reason = (run.stderr || run.error?.message || `probe exit ${run.status ?? "unknown"}`).trim().split("\n")[0];
  return { ok: false, reason };
}

/** CLI-03: what the host/runtime can actually give us — mirrors resolveBackend()'s auto order. */
export function detectSandboxBackend(env: NodeJS.ProcessEnv = process.env, options: SandboxProbeOptions = {}): SandboxBackendProbe {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = Math.max(0, options.ttlMs ?? PROBE_CACHE_TTL_MS);
  const requested = env.GRIHA_SANDBOX_BACKEND?.trim();
  const cacheKey = `${process.platform}|${env.PATH ?? ""}|${requested ?? ""}`;
  const cached = PROBE_CACHE.get(cacheKey);
  if (cached && nowMs < cached.expiresAt) return cached.probe;

  const hasBwrap = process.platform === "linux" && isExecutableOnPath("bwrap", env);
  const hasSeatbelt = process.platform === "darwin" && isExecutableOnPath("sandbox-exec", env);
  const docker = isExecutableOnPath("docker", env);
  const podman = isExecutableOnPath("podman", env);

  const check = (backend: SandboxBackend): SandboxBackendProbe => {
    if (backend === "bwrap") {
      if (!hasBwrap) return { backend: null, binary: null, reason: "bwrap is not installed" };
      const run = probeBinary("bwrap", BWRAP_PROBE_ARGS, env);
      return run.ok
        ? { backend: "bwrap", binary: "bwrap" }
        : { backend: null, binary: null, reason: `bwrap probe failed: ${run.reason}` };
    }
    if (backend === "seatbelt") {
      if (!hasSeatbelt) return { backend: null, binary: null, reason: "sandbox-exec is not installed" };
      const run = probeBinary("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], env);
      return run.ok
        ? { backend: "seatbelt", binary: "sandbox-exec" }
        : { backend: null, binary: null, reason: `seatbelt probe failed: ${run.reason}` };
    }
    if (backend === "container") {
      const bin = docker ? "docker" : podman ? "podman" : null;
      if (!bin) return { backend: null, binary: null, reason: "docker/podman is not installed" };
      const run = probeBinary(bin, ["version"], env);
      return run.ok
        ? { backend: "container", binary: bin }
        : { backend: null, binary: null, reason: `${bin} probe failed: ${run.reason}` };
    }
    return { backend: null, binary: null, reason: "host backend is not a sandbox" };
  };

  let result: SandboxBackendProbe;
  if (requested && requested !== "host") {
    result = requested === "bwrap" || requested === "seatbelt" || requested === "container"
      ? check(requested as SandboxBackend)
      : { backend: null, binary: null, reason: `unknown GRIHA_SANDBOX_BACKEND=${requested}` };
  } else if (hasBwrap) result = check("bwrap");
  else if (hasSeatbelt) result = check("seatbelt");
  else if (docker || podman) result = check("container");
  else result = { backend: null, binary: null, reason: "no sandbox backend available (bwrap/sandbox-exec/docker/podman)" };

  PROBE_CACHE.set(cacheKey, { probe: result, expiresAt: nowMs + ttlMs });
  return result;
}

export interface SandboxMeta {
  backend: SandboxBackend | null;
  /** true only when enforce is active AND a functional backend exists — i.e. skills really run isolated. */
  enforced: boolean;
  mode: SkillSandboxMode;
  reason?: string;
}

export function sandboxMeta(env: NodeJS.ProcessEnv = process.env, options: SandboxProbeOptions = {}): SandboxMeta {
  const mode = resolveSkillSandboxMode(env);
  const probe = detectSandboxBackend(env, options);
  return {
    backend: probe.backend,
    enforced: mode === "enforce" && probe.backend !== null,
    mode,
    ...(probe.reason ? { reason: probe.reason } : {}),
  };
}

interface CachedSandboxMeta {
  key: string;
  expiresAt: number;
  meta: SandboxMeta;
}

let cachedMeta: CachedSandboxMeta | null = null;

/**
 * V4-16: TTL-кэш sandboxMeta, чтобы /meta и авто-сид не запускали пробу на каждый запрос.
 * Возвращает копию, чтобы вызывающий код не мог испортить кэш.
 */
export function cachedSandboxMeta(env: NodeJS.ProcessEnv = process.env, ttlMs: number = 60_000, nowMs: number = Date.now()): SandboxMeta {
  const requested = env.GRIHA_SANDBOX_BACKEND?.trim() ?? "";
  const key = `${process.platform}|${env.PATH ?? ""}|${requested}|${resolveSkillSandboxMode(env)}`;
  if (cachedMeta && cachedMeta.key === key && nowMs < cachedMeta.expiresAt) return { ...cachedMeta.meta };
  const meta = sandboxMeta(env, { ttlMs, nowMs });
  cachedMeta = { key, expiresAt: nowMs + Math.max(0, ttlMs), meta };
  return { ...meta };
}

/** Публичное представление /meta: без текста ошибки/деталей окружения (V4-16). */
export function publicSandboxMeta(meta: SandboxMeta): Pick<SandboxMeta, "backend" | "enforced" | "mode"> {
  return { backend: meta.backend, enforced: meta.enforced, mode: meta.mode };
}

export function resetSandboxMetaCacheForTests(): void {
  cachedMeta = null;
  PROBE_CACHE.clear();
}
