import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CliToolError, type CliAction } from "./types.js";
import { buildArgv } from "./manifest.js";

const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin";
const INTERNAL_CAPTURE_BYTES = 1_048_576;

export interface CliRunResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  artifacts: Array<{ path: string; size: number }>;
  durationMs: number;
  timedOut?: boolean;
  error?: string;
  errorCode?: string;
  argv?: string[];
  parsed?: unknown;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function assertBinaryInside(installDir: string, binaryPath: string): void {
  const root = path.resolve(installDir);
  const target = path.resolve(binaryPath);
  if (!isInside(root, target)) throw new CliToolError("cli_binary_missing", "binary path escapes the installed version directory");
  if (!fs.existsSync(target)) throw new CliToolError("cli_binary_missing", `binary is missing: ${target}`);
  try {
    fs.accessSync(target, fs.constants.X_OK);
  } catch {
    throw new CliToolError("cli_noexec", `binary is not executable (volume may be mounted noexec): ${target}`);
  }
}

export function buildCliEnv(input: {
  configDir: string;
  tmpDir: string;
  extraEnv?: Record<string, string>;
  baseEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const base = input.baseEnv ?? process.env;
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "TERM", "SHELL"]) {
    if (base[key] !== undefined) env[key] = base[key];
  }
  const nodeDir = path.dirname(process.execPath);
  env.PATH = `${nodeDir}:${base.PATH || DEFAULT_PATH}`;
  env.HOME = input.configDir;
  env.XDG_CONFIG_HOME = path.join(input.configDir, "config");
  env.XDG_CACHE_HOME = path.join(input.configDir, "cache");
  env.XDG_DATA_HOME = path.join(input.configDir, "data");
  env.TMPDIR = input.tmpDir;
  env.TMP = input.tmpDir;
  env.TEMP = input.tmpDir;
  for (const [key, value] of Object.entries(input.extraEnv ?? {})) {
    if (/^[A-Z_][A-Z0-9_]*$/.test(key)) env[key] = value;
  }
  return env;
}

function redactSecretValues(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

function clampOutput(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= maxBytes) return { text, truncated: false };
  return { text: buffer.subarray(0, maxBytes).toString("utf8"), truncated: true };
}

function listArtifacts(workDir: string, maxFiles: number, maxBytes: number): Array<{ path: string; size: number }> {
  const out: Array<{ path: string; size: number }> = [];
  let total = 0;
  const walk = (dir: string): void => {
    if (out.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        continue;
      }
      if (total + size > maxBytes) continue;
      total += size;
      out.push({ path: full, size });
    }
  };
  walk(workDir);
  return out;
}

export interface CliPreparedCommand {
  decision?: "allow" | "prompt" | "forbidden";
  reason?: string;
  backend?: string;
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
}

export type CliPrepareCommand = (input: {
  binaryPath: string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  action: CliAction;
  approvalId?: string;
}) => CliPreparedCommand | Promise<CliPreparedCommand>;

export interface RunCliActionOptions {
  action: CliAction;
  args: Record<string, unknown>;
  binaryPath: string;
  installDir: string;
  runDir: string;
  configDir: string;
  extraEnv?: Record<string, string>;
  secretValues?: readonly string[];
  baseEnv?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  approvalId?: string;
  prepareCommand?: CliPrepareCommand;
}

export async function runCliAction(options: RunCliActionOptions): Promise<CliRunResult> {
  const startedAt = Date.now();
  const { action, binaryPath, installDir, runDir, configDir } = options;
  assertBinaryInside(installDir, binaryPath);
  const { argv } = buildArgv(action, options.args);
  const workDir = path.join(runDir, "work");
  const tmpDir = path.join(runDir, "tmp");
  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  const env = buildCliEnv({ configDir, tmpDir, ...(options.extraEnv ? { extraEnv: options.extraEnv } : {}), ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}) });
  const maxResultBytes = Math.min(1_000_000, Math.max(16_384, action.output?.maxBytes ?? 65_536));
  const timeoutMs = action.timeoutMs ?? 60_000;
  let effectiveBinary = binaryPath;
  let effectiveArgv = argv;
  let effectiveEnv = env;
  if (options.prepareCommand) {
    let prepared: CliPreparedCommand;
    try {
      prepared = await options.prepareCommand({ binaryPath, argv, cwd: workDir, env, action, ...(options.approvalId ? { approvalId: options.approvalId } : {}) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "prepare_command_failed";
      return { ok: false, exitCode: null, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, artifacts: [], durationMs: Math.max(0, Date.now() - startedAt), errorCode: "prepare_command_failed", error: message, argv };
    }
    if (prepared.decision === "forbidden") {
      return { ok: false, exitCode: null, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, artifacts: [], durationMs: Math.max(0, Date.now() - startedAt), errorCode: "execpolicy_forbidden", error: prepared.reason ?? "command blocked by execution policy", argv };
    }
    if (prepared.decision === "prompt" && !options.approvalId) {
      return { ok: false, exitCode: null, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, artifacts: [], durationMs: Math.max(0, Date.now() - startedAt), errorCode: "execpolicy_approval_required", error: prepared.reason ?? "command requires approval", argv };
    }
    if (prepared.command) effectiveBinary = prepared.command;
    if (prepared.args) effectiveArgv = prepared.args;
    if (prepared.env) effectiveEnv = prepared.env;
  }

  return await new Promise<CliRunResult>((resolve) => {
    let stdoutChunks: Buffer[] = [];
    let stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    let timer: NodeJS.Timeout | undefined;
    const child = spawn(effectiveBinary, effectiveArgv, {
      cwd: workDir,
      env: effectiveEnv,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener("abort", onAbort);
    };
    const killChild = (): void => {
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already exited */
        }
      }
    };
    const onAbort = (): void => {
      cancelled = true;
      killChild();
    };
    if (options.signal) {
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }
    timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= INTERNAL_CAPTURE_BYTES) {
        stdoutTruncated = true;
        return;
      }
      const remaining = INTERNAL_CAPTURE_BYTES - stdoutBytes;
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
      if (stderrBytes >= INTERNAL_CAPTURE_BYTES) {
        stderrTruncated = true;
        return;
      }
      const remaining = INTERNAL_CAPTURE_BYTES - stderrBytes;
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
      cleanup();
      const secrets = options.secretValues ?? [];
      const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
      const rawStderr = Buffer.concat(stderrChunks).toString("utf8");
      const stdoutClamped = clampOutput(redactSecretValues(rawStdout, secrets), maxResultBytes);
      const stderrClamped = clampOutput(redactSecretValues(rawStderr, secrets), Math.min(maxResultBytes, 32_768));
      const artifacts = action.artifacts
        ? listArtifacts(workDir, action.artifacts.maxFiles ?? 20, action.artifacts.maxBytes ?? 500 * 1024 * 1024)
        : [];
      let parsed: unknown;
      if (!errorCode && exitCode === 0 && action.output?.format === "json") {
        try {
          parsed = JSON.parse(stdoutClamped.text);
        } catch {
          parsed = undefined;
        }
      }
      resolve({
        ok: !errorCode && exitCode === 0,
        exitCode,
        stdout: stdoutClamped.text,
        stderr: stderrClamped.text,
        stdoutTruncated: stdoutTruncated || stdoutClamped.truncated,
        stderrTruncated: stderrTruncated || stderrClamped.truncated,
        artifacts,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(timedOut ? { timedOut: true } : {}),
        ...(errorCode ? { errorCode, error: errorMessage ?? errorCode } : {}),
        argv: effectiveArgv,
        ...(parsed !== undefined ? { parsed } : {}),
      });
    };
    child.on("error", (error: NodeJS.ErrnoException) => {
      const code = error.code === "EACCES" || error.code === "EPERM" ? "cli_noexec" : error.code === "ENOENT" ? "cli_binary_missing" : "cli_spawn_failed";
      finish(null, code, error.message);
    });
    child.on("close", (code) => {
      if (cancelled) finish(code, "cli_cancelled", "command cancelled");
      else if (timedOut) finish(code, "cli_timeout", `command timed out after ${timeoutMs}ms`);
      else if (code !== 0) finish(code, "cli_exit_nonzero", `command exited with code ${String(code)}`);
      else finish(0);
    });
  });
}

export interface CliProbeResult {
  ok: boolean;
  versionOk: boolean;
  helpOk: boolean;
  version?: string;
  help?: string;
  error?: string;
  errorCode?: string;
}

export function probeCliBinary(input: {
  binaryPath: string;
  installDir: string;
  configDir: string;
  runDir: string;
  baseEnv?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<CliProbeResult> {
  const probe = async (flag: string): Promise<{ ok: boolean; stdout: string; stderr: string; errorCode?: string; error?: string }> => {
    const action: CliAction = {
      name: "cli_probe",
      description: "probe binary version or help",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      argv: [flag],
      risk: "low",
      write: false,
      requiresApproval: false,
      timeoutMs: input.timeoutMs ?? 15_000,
      output: { format: "text", maxBytes: 65_536 },
    };
    if (input.signal?.aborted) return { ok: false, stdout: "", stderr: "", errorCode: "cli_cancelled", error: "command cancelled" };
    const result = await runCliAction({
      action,
      args: {},
      binaryPath: input.binaryPath,
      installDir: input.installDir,
      runDir: input.runDir,
      configDir: input.configDir,
      ...(input.baseEnv ? { baseEnv: input.baseEnv } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return {
      ok: result.ok,
      stdout: result.stdout,
      stderr: result.stderr,
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
  };
  return (async () => {
    const version = await probe("--version");
    const help = await probe("--help");
    const okay = version.ok || help.ok;
    return {
      ok: okay,
      versionOk: version.ok,
      helpOk: help.ok,
      ...(version.stdout.trim() ? { version: version.stdout.trim().slice(0, 2000) } : {}),
      ...(help.stdout.trim() ? { help: help.stdout.trim().slice(0, 60_000) } : {}),
      ...(okay ? {} : { errorCode: version.errorCode ?? help.errorCode ?? "cli_probe_failed", error: version.error ?? help.error ?? "binary did not respond to --version/--help" }),
    };
  })();
}
