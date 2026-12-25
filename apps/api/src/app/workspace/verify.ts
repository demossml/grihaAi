import { defaultSandboxPolicy, RuntimeManager } from "@griha/runtime";

export interface VerifyCommandResult {
  command: string;
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
  skipped?: boolean;
}

export interface EditVerificationResult {
  ok: boolean;
  lint: VerifyCommandResult[];
  test: VerifyCommandResult[];
  issues: string[];
  durationMs: number;
}

export type VerifyCommandRunner = (input: { command: string; cwd: string; timeoutMs: number }) => Promise<VerifyCommandResult>;

const MAX_OUTPUT = 24_000;

function clamp(text: string): string {
  return text.length <= MAX_OUTPUT ? text : `${text.slice(0, MAX_OUTPUT - 1)}…`;
}

export async function runSandboxedVerifyCommand(input: { command: string; cwd: string; timeoutMs: number }): Promise<VerifyCommandResult> {
  const startedAt = Date.now();
  const policy = defaultSandboxPolicy(input.cwd, {
    mode: "workspace_write",
    network: { mode: "deny" },
    limits: { wallMs: Math.min(5 * 60_000, Math.max(1_000, input.timeoutMs)), memoryMb: 512, pids: 128, maxOutputBytes: MAX_OUTPUT },
  });
  const manager = new RuntimeManager({ env: process.env });
  const backend = process.env.GRIHA_SANDBOX_BACKEND?.trim();
  const result = await manager.execute({
    policy,
    ...(backend ? { backend: backend as "host" | "bwrap" | "seatbelt" | "container" } : {}),
    binaryPath: "/bin/sh",
    argv: ["-c", input.command],
    cwd: input.cwd,
    env: process.env,
    timeoutMs: policy.limits.wallMs,
  });
  return {
    command: input.command.slice(0, 500),
    ok: result.ok,
    exitCode: result.exitCode,
    stdout: clamp(result.stdout),
    stderr: clamp(result.stderr),
    durationMs: Date.now() - startedAt,
    ...(result.error ? { error: result.error } : {}),
  };
}

export async function runEditVerification(input: {
  workspaceRoot: string;
  lint: string[];
  test: string[];
  timeoutMs?: number;
  runner?: VerifyCommandRunner;
}): Promise<EditVerificationResult> {
  const startedAt = Date.now();
  const runner = input.runner ?? runSandboxedVerifyCommand;
  const timeoutMs = Math.min(5 * 60_000, Math.max(1_000, input.timeoutMs ?? 60_000));
  const lint: VerifyCommandResult[] = [];
  const test: VerifyCommandResult[] = [];
  const issues: string[] = [];
  for (const command of input.lint.slice(0, 20)) {
    const result = await runner({ command, cwd: input.workspaceRoot, timeoutMs });
    lint.push(result);
    if (!result.ok) issues.push(`lint_failed:${command.slice(0, 120)}`);
  }
  for (const command of input.test.slice(0, 20)) {
    const result = await runner({ command, cwd: input.workspaceRoot, timeoutMs });
    test.push(result);
    if (!result.ok) issues.push(`test_failed:${command.slice(0, 120)}`);
  }
  return { ok: issues.length === 0, lint, test, issues, durationMs: Date.now() - startedAt };
}
