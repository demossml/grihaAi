import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { CodeWorkspaceService } from "../../src/services/workspace/CodeWorkspaceService.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "# test\n");
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const x = 1;\n");
  fs.writeFileSync(path.join(dir, "binary.bin"), Buffer.from([0, 1, 2]));
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

describe("CodeWorkspaceService", () => {
  it("lists files, reads text, rejects traversal/binary and shows git status/diff", async () => {
    const root = tempRepo();
    const ws = new CodeWorkspaceService(root);
    const files = await ws.listFiles();
    const paths = files.map((f) => f.path);
    assert.ok(paths.includes("README.md"));
    assert.ok(paths.includes("src/index.ts"));
    assert.equal(paths.some((p) => p.startsWith(".git/")), false);

    const read = await ws.readFile("src/index.ts");
    assert.match(read.content, /export const x/);
    assert.equal(read.truncated, false);
    await assert.rejects(() => ws.readFile("../outside.txt"), /escapes workspace/);
    await assert.rejects(() => ws.readFile("binary.bin"), /binary file/);

    fs.writeFileSync(path.join(root, "README.md"), "# changed\n");
    const status = await ws.gitStatus();
    assert.match(status, /README\.md/);
    const diff = await ws.gitDiff("README.md");
    assert.match(diff, /changed/);
  });

  it("creates, lists and removes git worktrees", async () => {
    const root = tempRepo();
    const ws = new CodeWorkspaceService(root);
    const created = await ws.createWorktree("feature-a");
    assert.equal(created.branch, "worktree/feature-a");
    const worktrees = await ws.listWorktrees();
    assert.ok(worktrees.length >= 2);
    assert.ok(worktrees.some((w) => w.branch === "worktree/feature-a"));
    await ws.removeWorktree("feature-a");
    const after = await ws.listWorktrees();
    assert.equal(after.some((w) => w.branch === "worktree/feature-a"), false);
  });
});
