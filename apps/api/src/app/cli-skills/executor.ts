import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { RuntimeManager } from "@griha/runtime";
import { defaultSandboxPolicy } from "@griha/runtime";
import type { SandboxBackend, SandboxPolicy } from "@griha/runtime";
import type { SandboxReport } from "@griha/skills";
import type { SkillBrokerCall, SkillBrokerResponse } from "./types.js";

export type SkillSandboxMode = "off" | "shadow" | "enforce";

export interface SkillSandboxExecutorOptions {
  mode?: SkillSandboxMode;
  backend?: SandboxBackend;
  grishHome?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

export interface SkillRunLimits {
  timeoutMs: number;
  memoryMb: number;
  maxOutputBytes: number;
}

export interface SandboxRunResult<T = unknown> {
  ok: boolean;
  result?: T;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut?: boolean;
  cancelled?: boolean;
  paused?: boolean;
  error?: string;
  errorCode?: string;
  sandbox: SandboxReport;
  durationMs: number;
}

export class SkillPauseSignal extends Error {
  readonly paused = true;
  constructor(readonly pending: unknown) {
    super("approval-required");
    this.name = "SkillPauseSignal";
  }
}

export class SkillSandboxUnavailableError extends Error {
  readonly code = "sandbox-unavailable";
  constructor(message: string) {
    super(message);
    this.name = "SkillSandboxUnavailableError";
  }
}

export function resolveSkillSandboxMode(env: NodeJS.ProcessEnv = process.env): SkillSandboxMode {
  const raw = (env.GRIHA_SKILL_SANDBOX ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "shadow" || raw === "enforce") return raw;
  // CLI-03: safe default — refuse to run without a real sandbox backend.
  // Operators opt into host execution explicitly with GRIHA_SKILL_SANDBOX=shadow|off.
  return "enforce";
}

function splitLines(onLine: (line: string) => void): { push: (chunk: Buffer) => void; flush: () => void } {
  let buffer = "";
  return {
    push(chunk: Buffer) {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        if (line.length > 0) onLine(line);
        index = buffer.indexOf("\n");
      }
    },
    flush() {
      const line = buffer.replace(/\r$/, "");
      buffer = "";
      if (line.length > 0) onLine(line);
    },
  };
}

export function buildProgramSource(code: string, input: unknown = {}): string {
  const sourceJson = JSON.stringify(code);
  const inputJson = JSON.stringify(input ?? {});
  return `import readline from "node:readline";

const logs = [];
const pending = new Map();
let callSeq = 0;
let rpcCount = 0;
function write(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  try {
    const msg = JSON.parse(line);
    if (msg && msg.type === "response" && pending.has(msg.requestId)) {
      const entry = pending.get(msg.requestId);
      pending.delete(msg.requestId);
      if (msg.ok) entry.resolve(msg.result);
      else {
        const error = new Error(msg.message || msg.error || "broker_error");
        error.code = msg.errorCode || msg.error || "protocol";
        entry.reject(error);
      }
    }
  } catch {}
});
function rpc(kind, payload) {
  rpcCount += 1;
  const requestId = "r" + (++callSeq);
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject });
    write({ type: "call", requestId, kind, ...payload });
  });
}
const skills = new Proxy(function () {}, {
  get(_target, prop) {
    if (prop === "search") return (query) => rpc("search", { query });
    if (prop === "describe") return (target) => rpc("describe", { target });
    if (prop === "step") return async (name, fn) => {
      const cached = await rpc("step_lookup", { name });
      if (cached && cached.found) return cached.value;
      const value = await fn();
      await rpc("step_record", { name, value });
      return value;
    };
    if (prop === "run") return (snippet, input) => rpc("snippet", { snippet, input: input || {} });
    if (typeof prop !== "string") return undefined;
    return new Proxy(function () {}, {
      get(_inner, operation) {
        if (typeof operation !== "string") return undefined;
        return (args) => rpc("call", { skill: prop, operation, args: args || {} });
      },
    });
  },
});
globalThis.skills = skills;
const __console = {
  log: (...args) => logs.push(args.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(" ")),
  info: (...args) => __console.log(...args),
  warn: (...args) => __console.log(...args),
  error: (...args) => __console.log(...args),
};
const source = ${sourceJson};
const input = ${inputJson};
// new Function/AsyncFunction bodies resolve free variables in the global scope, not module scope.
globalThis.input = input;
const finish = (payload) => {
  process.stdout.write(JSON.stringify(payload) + "\\n", () => {
    try { rl.close(); } catch {}
    process.exit(0);
  });
};
try {
  let __fn;
  try {
    __fn = (new Function("skills", "console", "print", "return (" + source + ");"))(skills, __console, __console.log);
  } catch {
    __fn = new (Object.getPrototypeOf(async function () {}).constructor)("skills", "console", "print", source);
  }
  let __result = typeof __fn === "function" ? await __fn(skills, __console, __console.log) : __fn;
  if (__result === undefined) __result = null;
  if (__result === null && rpcCount === 0) {
    const empty = new Error("Программа завершилась без единого вызова skills.*. Оформи её как async () => { ... return ... } и вызови хотя бы одну операцию/шаг.");
    empty.code = "script_no_calls";
    throw empty;
  }
  const serialized = JSON.stringify(__result);
  if (serialized === undefined) throw new Error("invalid_output");
  finish({ type: "result", ok: true, value: JSON.parse(serialized), logs: logs.slice(0, 200) });
} catch (error) {
  const code = (error && (error.code || error.name)) || "exception";
  finish({
    type: "result",
    ok: false,
    error: code,
    errorCode: code,
    message: error && error.message ? String(error.message) : String(error),
    logs: logs.slice(0, 200),
  });
}
`;
}

export class SkillSandboxExecutor {
  private readonly mode: SkillSandboxMode;
  private readonly backend?: SandboxBackend;
  private readonly env: NodeJS.ProcessEnv;
  /** V4-05 / D15(A): host-фолбэк в shadow только по явному opt-in оператора. */
  private readonly allowHost: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly grishHome: string;
  private readonly now: () => number;

  constructor(opts: SkillSandboxExecutorOptions = {}) {
    this.env = opts.env ?? process.env;
    this.allowHost = this.env.GRIHA_SANDBOX_ALLOW_HOST === "1";
    this.mode = opts.mode ?? resolveSkillSandboxMode(this.env);
    this.backend = opts.backend;
    this.platform = opts.platform ?? process.platform;
    this.grishHome = path.resolve(opts.grishHome ?? this.env.GRISH_AI_HOME?.trim() ?? path.join(homedir(), ".grish-ai"));
    this.now = opts.now ?? Date.now;
  }

  sandboxMode(): SkillSandboxMode {
    return this.mode;
  }

  private safeEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
    return {
      PATH: this.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      LANG: this.env.LANG ?? "C.UTF-8",
      LC_ALL: this.env.LC_ALL ?? "C.UTF-8",
      TMPDIR: this.env.TMPDIR ?? os.tmpdir(),
      NODE_ENV: "production",
      ...extra,
    };
  }

  private credentialDenyPaths(): string[] {
    const candidates = ["secretary.sqlite", "secretary.sqlite-wal", "secretary.sqlite-shm", "secrets.json", "master.key"];
    return candidates.map((file) => path.join(this.grishHome, file)).filter((file) => fs.existsSync(file));
  }

  private buildPolicy(input: { workDir: string; packageDir?: string; limits: SkillRunLimits }): SandboxPolicy {
    return defaultSandboxPolicy(input.workDir, {
      mode: "workspace_write",
      workspaceRoots: [input.workDir],
      ...(input.packageDir ? { readOnlyPaths: [input.packageDir] } : {}),
      credentialDenyPaths: this.credentialDenyPaths(),
      network: { mode: "deny" },
      envAllowlist: ["PATH", "LANG", "LC_ALL", "TMPDIR", "NODE_ENV", "GRIHA_SKILL_BROKER"],
      limits: {
        wallMs: input.limits.timeoutMs,
        memoryMb: input.limits.memoryMb,
        pids: 64,
        maxOutputBytes: input.limits.maxOutputBytes,
      },
    });
  }

  private prepareInvocation(input: {
    workDir: string;
    packageDir?: string;
    script: string;
    args: string[];
    limits: SkillRunLimits;
    brokerEnv?: Record<string, string>;
  }): { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; sandbox: SandboxReport; useShell: false } {
    const policy = this.buildPolicy(input);
    const safeEnv = this.safeEnv({ ...(input.brokerEnv ?? {}) });
    const nodeArgv = [`--max-old-space-size=${Math.max(64, input.limits.memoryMb)}`, input.script, ...input.args];
    const baseLimits = {
      wallMs: input.limits.timeoutMs,
      memoryMb: input.limits.memoryMb,
      maxOutputBytes: input.limits.maxOutputBytes,
    };
    // CLI-15: report what is actually enforced, not what was requested.
    const report = (enforcement: "full" | "partial", backend: SandboxBackend, reasons: string[] = []): SandboxReport => {
      const strict = enforcement === "full" && backend !== "host";
      return {
        mode: strict ? "strict" : "host-fallback",
        enforcement,
        backend,
        filesystem: strict ? "read-only-package+tmp" : "host-readwrite",
        network: strict ? "deny" : "host-bridge-only",
        limits: baseLimits,
        ...(reasons.length ? { reasons } : {}),
      };
    };
    if (this.mode === "off") {
      return {
        command: process.execPath,
        args: nodeArgv,
        env: safeEnv,
        cwd: input.workDir,
        sandbox: report("partial", "host", ["sandbox disabled by GRIHA_SKILL_SANDBOX=off"]),
        useShell: false,
      };
    }
    const manager = new RuntimeManager({ env: this.env });
    try {
      const built = manager.build({
        policy,
        binaryPath: process.execPath,
        argv: nodeArgv,
        cwd: input.workDir,
        env: safeEnv,
        timeoutMs: input.limits.timeoutMs,
        ...(this.backend ? { backend: this.backend } : {}),
        ...(this.mode === "shadow" && this.allowHost ? { allowHostFallback: true } : {}),
      });
      return {
        command: built.command,
        args: built.args,
        env: built.env,
        cwd: built.cwd,
        sandbox: report(built.backend === "host" ? "partial" : "full", built.backend, built.backend === "host" ? ["host fallback backend"] : []),
        useShell: false,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "sandbox unavailable";
      if (this.mode === "enforce" || !this.allowHost) {
        throw new SkillSandboxUnavailableError(message);
      }
      return {
        command: process.execPath,
        args: nodeArgv,
        env: safeEnv,
        cwd: input.workDir,
        sandbox: report("partial", "host", [`sandbox unavailable: ${message}`]),
        useShell: false,
      };
    }
  }

  private isSandboxLaunchFailure(result: SandboxRunResult<unknown>): boolean {
    if (result.ok || result.paused || result.timedOut || result.cancelled) return false;
    const text = `${result.stderr}\n${result.error ?? ""}`;
    return /sandbox_apply|operation not permitted|sandbox.*unavailable|bwrap.*not permitted|bwrap:|seatbelt/i.test(text);
  }

  private async spawnWithProtocol<T>(input: {
    workDir: string;
    packageDir?: string;
    script: string;
    args: string[];
    limits: SkillRunLimits;
    brokerEnv?: Record<string, string>;
    signal?: AbortSignal;
    onCall?: (call: SkillBrokerCall) => Promise<unknown>;
    protocol: "cli" | "program";
  }): Promise<SandboxRunResult<T>> {
    const started = this.now();
    let invocation: ReturnType<SkillSandboxExecutor["prepareInvocation"]>;
    try {
      invocation = this.prepareInvocation(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : "sandbox unavailable";
      return {
        ok: false,
        stdout: "",
        stderr: message,
        exitCode: null,
        error: message,
        errorCode: "sandbox-unavailable",
        sandbox: this.unavailableReport(input.limits, message),
        durationMs: this.now() - started,
      };
    }
    const maxOutput = input.limits.maxOutputBytes + 65_536;
    const attempt = (inv: ReturnType<SkillSandboxExecutor["prepareInvocation"]>, attemptStarted: number): Promise<SandboxRunResult<T>> =>
      new Promise<SandboxRunResult<T>>((resolve) => {
        let settled = false;
        let timedOut = false;
        let cancelled = false;
        let paused = false;
        let stdoutBytes = 0;
        let stderrBytes = 0;
        const stdoutChunks: string[] = [];
        const stderrChunks: string[] = [];
        let finalMessage: Record<string, unknown> | undefined;
        const child = spawn(inv.command, inv.args, {
          cwd: inv.cwd,
          env: { ...inv.env },
          shell: false,
          detached: this.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
        const kill = (): void => {
          try {
            if (child.pid && this.platform !== "win32") process.kill(-child.pid, "SIGKILL");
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
        if (input.signal) {
          if (input.signal.aborted) onAbort();
          else input.signal.addEventListener("abort", onAbort, { once: true });
        }
        const timer = setTimeout(() => {
          timedOut = true;
          kill();
        }, Math.max(100, input.limits.timeoutMs + 500));
        timer.unref?.();
        const respond = (message: SkillBrokerResponse): void => {
          try {
            child.stdin?.write(`${JSON.stringify(message)}\n`);
          } catch {
            /* child may have exited */
          }
        };
        const handleCall = (call: SkillBrokerCall): void => {
          if (!input.onCall) {
            respond({ type: "response", requestId: call.requestId, ok: false, error: "protocol", message: "no broker handler" });
            return;
          }
          void input.onCall(call)
            .then((value) => {
              respond({ type: "response", requestId: call.requestId, ok: true, result: value });
            })
            .catch((error: unknown) => {
              if (error instanceof SkillPauseSignal) {
                paused = true;
                kill();
                return;
              }
              const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "exception";
              respond({
                type: "response",
                requestId: call.requestId,
                ok: false,
                error: code,
                errorCode: code,
                message: error instanceof Error ? error.message : String(error),
              });
            });
        };
        const onStdoutLine = (line: string): void => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            stderrChunks.push(`[stdout] ${line}\n`);
            return;
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            stderrChunks.push(`[stdout] ${line}\n`);
            return;
          }
          const message = parsed as Record<string, unknown>;
          if (message.type === "call") {
            handleCall(message as unknown as SkillBrokerCall);
            return;
          }
          finalMessage = message;
        };
        const stdoutLines = splitLines(onStdoutLine);
        child.stdout.on("data", (chunk: Buffer) => {
          if (stdoutBytes >= maxOutput) return;
          const remaining = maxOutput - stdoutBytes;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          stdoutBytes += slice.length;
          stdoutChunks.push(slice.toString("utf8"));
          stdoutLines.push(slice);
        });
        child.stderr.on("data", (chunk: Buffer) => {
          if (stderrBytes >= maxOutput) return;
          const remaining = maxOutput - stderrBytes;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          stderrBytes += slice.length;
          stderrChunks.push(slice.toString("utf8"));
        });
        child.stdin?.on("error", () => {});
        const finish = (exitCode: number | null, spawnError?: string): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          input.signal?.removeEventListener("abort", onAbort);
          stdoutLines.flush();
          const stderr = stderrChunks.join("").slice(0, maxOutput);
          const stdoutText = stdoutChunks.join("").slice(0, maxOutput);
          const durationMs = this.now() - attemptStarted;
          if (paused) {
            resolve({
              ok: false,
              stdout: stdoutText,
              stderr,
              exitCode,
              paused: true,
              error: "approval-required",
              errorCode: "approval-required",
              sandbox: inv.sandbox,
              durationMs,
            });
            return;
          }
          if (cancelled) {
            resolve({ ok: false, stdout: stdoutText, stderr, exitCode, cancelled: true, error: "abort", errorCode: "abort", sandbox: inv.sandbox, durationMs });
            return;
          }
          if (timedOut) {
            resolve({ ok: false, stdout: stdoutText, stderr, exitCode, timedOut: true, error: "timeout", errorCode: "timeout", sandbox: inv.sandbox, durationMs });
            return;
          }
          if (spawnError) {
            resolve({ ok: false, stdout: stdoutText, stderr, exitCode, error: spawnError, errorCode: "sandbox-unavailable", sandbox: inv.sandbox, durationMs });
            return;
          }
          if (!finalMessage) {
            const errorCode = exitCode === 0 ? "invalid-output" : "exception";
            resolve({
              ok: false,
              stdout: stdoutText,
              stderr,
              exitCode,
              error: stderr.slice(0, 300) || "missing_final_output",
              errorCode,
              sandbox: inv.sandbox,
              durationMs,
            });
            return;
          }
          if (input.protocol === "program") {
            const ok = finalMessage.ok === true;
            const value = finalMessage.value;
            const logs = Array.isArray(finalMessage.logs) ? finalMessage.logs.filter((entry): entry is string => typeof entry === "string") : [];
            resolve({
              ok,
              result: ok ? ({ value, logs } as T) : undefined,
              stdout: stdoutText,
              stderr,
              exitCode,
              ...(ok ? {} : { error: String(finalMessage.message ?? finalMessage.error ?? "exception"), errorCode: String(finalMessage.errorCode ?? finalMessage.error ?? "exception") }),
              sandbox: inv.sandbox,
              durationMs,
            });
            return;
          }
          const ok = finalMessage.ok === true;
          resolve({
            ok,
            result: finalMessage as T,
            stdout: stdoutText,
            stderr,
            exitCode,
            ...(ok ? {} : { error: String(finalMessage.error ?? "exception"), errorCode: String(finalMessage.error ?? "exception") }),
            sandbox: inv.sandbox,
            durationMs,
          });
        };
        child.on("error", (error: NodeJS.ErrnoException) => finish(null, error.message));
        child.on("close", (code) => finish(code));
      });
    const first = await attempt(invocation, started);
    if (invocation.sandbox.backend !== "host" && this.isSandboxLaunchFailure(first)) {
      const launchError = first.error ?? first.stderr.slice(0, 200);
      if (this.mode === "enforce" || !this.allowHost) {
        return {
          ...first,
          ok: false,
          error: `sandbox backend ${invocation.sandbox.backend} failed at launch: ${launchError}`,
          errorCode: "sandbox-unavailable",
          sandbox: { ...invocation.sandbox, enforcement: "partial", reasons: [`sandbox backend ${invocation.sandbox.backend} failed at launch: ${launchError}`] },
        };
      }
    }
    if (this.mode === "shadow" && this.allowHost && invocation.sandbox.backend !== "host" && this.isSandboxLaunchFailure(first)) {
      const fallbackReport: SandboxReport = {
        mode: "host-fallback",
        enforcement: "partial",
        backend: "host",
        filesystem: "host-readwrite",
        network: "host-bridge-only",
        limits: { wallMs: input.limits.timeoutMs, memoryMb: input.limits.memoryMb, maxOutputBytes: input.limits.maxOutputBytes },
        reasons: [`sandbox backend ${invocation.sandbox.backend} failed at launch: ${first.error ?? first.stderr.slice(0, 120)}`],
      };
      const hostInvocation = {
        command: process.execPath,
        args: this.buildNodeArgv(input.script, input.args, input.limits),
        env: this.safeEnv({ ...(input.brokerEnv ?? {}) }),
        cwd: input.workDir,
        sandbox: fallbackReport,
        useShell: false as const,
      };
      return attempt(hostInvocation, started);
    }
    return first;
  }

  private unavailableReport(limits: SkillRunLimits, message: string): SandboxReport {
    return {
      mode: "host-fallback",
      enforcement: "partial",
      backend: "host",
      filesystem: "unavailable",
      network: "host-bridge-only",
      limits: { wallMs: limits.timeoutMs, memoryMb: limits.memoryMb, maxOutputBytes: limits.maxOutputBytes },
      reasons: [message],
    };
  }

  private buildNodeArgv(script: string, args: string[], limits: SkillRunLimits): string[] {
    return [`--max-old-space-size=${Math.max(64, limits.memoryMb)}`, script, ...args];
  }

  private createWorkDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), "griha-skill-"));
  }

  private cleanupWorkDir(dir: string): void {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }

  async runCliOperation(input: {
    packageDir: string;
    entrypoint: string;
    operation: string;
    params: Record<string, unknown>;
    limits: SkillRunLimits;
    signal?: AbortSignal;
    onCall: (call: SkillBrokerCall) => Promise<unknown>;
  }): Promise<SandboxRunResult<Record<string, unknown>>> {
    const workDir = this.createWorkDir();
    try {
      const limitSignals = { ...input.limits };
      return await this.spawnWithProtocol<Record<string, unknown>>({
        workDir,
        packageDir: input.packageDir,
        script: input.entrypoint,
        args: [JSON.stringify({ operation: input.operation, params: input.params })],
        limits: limitSignals,
        brokerEnv: { GRIHA_SKILL_BROKER: "stdio" },
        ...(input.signal ? { signal: input.signal } : {}),
        onCall: input.onCall,
        protocol: "cli",
      });
    } finally {
      this.cleanupWorkDir(workDir);
    }
  }

  async runPackageCommand(input: {
    packageDir: string;
    entrypoint: string;
    args: string[];
    limits: SkillRunLimits;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; output: Record<string, unknown> | null; stdout: string; stderr: string; exitCode: number | null; sandbox: SandboxReport; error?: string; errorCode?: string; durationMs: number }> {
    const workDir = this.createWorkDir();
    try {
      const run = await this.spawnWithProtocol<Record<string, unknown>>({
        workDir,
        packageDir: input.packageDir,
        script: input.entrypoint,
        args: input.args,
        limits: input.limits,
        ...(input.signal ? { signal: input.signal } : {}),
        protocol: "cli",
      });
      let output: Record<string, unknown> | null = null;
      if (run.result) output = run.result;
      else {
        const lastLine = run.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
        if (lastLine) {
          try {
            const parsed = JSON.parse(lastLine) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) output = parsed as Record<string, unknown>;
          } catch {
            /* ignore */
          }
        }
      }
      return {
        ok: run.ok,
        output,
        stdout: run.stdout,
        stderr: run.stderr,
        exitCode: run.exitCode,
        sandbox: run.sandbox,
        ...(run.error ? { error: run.error } : {}),
        ...(run.errorCode ? { errorCode: run.errorCode } : {}),
        durationMs: run.durationMs,
      };
    } finally {
      this.cleanupWorkDir(workDir);
    }
  }

  async runProgram(input: {
    code: string;
    input?: unknown;
    limits: SkillRunLimits;
    signal?: AbortSignal;
    onCall: (call: SkillBrokerCall) => Promise<unknown>;
  }): Promise<SandboxRunResult<{ value: unknown; logs: string[] }>> {
    const workDir = this.createWorkDir();
    try {
      const script = path.join(workDir, "program.mjs");
      fs.writeFileSync(script, buildProgramSource(input.code, input.input), "utf8");
      return await this.spawnWithProtocol<{ value: unknown; logs: string[] }>({
        workDir,
        script,
        args: [],
        limits: input.limits,
        brokerEnv: { GRIHA_SKILL_BROKER: "stdio" },
        ...(input.signal ? { signal: input.signal } : {}),
        onCall: input.onCall,
        protocol: "program",
      });
    } finally {
      this.cleanupWorkDir(workDir);
    }
  }
}

export function randomSkillWorkSuffix(): string {
  return randomUUID().slice(0, 8);
}
