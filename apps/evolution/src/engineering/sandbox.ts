/** @deprecated W0-4: legacy-адаптер для v2/service.ts. Новый код использует ../codegen/{worktreeSandbox,agentCodegen}. */
import { execFileSync } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";

export interface SandboxResult {
  ok: boolean;
  command: string;
  exit_code: number | null;
  output: string;
  duration_ms: number;
  truncated: boolean;
  timed_out: boolean;
}

const ALLOWED_COMMANDS: Record<string, { cmd: string; args: string[]; env?: Record<string, string> }> = {
  typecheck: { cmd: "npm", args: ["run", "typecheck"] },
  lint: { cmd: "npm", args: ["run", "lint"] },
  unit: { cmd: "npm", args: ["test", "-w", "@griha/evolution"] },
  "evolution-test": { cmd: "npm", args: ["test", "-w", "@griha/evolution"] },
  test: { cmd: "npm", args: ["test"] },
  "git-status": { cmd: "git", args: ["status", "--short"] },
};

export class SandboxRunner {
  constructor(
    private readonly allowedRoot: string,
    private readonly opts: { maxOutputChars?: number; defaultTimeoutMs?: number } = {},
  ) {}

  private resolveCwd(cwd: string): string {
    const root = resolve(this.allowedRoot);
    const target = resolve(cwd);
    const rel = relative(root, target);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("sandbox_cwd_escape");
    return target;
  }

  /** Only controller-defined command IDs are accepted; no shell string from a model. */
  run(cwd: string, commandId: string, opts: { timeoutMs?: number } = {}): SandboxResult {
    const entry = ALLOWED_COMMANDS[commandId];
    if (!entry) return { ok: false, command: commandId, exit_code: null, output: "", duration_ms: 0, truncated: false, timed_out: false };
    const resolvedCwd = this.resolveCwd(cwd);
    const started = Date.now();
    const maxChars = this.opts.maxOutputChars ?? 24_000;
    const timeoutMs = Math.min(Math.max(1000, opts.timeoutMs ?? this.opts.defaultTimeoutMs ?? 120_000), 600_000);
    // Whitelisted environment only: production secrets, tokens and Core DB paths are never provided.
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      LANG: process.env.LANG ?? "C.UTF-8",
      CI: "1",
      NODE_ENV: "test",
    };
    try {
      const stdout = execFileSync(entry.cmd, entry.args, {
        cwd: resolvedCwd,
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
      const output = stdout.slice(0, maxChars);
      return { ok: true, command: `${entry.cmd} ${entry.args.join(" ")}`, exit_code: 0, output, duration_ms: Date.now() - started, truncated: stdout.length > maxChars, timed_out: false };
    } catch (err) {
      const e = err as { status?: number | null; signal?: string; stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
      const text = `${typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? ""}\n${typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") ?? ""}\n${e.message ?? ""}`.trim();
      const timedOut = e.signal === "SIGTERM" || /ETIMEDOUT|timeout/i.test(e.message ?? "");
      return {
        ok: false,
        command: `${entry.cmd} ${entry.args.join(" ")}`,
        exit_code: typeof e.status === "number" ? e.status : null,
        output: text.slice(0, maxChars),
        duration_ms: Date.now() - started,
        truncated: text.length > maxChars,
        timed_out: timedOut,
      };
    }
  }
}
