import os from "node:os";
import path from "node:path";

export class HostPolicyError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "HostPolicyError";
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function hostAllowedRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = env.GRIHA_HOST_ALLOWED_ROOTS?.split(",").map((item) => item.trim()).filter(Boolean);
  const roots = configured && configured.length > 0 ? configured : [process.cwd(), os.homedir()];
  return roots.map((root) => path.resolve(root));
}

export function hostProtectedPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = os.homedir();
  const extra = env.GRIHA_HOST_PROTECTED_PATHS?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
  return [
    path.join(home, ".ssh"),
    path.join(home, ".gnupg"),
    path.join(home, ".config", "grisha-evolution"),
    path.join(home, ".config", "grisha-evolution", "agent.token"),
    path.join(process.cwd(), ".env"),
    path.join(process.cwd(), ".env.local"),
    path.join(process.cwd(), "secretary.sqlite"),
    path.join(process.cwd(), "master.key"),
    ...extra.map((item) => path.resolve(item)),
  ].map((item) => path.resolve(item));
}

function protectedPathMatches(protectedPath: string, target: string): boolean {
  if (isInside(protectedPath, target)) return true;
  const base = path.basename(target);
  if (base === ".env" || base.startsWith(".env.") || base === "secretary.sqlite" || base === "master.key" || base === "approvals.sqlite") {
    return true;
  }
  return false;
}

export function resolveHostPath(value: unknown, env: NodeJS.ProcessEnv = process.env): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) throw new HostPolicyError("path_required", "path is required");
  const home = os.homedir();
  const unresolved = raw === "~" || raw.startsWith("~/") ? path.join(home, raw.slice(2)) : raw;
  const target = path.resolve(unresolved);
  const roots = hostAllowedRoots(env);
  if (!roots.some((root) => isInside(root, target))) {
    throw new HostPolicyError("path_outside_allowed_roots", `path is outside allowed host roots: ${target}`);
  }
  if (hostProtectedPaths(env).some((protectedPath) => protectedPathMatches(protectedPath, target))) {
    throw new HostPolicyError("protected_path", `path is protected: ${target}`);
  }
  return target;
}

const SAFE_EXEC_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "SHELL",
  "TERM",
  "NODE_ENV",
  "NPM_CONFIG_CACHE",
] as const;

export function sanitizeHostEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const key of SAFE_EXEC_ENV_KEYS) {
    if (env[key] !== undefined) out[key] = env[key];
  }
  const extra = env.GRIHA_HOST_EXEC_ENV_ALLOW?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
  for (const key of extra) {
    if (!/^[A-Z_][A-Z0-9_]*$/i.test(key)) continue;
    if (/secret|token|key|password|credential/i.test(key)) continue;
    if (env[key] !== undefined) out[key] = env[key];
  }
  return out;
}

export type HostToolName =
  | "host_list_dir"
  | "host_read_file"
  | "host_search_files"
  | "host_operations_list"
  | "host_write_file"
  | "host_self_propose"
  | "host_exec"
  | "host_install_package"
  | "host_self_apply"
  | "host_self_rollback";

export function requiredHostScope(toolName: string): string | null {
  switch (toolName) {
    case "host_list_dir":
    case "host_read_file":
    case "host_search_files":
    case "host_operations_list":
      return "host:read";
    case "host_write_file":
    case "host_self_propose":
      return "host:write";
    case "host_exec":
      return "host:exec";
    case "host_install_package":
      return "host:install";
    case "host_self_apply":
    case "host_self_rollback":
      return "host:self_update";
    default:
      return null;
  }
}

export function scopeAllowsHostTool(scopes: readonly string[] | undefined, toolName: string): boolean {
  if (!scopes || scopes.length === 0 || scopes.includes("*")) return true;
  const required = requiredHostScope(toolName);
  return required === null || scopes.includes(required);
}
