/**
 * Phase B — real sandbox = git worktree off the repository.
 *
 * `create()` adds a worktree on a fresh `evolution/<id>` branch from the base
 * branch; the agent edits files there, tests run there, `diff()` returns the
 * git diff. Cleanup removes the worktree (and optionally the branch).
 */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const pexec = promisify(execFile);

export interface ExecResult {
  code: number;
  output: string;
}

export type Exec = (cmd: string, args: string[], cwd: string) => Promise<ExecResult>;

export const defaultExec: Exec = async (cmd, args, cwd) => {
  try {
    const { stdout, stderr } = await pexec(cmd, args, { cwd, timeout: 300_000, maxBuffer: 8 * 1024 * 1024 });
    return { code: 0, output: `${stdout}${stderr}` };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
};

export interface WorktreeSandboxOptions {
  repoRoot: string;
  worktreesDir: string;
  baseBranch?: string;
  exec?: Exec;
  /** e.g. ["npm", ["ci", "--no-audit", "--no-fund"]] — run once per worktree before tests */
  install?: [string, string[]];
  /** e.g. ["npm", ["test"]] */
  testCmd?: [string, string[]];
  /** W0-2: existing node_modules dir to symlink into the worktree */
  linkNodeModules?: string;
}

export class WorktreeSandbox {
  private readonly exec: Exec;
  private readonly base: string;

  constructor(private readonly opts: WorktreeSandboxOptions) {
    this.exec = opts.exec ?? defaultExec;
    this.base = opts.baseBranch ?? "main";
  }

  dirFor(patchId: string): string {
    const safe = patchId.replace(/[^a-zA-Z0-9._-]/g, "-");
    return resolve(this.opts.worktreesDir, safe);
  }

  branchFor(patchId: string): string {
    const safe = patchId.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 60);
    return `evolution/${safe}`;
  }

  async create(patchId: string): Promise<{ dir: string; branch: string }> {
    const dir = this.dirFor(patchId);
    const branch = this.branchFor(patchId);
    mkdirSync(this.opts.worktreesDir, { recursive: true });
    // Reuse an existing worktree (retry after a failed attempt).
    if (!existsSync(dir)) {
      const r = await this.exec("git", ["worktree", "add", "-b", branch, dir, this.base], this.opts.repoRoot);
      if (r.code !== 0) throw new Error(`worktree_add_failed: ${r.output.slice(0, 500)}`);
    }
    if (this.opts.linkNodeModules && existsSync(this.opts.linkNodeModules) && !existsSync(join(dir, "node_modules"))) {
      try { symlinkSync(this.opts.linkNodeModules, join(dir, "node_modules")); } catch { /* already linked / race */ }
    }
    if (this.opts.install) {
      const [cmd, args] = this.opts.install;
      const r = await this.exec(cmd, args, dir);
      if (r.code !== 0) throw new Error(`install_failed: ${r.output.slice(0, 500)}`);
    }
    return { dir, branch };
  }

  writeFiles(patchId: string, files: Record<string, string>): void {
    const dir = this.dirFor(patchId);
    for (const [rel, content] of Object.entries(files)) {
      if (rel.includes("..") || rel.startsWith("/")) throw new Error(`illegal path: ${rel}`);
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
  }

  readFile(patchId: string, rel: string): string | null {
    const target = join(this.dirFor(patchId), rel);
    return existsSync(target) ? readFileSync(target, "utf8") : null;
  }

  async runTests(patchId: string, args?: string[]): Promise<ExecResult> {
    const [cmd, baseArgs] = this.opts.testCmd ?? ["npm", ["test"]];
    return this.exec(cmd, [...baseArgs, ...(args ?? [])], this.dirFor(patchId));
  }

  /** Full diff of the worktree against the base branch (tracked + new files). */
  async diff(patchId: string): Promise<string> {
    await this.exec("git", ["add", "-A"], this.dirFor(patchId));
    const r = await this.exec("git", ["diff", "--cached"], this.dirFor(patchId));
    return r.output;
  }

  async changedFiles(patchId: string): Promise<string[]> {
    await this.exec("git", ["add", "-A"], this.dirFor(patchId));
    const r = await this.exec("git", ["diff", "--cached", "--name-only"], this.dirFor(patchId));
    return r.output.split("\n").map((s) => s.trim()).filter(Boolean);
  }

  async cleanup(patchId: string, removeBranch = false): Promise<void> {
    const dir = this.dirFor(patchId);
    if (existsSync(dir)) {
      await this.exec("git", ["worktree", "remove", "--force", dir], this.opts.repoRoot);
    }
    if (removeBranch) {
      await this.exec("git", ["branch", "-D", this.branchFor(patchId)], this.opts.repoRoot);
    }
  }
}
