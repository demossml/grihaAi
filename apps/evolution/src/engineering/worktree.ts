/** @deprecated W0-4: legacy-адаптер для v2/service.ts. Новый код использует ../codegen/{worktreeSandbox,agentCodegen}. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export interface WorktreeInfo {
  path: string;
  branch: string;
  base_commit: string;
}

export class GitWorktreeManager {
  readonly repoRoot: string;
  readonly worktreeRoot: string;

  constructor(opts: { repoRoot: string; worktreeRoot?: string }) {
    this.repoRoot = resolve(opts.repoRoot);
    this.worktreeRoot = resolve(opts.worktreeRoot ?? join(this.repoRoot, "apps/evolution/data/worktrees"));
    mkdirSync(this.worktreeRoot, { recursive: true });
  }

  private git(args: string[], cwd = this.repoRoot): string {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LANG: process.env.LANG ?? "C.UTF-8" },
    }).trim();
  }

  private normalizeBranch(branch: string): string {
    const value = branch.trim();
    if (!/^evolution\/[a-z0-9][a-z0-9\-_./]*$/i.test(value)) throw new Error(`invalid_evolution_branch:${branch}`);
    if (value.split("/").includes("main") || value.split("/").includes("master")) throw new Error("main_branch_forbidden");
    return value;
  }

  private normalizeBase(base: string): string {
    const value = base.trim();
    if (!/^[a-f0-9]{7,64}$/i.test(value)) {
      // Allow refs only when explicitly full ref, never arbitrary option-like strings.
      if (!/^[a-zA-Z0-9._~/-]+$/.test(value) || value.startsWith("-")) throw new Error("invalid_base_ref");
    }
    this.git(["rev-parse", "--verify", `${value}^{commit}`]);
    return value;
  }

  create(input: { baseCommit: string; branch: string }): WorktreeInfo {
    const base = this.normalizeBase(input.baseCommit);
    const branch = this.normalizeBranch(input.branch);
    const dirName = branch.replace(/[^a-zA-Z0-9._-]/g, "_");
    const target = resolve(this.worktreeRoot, dirName);
    const rel = relative(this.worktreeRoot, target);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("worktree_escape");
    if (existsSync(target)) throw new Error("worktree_exists");
    this.git(["worktree", "add", "-b", branch, target, base]);
    return { path: target, branch, base_commit: base };
  }

  remove(worktree: WorktreeInfo, opts: { deleteBranch?: boolean } = {}): void {
    const target = resolve(worktree.path);
    const rel = relative(this.worktreeRoot, target);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("worktree_escape");
    try {
      this.git(["worktree", "remove", "--force", target]);
    } catch {
      rmSync(target, { recursive: true, force: true });
      try { this.git(["worktree", "prune"]); } catch { /* best effort */ }
    }
    if (opts.deleteBranch) {
      try { this.git(["branch", "-D", worktree.branch]); } catch { /* best effort */ }
    }
  }

  changedPaths(worktreePath: string): string[] {
    const tracked = this.git(["diff", "--name-only", "HEAD"], worktreePath)
      .split(/\r?\n/)
      .filter(Boolean);
    const untracked = this.git(["ls-files", "--others", "--exclude-standard"], worktreePath)
      .split(/\r?\n/)
      .filter(Boolean);
    return [...new Set([...tracked, ...untracked])].sort();
  }

  diff(worktreePath: string, staged = false): string {
    try {
      this.git(["add", "-N", "--all"], worktreePath);
    } catch {
      // Best effort: diff still works for tracked files.
    }
    const args = ["diff", "--no-ext-diff", "--unified=3"];
    if (staged) args.push("--cached");
    return this.git(args, worktreePath);
  }

  commitAll(worktreePath: string, message: string): string {
    const changed = this.changedPaths(worktreePath);
    if (changed.length === 0) throw new Error("nothing_to_commit");
    this.git(["add", "--all"], worktreePath);
    this.git(["commit", "-m", message], worktreePath);
    return this.git(["rev-parse", "HEAD"], worktreePath);
  }
}
