/**
 * Generic external coding-harness adapter (Claude Code, Codex, OpenCode, …).
 *
 * The harness process receives the prompt on stdin and returns its final text
 * on stdout. Capabilities are declared, never guessed; health checks are
 * passive and never spawn a process.
 */
import { spawn } from "node:child_process";
import {
  DEFAULT_CAPABILITIES,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderPromptRequest,
  type ProviderPromptResult,
} from "./types.js";

export interface HarnessRunInput {
  command: string;
  args: string[];
  input: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface HarnessRunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export type HarnessRunFn = (input: HarnessRunInput) => Promise<HarnessRunResult>;

export interface CliHarnessAdapterOptions {
  id: string;
  kind: string;
  command: string;
  args?: string[];
  configured?: boolean;
  capabilities?: Partial<ProviderCapabilities>;
  timeoutMs?: number;
  runFn?: HarnessRunFn;
}

const defaultRun: HarnessRunFn = (input) =>
  new Promise<HarnessRunResult>((resolve, reject) => {
    const child = spawn(input.command, input.args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(new Error(`harness timeout after ${input.timeoutMs}ms`));
    }, input.timeoutMs);
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(new Error("harness aborted"));
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, stderr, code });
    });
    child.stdin.write(input.input);
    child.stdin.end();
  });

export class CliHarnessAdapter implements ProviderAdapter {
  readonly id: string;
  readonly kind: string;
  readonly capabilities: ProviderCapabilities;
  private readonly options: CliHarnessAdapterOptions;
  private readonly runFn: HarnessRunFn;

  constructor(options: CliHarnessAdapterOptions) {
    this.options = options;
    this.id = options.id;
    this.kind = options.kind;
    this.capabilities = {
      ...DEFAULT_CAPABILITIES,
      tools: true,
      ...options.capabilities,
    };
    this.runFn = options.runFn ?? defaultRun;
  }

  async prompt(request: ProviderPromptRequest): Promise<ProviderPromptResult> {
    if (!this.options.configured) {
      throw new Error(`harness ${this.id} is not configured`);
    }
    const input = request.messages
      .map((m) => (m.role === "system" ? `[system]\n${m.content}` : m.content))
      .join("\n\n");
    const result = await this.runFn({
      command: this.options.command,
      args: this.options.args ?? [],
      input,
      timeoutMs: this.options.timeoutMs ?? 120_000,
      signal: request.signal,
    });
    if (result.code !== 0) {
      throw new Error(
        `harness ${this.id} exited with code ${result.code}: ${result.stderr.slice(0, 200)}`,
      );
    }
    return { text: result.stdout.trim() };
  }

  async healthCheck(): Promise<{ ok: boolean; status: "configured" | "not_configured"; passive: true }> {
    return {
      ok: this.options.configured === true,
      status: this.options.configured ? "configured" : "not_configured",
      passive: true,
    };
  }
}

export function createCliHarnessAdapter(options: CliHarnessAdapterOptions): CliHarnessAdapter {
  return new CliHarnessAdapter(options);
}
