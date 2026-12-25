import { spawn } from "node:child_process";
import { buildInvocation, SandboxUnavailableError } from "./command-builders.js";
import { normalizeSandboxPolicy } from "./policy.js";
import type {
  BuiltRuntimeInvocation,
  RuntimeExecutionRequest,
  RuntimeExecutionResult,
  SandboxBackend,
} from "./types.js";

const VIOLATION_PATTERNS: Array<{ kind: string; pattern: RegExp }> = [
  { kind: "read_only_fs", pattern: /read-only file system/i },
  { kind: "permission_denied", pattern: /permission denied|operation not permitted|access denied/i },
  { kind: "network_denied", pattern: /network is unreachable|connection refused|name or service not known|temporary failure in name resolution/i },
  { kind: "sandbox_denied", pattern: /sandbox|seatbelt|bwrap/i },
];

export interface RuntimeManagerOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  platform?: NodeJS.Platform;
  onViolation?: (violation: { kind: string; detail: string; request: RuntimeExecutionRequest }) => void;
}

export class RuntimeManager {
  private readonly env: NodeJS.ProcessEnv;
  private readonly onViolation?: RuntimeManagerOptions["onViolation"];

  constructor(options: RuntimeManagerOptions = {}) {
    this.env = options.env ?? process.env;
    this.onViolation = options.onViolation;
  }

  build(request: RuntimeExecutionRequest): BuiltRuntimeInvocation {
    const policy = normalizeSandboxPolicy(request.policy);
    const normalized: RuntimeExecutionRequest = {
      ...request,
      policy,
      ...(request.allowHostFallback ?? this.env.GRIHA_SANDBOX_ALLOW_HOST === "1" ? { allowHostFallback: true } : {}),
    };
    return buildInvocation(normalized, this.env);
  }

  async execute(request: RuntimeExecutionRequest): Promise<RuntimeExecutionResult> {
    const startedAt = Date.now();
    let built: BuiltRuntimeInvocation;
    try {
      built = this.build(request);
    } catch (error) {
      if (error instanceof SandboxUnavailableError) {
        return {
          ok: false,
          backend: error.backend,
          exitCode: null,
          stdout: "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          durationMs: Date.now() - startedAt,
          violations: [],
          error: error.message,
          errorCode: error.code,
        };
      }
      throw error;
    }
    const normalizedPolicy = normalizeSandboxPolicy(request.policy);
    const normalizedRequest: RuntimeExecutionRequest = {
      ...request,
      policy: normalizedPolicy,
      ...(request.allowHostFallback ?? this.env.GRIHA_SANDBOX_ALLOW_HOST === "1" ? { allowHostFallback: true } : {}),
    };
    const timeoutMs = Math.min(
      request.timeoutMs ?? normalizedPolicy.limits.wallMs,
      normalizedPolicy.limits.wallMs,
    );
    const maxOutput = normalizedPolicy.limits.maxOutputBytes;
    const { promise, resolve } = Promise.withResolvers<RuntimeExecutionResult>();
    {
      let settled = false;
      let timedOut = false;
      let cancelled = false;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let stdoutTruncated = false;
      let stderrTruncated = false;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let timer: NodeJS.Timeout | undefined;
      const child = spawn(built.command, built.args, {
        cwd: built.cwd,
        env: { ...built.env },
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const kill = (): void => {
        try {
          if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      };
      const onAbort = (): void => {
        cancelled = true;
        kill();
      };
      if (request.signal) {
        if (request.signal.aborted) onAbort();
        else request.signal.addEventListener("abort", onAbort, { once: true });
      }
      timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, timeoutMs);
      timer.unref?.();
      child.stdout.on("data", (chunk: Buffer) => {
        if (stdoutBytes >= maxOutput) {
          stdoutTruncated = true;
          return;
        }
        const remaining = maxOutput - stdoutBytes;
        if (chunk.length > remaining) {
          stdoutChunks.push(chunk.subarray(0, remaining));
          stdoutBytes += remaining;
          stdoutTruncated = true;
        } else {
          stdoutChunks.push(chunk);
          stdoutBytes += chunk.length;
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrBytes >= maxOutput) {
          stderrTruncated = true;
          return;
        }
        const remaining = maxOutput - stderrBytes;
        if (chunk.length > remaining) {
          stderrChunks.push(chunk.subarray(0, remaining));
          stderrBytes += remaining;
          stderrTruncated = true;
        } else {
          stderrChunks.push(chunk);
          stderrBytes += chunk.length;
        }
      });
      const finish = (exitCode: number | null, errorCode?: string, errorMessage?: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        const combined = `${stdout}\n${stderr}`;
        const violations = VIOLATION_PATTERNS.filter((item) => item.pattern.test(combined)).map((item) => item.kind);
        for (const kind of violations) {
          this.onViolation?.({ kind, detail: stderr.slice(0, 500) || stdout.slice(0, 500), request: normalizedRequest });
        }
        resolve({
          ok: !errorCode && exitCode === 0 && !timedOut && !cancelled,
          backend: built.backend,
          exitCode,
          stdout,
          stderr,
          stdoutTruncated,
          stderrTruncated,
          durationMs: Date.now() - startedAt,
          ...(timedOut ? { timedOut: true } : {}),
          ...(cancelled ? { cancelled: true } : {}),
          violations,
          ...(errorCode ? { error: errorMessage ?? errorCode, errorCode } : {}),
        });
      };
      child.on("error", (error: NodeJS.ErrnoException) => {
        finish(null, error.code === "ENOENT" ? "runtime_binary_missing" : "runtime_spawn_failed", error.message);
      });
      child.on("close", (code) => finish(code));
    }
    return promise;
  }
}

export function describeBackend(backend: SandboxBackend): string {
  if (backend === "host") return "host (no OS isolation)";
  if (backend === "bwrap") return "bubblewrap namespace sandbox";
  if (backend === "seatbelt") return "macOS Seatbelt sandbox";
  return "container sandbox (docker/podman)";
}
