import type { ExecDecision } from "@griha/policy";

export type SandboxMode = "read_only" | "workspace_write" | "host";
export type NetworkMode = "deny" | "allowlist";
export type SandboxBackend = "host" | "bwrap" | "seatbelt" | "container";

export interface SandboxLimits {
  wallMs: number;
  cpuMs?: number;
  memoryMb: number;
  pids: number;
  maxOutputBytes: number;
}

export interface SandboxNetworkPolicy {
  mode: NetworkMode;
  allowHosts?: string[];
}

export interface SandboxPolicy {
  version: 1;
  mode: SandboxMode;
  workspaceRoots: string[];
  readOnlyPaths?: string[];
  writablePaths?: string[];
  network: SandboxNetworkPolicy;
  envAllowlist?: string[];
  credentialDenyPaths?: string[];
  limits: SandboxLimits;
}

export interface RuntimeExecutionRequest {
  policy: SandboxPolicy;
  backend?: SandboxBackend;
  binaryPath: string;
  argv: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  allowHostFallback?: boolean;
  /** Set by a caller that already enforces network allowlist (e.g. an egress proxy). */
  networkAllowlistEnforced?: boolean;
}

export interface BuiltRuntimeInvocation {
  backend: SandboxBackend;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export interface RuntimeExecutionResult {
  ok: boolean;
  backend: SandboxBackend;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
  timedOut?: boolean;
  cancelled?: boolean;
  violations: string[];
  error?: string;
  errorCode?: string;
}

export interface RuntimeViolation {
  id: string;
  tenantId: string;
  runtimeId?: string;
  kind: string;
  path?: string;
  detail: string;
  createdAt: string;
}

export interface RuntimeProfileRecord {
  id: string;
  tenantId: string;
  name: string;
  policy: SandboxPolicy;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RuntimeInstanceRecord {
  id: string;
  tenantId: string;
  userId: string;
  conversationId?: string;
  workspaceId?: string;
  profileId: string;
  backend: SandboxBackend;
  status: "active" | "released" | "failed";
  workDir: string;
  createdAt: string;
  lastUsedAt: string;
  releasedAt?: string;
  error?: string;
}

export interface PolicyDecisionSummary {
  decision: ExecDecision;
  risk: number;
  reasons: string[];
}
