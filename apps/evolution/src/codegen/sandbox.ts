/**
 * Phase 4 — BUILD + TEST in a sandbox: writes generated files into a workdir,
 * enforces path/line limits and runs the test command. No prod secrets, no main.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DEFAULT_PATCH_LIMITS, countChangedLines, pathAllowed, type PatchLimits } from "./patchPlanner.js";

const pexec = promisify(execFile);

export type Executor = (
  cmd: string,
  args: string[],
  cwd: string,
) => Promise<{ code: number; output: string }>;

export interface SandboxResult {
  ok: boolean;
  reason?: string;
  filesChanged: number;
  linesChanged: number;
  testOutput: string;
}

const defaultExec: Executor = async (cmd, args, cwd) => {
  try {
    const { stdout, stderr } = await pexec(cmd, args, { cwd, timeout: 120_000 });
    return { code: 0, output: `${stdout}${stderr}` };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
};

export class SandboxRunner {
  constructor(
    private readonly opts: {
      workdir: string;
      limits?: PatchLimits;
      exec?: Executor;
      testsCmd?: string;
      testsArgs?: string[];
    },
  ) {}

  private get limits(): PatchLimits {
    return this.opts.limits ?? DEFAULT_PATCH_LIMITS;
  }

  validate(files: Record<string, string>): { ok: boolean; reason?: string } {
    const paths = Object.keys(files);
    if (paths.length === 0) return { ok: false, reason: "empty patch" };
    if (paths.length > this.limits.maxFiles) {
      return { ok: false, reason: `too many files: ${paths.length} > ${this.limits.maxFiles}` };
    }
    for (const p of paths) {
      if (p.includes("..") || p.startsWith("/")) return { ok: false, reason: `illegal path: ${p}` };
      if (!pathAllowed(p, this.limits)) return { ok: false, reason: `path not allowed: ${p}` };
    }
    const lines = countChangedLines(files);
    if (lines > this.limits.maxLines) {
      return { ok: false, reason: `too many lines: ${lines} > ${this.limits.maxLines}` };
    }
    return { ok: true };
  }

  async applyAndTest(requestId: string, files: Record<string, string>): Promise<SandboxResult> {
    const check = this.validate(files);
    if (!check.ok) {
      return { ok: false, reason: check.reason, filesChanged: 0, linesChanged: 0, testOutput: "" };
    }
    const dir = resolve(this.opts.workdir, requestId);
    for (const [rel, content] of Object.entries(files)) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
    const exec = this.opts.exec ?? defaultExec;
    const cmd = this.opts.testsCmd ?? "npx";
    const args = this.opts.testsArgs ?? ["vitest", "run"];
    const res = await exec(cmd, args, dir);
    return {
      ok: res.code === 0,
      reason: res.code === 0 ? undefined : "tests failed",
      filesChanged: Object.keys(files).length,
      linesChanged: countChangedLines(files),
      testOutput: res.output.slice(0, 4000),
    };
  }
}
