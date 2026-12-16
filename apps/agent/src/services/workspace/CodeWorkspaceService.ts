/**
 * Safe coding-workspace primitives (T3 parity backend): confined file listing
 * and reading, git status/diff, and git worktree lifecycle. All file paths are
 * confined to the configured workspace root; commands run with execFile (no
 * shell interpolation).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface WorkspaceFileEntry {
  path: string;
  size: number;
  isDirectory: boolean;
}

export interface WorkspaceExecResult {
  stdout: string;
  stderr: string;
}

export type WorkspaceExec = (
  cmd: string,
  args: string[],
  opts: { cwd: string; timeout?: number },
) => Promise<WorkspaceExecResult>;

export interface WorkspaceWorktree {
  path: string;
  head?: string;
  branch?: string;
  bare?: boolean;
}

const IGNORED_DIRS: Readonly<Record<string, true>> = {
  ".git": true,
  node_modules: true,
  ".turbo": true,
  dist: true,
  ".worktrees": true,
};

async function defaultExec(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeout?: number },
): Promise<WorkspaceExecResult> {
  const result = await execFileAsync(cmd, args, {
    cwd: opts.cwd,
    timeout: opts.timeout ?? 30_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
}

export class CodeWorkspaceService {
  private readonly root: string;
  private readonly exec: WorkspaceExec;

  constructor(root: string, options: { exec?: WorkspaceExec } = {}) {
    this.root = path.resolve(root);
    this.exec = options.exec ?? defaultExec;
  }

  /** Resolve a relative path inside the workspace; reject traversal. */
  resolve(relativePath = ""): string {
    const resolved = path.resolve(this.root, relativePath);
    if (resolved !== this.root && !resolved.startsWith(this.root + path.sep)) {
      throw new Error(`path escapes workspace: ${relativePath}`);
    }
    return resolved;
  }

  private relative(absolute: string): string {
    const rel = path.relative(this.root, absolute);
    return rel.split(path.sep).join("/");
  }

  async listFiles(relativePath = "", limit = 200): Promise<WorkspaceFileEntry[]> {
    const base = this.resolve(relativePath);
    const out: WorkspaceFileEntry[] = [];
    const walk = async (dir: string): Promise<void> => {
      if (out.length >= limit) return;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (out.length >= limit) return;
        if (entry.isDirectory() && IGNORED_DIRS[entry.name] === true) continue;
        const abs = path.join(dir, entry.name);
        const stat = await fs.stat(abs);
        out.push({
          path: this.relative(abs),
          size: stat.size,
          isDirectory: entry.isDirectory(),
        });
        if (entry.isDirectory()) await walk(abs);
      }
    };
    const stat = await fs.stat(base);
    if (stat.isFile()) {
      return [{ path: this.relative(base), size: stat.size, isDirectory: false }];
    }
    await walk(base);
    return out;
  }

  async readFile(relativePath: string, maxBytes = 200_000): Promise<{ path: string; content: string; truncated: boolean }> {
    const abs = this.resolve(relativePath);
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error("not a file");
    const length = Math.min(stat.size, maxBytes);
    const handle = await fs.open(abs, "r");
    try {
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, 0);
      if (buffer.includes(0)) throw new Error("binary file");
      return {
        path: this.relative(abs),
        content: buffer.toString("utf8"),
        truncated: stat.size > maxBytes,
      };
    } finally {
      await handle.close();
    }
  }

  async gitStatus(): Promise<string> {
    const res = await this.exec("git", ["status", "--porcelain"], { cwd: this.root });
    return res.stdout;
  }

  async gitDiff(relativePath?: string): Promise<string> {
    const args = ["diff", "--"];
    if (relativePath) args.push(this.relative(this.resolve(relativePath)));
    const res = await this.exec("git", args, { cwd: this.root });
    return res.stdout;
  }

  async listWorktrees(): Promise<WorkspaceWorktree[]> {
    const res = await this.exec("git", ["worktree", "list", "--porcelain"], { cwd: this.root });
    const results: WorkspaceWorktree[] = [];
    let current: WorkspaceWorktree | null = null;
    for (const line of res.stdout.split("\n")) {
      if (line.startsWith("worktree ")) {
        if (current) results.push(current);
        current = { path: line.slice("worktree ".length) };
      } else if (current && line.startsWith("HEAD ")) {
        current.head = line.slice("HEAD ".length);
      } else if (current && line.startsWith("branch ")) {
        current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
      } else if (current && line === "bare") {
        current.bare = true;
      }
    }
    if (current) results.push(current);
    return results;
  }

  async createWorktree(name: string, baseBranch?: string): Promise<WorkspaceWorktree> {
    const safe = name.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!safe) throw new Error("invalid worktree name");
    const worktreeRoot = path.join(this.root, ".worktrees");
    await fs.mkdir(worktreeRoot, { recursive: true });
    const target = path.join(worktreeRoot, safe);
    const args = ["worktree", "add", "-b", `worktree/${safe}`, target];
    if (baseBranch) args.push(baseBranch);
    await this.exec("git", args, { cwd: this.root });
    return { path: target, branch: `worktree/${safe}` };
  }

  async removeWorktree(name: string): Promise<void> {
    const safe = name.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!safe) throw new Error("invalid worktree name");
    const target = this.resolve(path.join(".worktrees", safe));
    await this.exec("git", ["worktree", "remove", "--force", target], { cwd: this.root });
  }
}
