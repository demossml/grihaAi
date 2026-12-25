import path from "node:path";
import type { SandboxLimits, SandboxPolicy } from "./types.js";

export const DEFAULT_SANDBOX_LIMITS: SandboxLimits = {
  wallMs: 60_000,
  cpuMs: 60_000,
  memoryMb: 512,
  pids: 128,
  maxOutputBytes: 1_000_000,
};

export class SandboxPolicyError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SandboxPolicyError";
    this.code = code;
  }
}

function uniqueAbsolutePaths(values: string[] | undefined, field: string): string[] {
  if (!values) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    const resolved = path.resolve(value);
    if (!path.isAbsolute(resolved)) throw new SandboxPolicyError("invalid_sandbox_path", `${field} must be absolute`);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

export function defaultSandboxPolicy(workspaceRoot: string, overrides: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return normalizeSandboxPolicy({
    version: 1,
    mode: "workspace_write",
    workspaceRoots: [workspaceRoot],
    network: { mode: "deny" },
    limits: DEFAULT_SANDBOX_LIMITS,
    ...overrides,
  });
}

export function positiveInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function normalizeSandboxPolicy(input: SandboxPolicy): SandboxPolicy {
  if (!input || typeof input !== "object") throw new SandboxPolicyError("invalid_sandbox_policy", "policy must be an object");
  if (input.version !== 1) throw new SandboxPolicyError("invalid_sandbox_policy", "unsupported sandbox policy version");
  if (!["read_only", "workspace_write", "host"].includes(input.mode)) throw new SandboxPolicyError("invalid_sandbox_mode", "invalid sandbox mode");
  const workspaceRoots = uniqueAbsolutePaths(input.workspaceRoots, "workspaceRoots");
  if (workspaceRoots.length === 0) throw new SandboxPolicyError("invalid_sandbox_policy", "workspaceRoots must not be empty");
  const network = input.network && typeof input.network === "object" ? input.network : { mode: "deny" as const };
  if (network.mode !== "deny" && network.mode !== "allowlist") throw new SandboxPolicyError("invalid_network_policy", "invalid network mode");
  const allowHosts = (network.allowHosts ?? []).map((host) => String(host).trim().toLowerCase()).filter(Boolean);
  const limits = input.limits ?? DEFAULT_SANDBOX_LIMITS;
  return {
    version: 1,
    mode: input.mode,
    workspaceRoots,
    ...(input.readOnlyPaths?.length ? { readOnlyPaths: uniqueAbsolutePaths(input.readOnlyPaths, "readOnlyPaths") } : {}),
    ...(input.writablePaths?.length ? { writablePaths: uniqueAbsolutePaths(input.writablePaths, "writablePaths") } : {}),
    network: { mode: network.mode, ...(allowHosts.length ? { allowHosts } : {}) },
    ...(input.envAllowlist?.length ? { envAllowlist: input.envAllowlist.filter((key) => typeof key === "string" && /^[A-Z_][A-Z0-9_]*$/.test(key)) } : {}),
    ...(input.credentialDenyPaths?.length ? { credentialDenyPaths: uniqueAbsolutePaths(input.credentialDenyPaths, "credentialDenyPaths") } : {}),
    limits: {
      wallMs: positiveInt(limits.wallMs, DEFAULT_SANDBOX_LIMITS.wallMs, 100, 24 * 60 * 60_000),
      ...(limits.cpuMs !== undefined ? { cpuMs: positiveInt(limits.cpuMs, DEFAULT_SANDBOX_LIMITS.cpuMs ?? 60_000, 100, 24 * 60 * 60_000) } : {}),
      memoryMb: positiveInt(limits.memoryMb, DEFAULT_SANDBOX_LIMITS.memoryMb, 32, 64 * 1024),
      pids: positiveInt(limits.pids, DEFAULT_SANDBOX_LIMITS.pids, 8, 8192),
      maxOutputBytes: positiveInt(limits.maxOutputBytes, DEFAULT_SANDBOX_LIMITS.maxOutputBytes, 1024, 16 * 1024 * 1024),
    },
  };
}

export function filterEnvironment(env: NodeJS.ProcessEnv, policy: SandboxPolicy): NodeJS.ProcessEnv {
  const allowed = new Set(policy.envAllowlist ?? ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TERM", "TMPDIR", "TEMP", "TMP", "HOME", "USER", "LOGNAME", "SHELL"]);
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (allowed.has(key)) out[key] = value;
  }
  return out;
}

export function policyAllowsWrite(policy: SandboxPolicy, targetPath: string): boolean {
  if (policy.mode === "host") return true;
  if (policy.mode === "read_only") return false;
  const resolved = path.resolve(targetPath);
  const deny = (policy.credentialDenyPaths ?? []).some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  if (deny) return false;
  const explicitRo = (policy.readOnlyPaths ?? []).some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  if (explicitRo) return false;
  const writable = (policy.writablePaths ?? []).filter((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  if (writable.length > 0) return true;
  return policy.workspaceRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
}
