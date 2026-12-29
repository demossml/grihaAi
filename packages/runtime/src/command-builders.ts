import fs from "node:fs";
import path from "node:path";
import type { BuiltRuntimeInvocation, RuntimeExecutionRequest, SandboxBackend, SandboxPolicy } from "./types.js";
import { filterEnvironment } from "./policy.js";

export class SandboxUnavailableError extends Error {
  readonly code = "sandbox_unavailable";
  readonly backend: SandboxBackend;
  constructor(backend: SandboxBackend, message: string) {
    super(message);
    this.name = "SandboxUnavailableError";
    this.backend = backend;
  }
}

export function isExecutableOnPath(binary: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (binary.includes("/") || binary.includes("\\")) return safeIsExecutable(binary);
  const pathValue = env.PATH ?? "";
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    if (safeIsExecutable(path.join(dir, binary))) return true;
  }
  return false;
}

function safeIsExecutable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function mountSpec(source: string, target: string, readonly: boolean): string {
  return `type=bind,source=${source},target=${target}${readonly ? ",readonly" : ""}`;
}

export function buildContainerInvocation(request: RuntimeExecutionRequest, image: string, dockerBinary = "docker"): BuiltRuntimeInvocation {
  const policy = request.policy;
  const env = filterEnvironment(request.env ?? process.env, policy);
  const mounts: string[] = [];
  for (const root of policy.workspaceRoots) mounts.push(mountSpec(root, root, false));
  for (const root of policy.readOnlyPaths ?? []) mounts.push(mountSpec(root, root, true));
  for (const root of policy.writablePaths ?? []) mounts.push(mountSpec(root, root, false));
  const args: string[] = [
    "run",
    "--rm",
    "--init",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    `--pids-limit=${policy.limits.pids}`,
    `--memory=${policy.limits.memoryMb}m`,
    "--cpus=1",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=64m",
    "--network",
    policy.network.mode === "deny" ? "none" : "bridge",
    "--workdir",
    request.cwd,
  ];
  for (const mount of mounts) args.push("--mount", mount);
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) args.push("-e", `${key}=${value}`);
  }
  args.push(image, request.binaryPath, ...request.argv);
  return { backend: "container", command: dockerBinary, args, env, cwd: request.cwd };
}

export function buildBwrapInvocation(request: RuntimeExecutionRequest, bwrapBinary = "bwrap"): BuiltRuntimeInvocation {
  const policy = request.policy;
  const env = filterEnvironment(request.env ?? process.env, policy);
  const args: string[] = ["--die-with-parent", "--unshare-all"];
  if (policy.network.mode === "deny") args.push("--unshare-net");
  else args.push("--share-net");
  for (const systemDir of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/usr/local"]) {
    if (fs.existsSync(systemDir)) args.push("--ro-bind", systemDir, systemDir);
  }
  args.push("--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
  for (const root of policy.workspaceRoots) args.push("--bind", root, root);
  for (const root of policy.readOnlyPaths ?? []) args.push("--ro-bind", root, root);
  for (const root of policy.writablePaths ?? []) args.push("--bind", root, root);
  if (policy.mode === "read_only") {
    // Remount workspace read-only after bind; bwrap supports ro-bind directly, so rebuild roots as ro-bind.
    args.length = 0;
    args.push("--die-with-parent", "--unshare-all");
    if (policy.network.mode === "deny") args.push("--unshare-net");
    else args.push("--share-net");
    for (const systemDir of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/usr/local"]) {
      if (fs.existsSync(systemDir)) args.push("--ro-bind", systemDir, systemDir);
    }
    args.push("--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp");
    for (const root of policy.workspaceRoots) args.push("--ro-bind", root, root);
    for (const root of policy.readOnlyPaths ?? []) args.push("--ro-bind", root, root);
  }
  args.push("--chdir", request.cwd, "--clearenv");
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) args.push("--setenv", key, value);
  }
  args.push("--", request.binaryPath, ...request.argv);
  return { backend: "bwrap", command: bwrapBinary, args, env: {}, cwd: request.cwd };
}

function escapeSeatbeltPath(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildSeatbeltProfile(policy: SandboxPolicy): string {
  const writeRoots = [...policy.workspaceRoots, ...(policy.writablePaths ?? [])];
  const readRoots = policy.readOnlyPaths ?? [];
  const writableRules = writeRoots.map((root) => `(subpath "${escapeSeatbeltPath(root)}")`).join(" ");
  const readOnlyRules = readRoots.map((root) => `(subpath "${escapeSeatbeltPath(root)}")`).join(" ");
  const denyCreds = (policy.credentialDenyPaths ?? []).map((root) => `(subpath "${escapeSeatbeltPath(root)}")`).join(" ");
  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow signal (target self))",
    "(allow sysctl-read)",
    "(allow file-read*)",
    denyCreds ? `(deny file-read* file-write* ${denyCreds})` : "",
    policy.mode === "read_only" ? "" : `(allow file-write* ${writableRules || "(subpath \"/tmp\")"})`,
    "(allow file-write* (subpath \"/tmp\"))",
    policy.network.mode === "deny" ? "(deny network*)" : "(allow network*)",
    readOnlyRules ? `(allow file-read* ${readOnlyRules})` : "",
    "(allow file-read-metadata)",
  ];
  return lines.filter(Boolean).join("\n");
}

export function buildSeatbeltInvocation(request: RuntimeExecutionRequest, sandboxExecBinary = "sandbox-exec"): BuiltRuntimeInvocation {
  const env = filterEnvironment(request.env ?? process.env, request.policy);
  const profile = buildSeatbeltProfile(request.policy);
  return {
    backend: "seatbelt",
    command: sandboxExecBinary,
    args: ["-p", profile, "--", request.binaryPath, ...request.argv],
    env,
    cwd: request.cwd,
  };
}

export function buildHostInvocation(request: RuntimeExecutionRequest): BuiltRuntimeInvocation {
  return {
    backend: "host",
    command: request.binaryPath,
    args: [...request.argv],
    env: filterEnvironment(request.env ?? process.env, request.policy),
    cwd: request.cwd,
  };
}

export function resolveBackend(request: RuntimeExecutionRequest, env: NodeJS.ProcessEnv = process.env): SandboxBackend {
  const requested = request.backend ?? (env.GRIHA_SANDBOX_BACKEND as SandboxBackend | undefined);
  if (requested) {
    // CLI-03: host execution outside policy.mode=host requires BOTH a shadow fallback
    // request AND an explicit operator opt-in GRIHA_SANDBOX_ALLOW_HOST=1.
    if (requested === "host" && request.policy.mode !== "host") {
      const allowHost = request.allowHostFallback === true && env.GRIHA_SANDBOX_ALLOW_HOST === "1";
      if (!allowHost) {
        throw new SandboxUnavailableError("host", "host backend is disabled in enforce mode; set GRIHA_SANDBOX_ALLOW_HOST=1 explicitly");
      }
    }
    return requested;
  }
  if (request.policy.mode === "host") return "host";
  if (process.platform === "linux" && isExecutableOnPath("bwrap", env)) return "bwrap";
  if (process.platform === "darwin" && isExecutableOnPath("sandbox-exec", env)) return "seatbelt";
  if (isExecutableOnPath("docker", env)) return "container";
  if (isExecutableOnPath("podman", env)) return "container";
  if (request.allowHostFallback && env.GRIHA_SANDBOX_ALLOW_HOST === "1") return "host";
  throw new SandboxUnavailableError("container", "no sandbox backend available (bwrap/sandbox-exec/docker); refusing host execution");
}

export function buildInvocation(request: RuntimeExecutionRequest, env: NodeJS.ProcessEnv = process.env): BuiltRuntimeInvocation {
  const backend = resolveBackend(request, env);
  if (request.policy.mode !== "host" && request.policy.network.mode === "allowlist" && !request.networkAllowlistEnforced) {
    throw new SandboxUnavailableError(backend, "network allowlist requires an enforced egress proxy; use network.mode=deny or set networkAllowlistEnforced");
  }
  if (backend === "host") {
    if (request.policy.mode !== "host" && !request.allowHostFallback) {
      throw new SandboxUnavailableError("host", "host backend requires policy.mode=host or allowHostFallback");
    }
    return buildHostInvocation(request);
  }
  if (backend === "bwrap") {
    if (!isExecutableOnPath("bwrap", env)) throw new SandboxUnavailableError("bwrap", "bwrap is not available");
    if (process.platform !== "linux") throw new SandboxUnavailableError("bwrap", "bwrap is only supported on Linux");
    return buildBwrapInvocation(request);
  }
  if (backend === "seatbelt") {
    if (!isExecutableOnPath("sandbox-exec", env)) throw new SandboxUnavailableError("seatbelt", "sandbox-exec is not available");
    if (process.platform !== "darwin") throw new SandboxUnavailableError("seatbelt", "sandbox-exec is only supported on macOS");
    return buildSeatbeltInvocation(request);
  }
  const docker = isExecutableOnPath("docker", env) ? "docker" : isExecutableOnPath("podman", env) ? "podman" : undefined;
  if (!docker) throw new SandboxUnavailableError("container", "docker/podman is not available");
  const image = env.GRIHA_SANDBOX_IMAGE?.trim() || "node:22-bookworm-slim";
  return buildContainerInvocation(request, image, docker);
}
