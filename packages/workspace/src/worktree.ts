import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd, timeout: 30_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return stdout.trim();
}

export async function isGitRepository(root: string): Promise<boolean> {
  try {
    await git(["rev-parse", "--is-inside-work-tree"], root);
    return true;
  } catch {
    return false;
  }
}

export async function createGitWorktree(input: { repoRoot: string; worktreePath: string; branch: string }): Promise<{ path: string; branch: string }> {
  const repoRoot = path.resolve(input.repoRoot);
  const worktreePath = path.resolve(input.worktreePath);
  if (worktreePath !== repoRoot && !worktreePath.startsWith(`${repoRoot}${path.sep}`)) throw new Error("worktree_outside_repo");
  if (!(await isGitRepository(repoRoot))) throw new Error("not_a_git_repository");
  if (fs.existsSync(worktreePath)) throw new Error("worktree_path_exists");
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  await git(["worktree", "add", "-b", input.branch, worktreePath], repoRoot);
  return { path: worktreePath, branch: input.branch };
}

export async function removeGitWorktree(input: { repoRoot: string; worktreePath: string }): Promise<void> {
  const repoRoot = path.resolve(input.repoRoot);
  const worktreePath = path.resolve(input.worktreePath);
  await git(["worktree", "remove", "--force", worktreePath], repoRoot);
}
