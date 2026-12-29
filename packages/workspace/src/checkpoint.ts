import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export class GitCheckpointError extends Error {
  readonly code: string;
  readonly stderr?: string;
  constructor(code: string, message: string, stderr?: string) {
    super(message);
    this.name = "GitCheckpointError";
    this.code = code;
    this.stderr = stderr;
  }
}

export interface ShadowCheckpointInput {
  workspaceRoot: string;
  shadowDir: string;
  scratchDir: string;
  sessionId: string;
  label: string;
}

export interface ShadowCheckpoint {
  id: string;
  ref: string;
  commit: string;
  tree: string;
  files: string[];
  createdAt: string;
}

export interface RestoreCheckpointInput {
  workspaceRoot: string;
  shadowDir: string;
  scratchDir: string;
  sessionId: string;
  ref: string;
}

export interface RestoreCheckpointResult {
  ref: string;
  tree: string;
  files: string[];
}

export interface CheckpointDiffEntry {
  status: string;
  path: string;
}

export function safeSessionRefSegment(sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return safe || "default";
}

async function git(args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd: options.cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(options.env ?? {}) },
      maxBuffer: 8 * 1024 * 1024,
      encoding: "utf8",
    });
    return stdout.trim();
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string; code?: string | number };
    throw new GitCheckpointError("git_failed", `git ${args[0] ?? ""} failed: ${err.message}`, typeof err.stderr === "string" ? err.stderr : undefined);
  }
}

function ensureShadowRepo(shadowDir: string): void {
  fs.mkdirSync(path.dirname(shadowDir), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(shadowDir, "HEAD"))) {
    fs.mkdirSync(shadowDir, { recursive: true, mode: 0o700 });
    execFileSync("git", ["init", "--bare", shadowDir], {
      cwd: path.dirname(shadowDir),
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: "ignore",
    });
  }
}

// The shadow repo is Griha-internal (bare, refs/griha/...), so commits must not
// depend on the host's git user.name/user.email: without an explicit identity
// `git commit-tree` fails with "Author identity unknown" (BL-02).
const SHADOW_GIT_IDENTITY: Readonly<Record<string, string>> = {
  GIT_AUTHOR_NAME: "Griha Checkpoint",
  GIT_AUTHOR_EMAIL: "checkpoint@griha.local",
  GIT_COMMITTER_NAME: "Griha Checkpoint",
  GIT_COMMITTER_EMAIL: "checkpoint@griha.local",
};

function gitEnv(shadowDir: string, workspaceRoot: string, indexPath: string): NodeJS.ProcessEnv {
  return {
    GIT_DIR: shadowDir,
    GIT_WORK_TREE: workspaceRoot,
    GIT_INDEX_FILE: indexPath,
    ...SHADOW_GIT_IDENTITY,
  };
}

function prepareIndex(shadowDir: string, workspaceRoot: string, indexPath: string): void {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(indexPath)) fs.writeFileSync(indexPath, "", { mode: 0o600 });
  // keep index path writable; read-tree --empty initializes an empty tree when the index has no entries
  if (fs.statSync(indexPath).size === 0) {
    const res = spawnSync("git", ["read-tree", "--empty"], {
      cwd: workspaceRoot,
      env: { ...process.env, ...gitEnv(shadowDir, workspaceRoot, indexPath), GIT_TERMINAL_PROMPT: "0" },
      encoding: "utf8",
    });
    if (res.status !== 0) throw new GitCheckpointError("git_failed", `git read-tree --empty failed: ${res.stderr}`);
  }
}

export async function createShadowCheckpoint(input: ShadowCheckpointInput): Promise<ShadowCheckpoint> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const shadowDir = path.resolve(input.shadowDir);
  const scratchDir = path.resolve(input.scratchDir);
  if (!fs.existsSync(workspaceRoot) || !fs.statSync(workspaceRoot).isDirectory()) throw new GitCheckpointError("workspace_missing", "workspace root is not a directory");
  ensureShadowRepo(shadowDir);
  const session = safeSessionRefSegment(input.sessionId);
  const indexPath = path.join(scratchDir, `${session}.index`);
  prepareIndex(shadowDir, workspaceRoot, indexPath);
  const env = gitEnv(shadowDir, workspaceRoot, indexPath);
  await git(["add", "-A", "--", ".", ":(exclude).git", ":(exclude).griha"], { cwd: workspaceRoot, env });
  const tree = await git(["write-tree"], { cwd: workspaceRoot, env });
  const headRef = `refs/griha/sessions/${session}/HEAD`;
  let parent: string | undefined;
  try {
    parent = await git(["rev-parse", "--verify", `${headRef}^{commit}`], { cwd: workspaceRoot, env });
  } catch {
    parent = undefined;
  }
  const commit = await git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", input.label.slice(0, 200) || "checkpoint"], { cwd: workspaceRoot, env });
  const id = `cp_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
  const ref = `refs/griha/checkpoints/${session}/${id}`;
  await git(["update-ref", ref, commit], { cwd: workspaceRoot, env });
  await git(["update-ref", headRef, commit], { cwd: workspaceRoot, env });
  const filesRaw = await git(["ls-tree", "-r", "--name-only", tree], { cwd: workspaceRoot, env });
  return {
    id,
    ref,
    commit,
    tree,
    files: filesRaw ? filesRaw.split("\n").filter(Boolean) : [],
    createdAt: new Date().toISOString(),
  };
}

export async function restoreShadowCheckpoint(input: RestoreCheckpointInput): Promise<RestoreCheckpointResult> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const shadowDir = path.resolve(input.shadowDir);
  const scratchDir = path.resolve(input.scratchDir);
  ensureShadowRepo(shadowDir);
  const session = safeSessionRefSegment(input.sessionId);
  const indexPath = path.join(scratchDir, `${session}.index`);
  prepareIndex(shadowDir, workspaceRoot, indexPath);
  const env = gitEnv(shadowDir, workspaceRoot, indexPath);
  const tree = await git(["rev-parse", "--verify", `${input.ref}^{tree}`], { cwd: workspaceRoot, env });
  await git(["read-tree", "--reset", "-u", tree], { cwd: workspaceRoot, env });
  const filesRaw = await git(["ls-tree", "-r", "--name-only", tree], { cwd: workspaceRoot, env });
  return { ref: input.ref, tree, files: filesRaw ? filesRaw.split("\n").filter(Boolean) : [] };
}

export async function diffShadowCheckpoints(input: {
  workspaceRoot: string;
  shadowDir: string;
  scratchDir: string;
  sessionId: string;
  fromRef: string;
  toRef: string;
}): Promise<CheckpointDiffEntry[]> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const shadowDir = path.resolve(input.shadowDir);
  const session = safeSessionRefSegment(input.sessionId);
  const indexPath = path.join(path.resolve(input.scratchDir), `${session}.index`);
  ensureShadowRepo(shadowDir);
  prepareIndex(shadowDir, workspaceRoot, indexPath);
  const env = gitEnv(shadowDir, workspaceRoot, indexPath);
  const fromTree = await git(["rev-parse", "--verify", `${input.fromRef}^{tree}`], { cwd: workspaceRoot, env });
  const toTree = await git(["rev-parse", "--verify", `${input.toRef}^{tree}`], { cwd: workspaceRoot, env });
  const raw = await git(["diff", "--name-status", fromTree, toTree], { cwd: workspaceRoot, env });
  if (!raw) return [];
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split(/\t+/);
      return { status: status ?? "M", path: rest.join("\t") };
    });
}

export async function deleteShadowSessionRefs(input: {
  workspaceRoot: string;
  shadowDir: string;
  sessionId: string;
}): Promise<number> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const shadowDir = path.resolve(input.shadowDir);
  const session = safeSessionRefSegment(input.sessionId);
  if (!fs.existsSync(path.join(shadowDir, "HEAD"))) return 0;
  const env = { GIT_DIR: shadowDir };
  const prefix = `refs/griha/checkpoints/${session}/`;
  let refs: string[] = [];
  try {
    const raw = await git(["for-each-ref", "--format=%(refname)", prefix], { cwd: workspaceRoot, env });
    refs = raw.split("\n").filter(Boolean);
  } catch {
    return 0;
  }
  for (const ref of refs) await git(["update-ref", "-d", ref], { cwd: workspaceRoot, env });
  try {
    await git(["update-ref", "-d", `refs/griha/sessions/${session}/HEAD`], { cwd: workspaceRoot, env });
  } catch {
    // already gone
  }
  return refs.length;
}
