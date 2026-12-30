import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { WorktreeSandbox, defaultExec } from "../src/codegen/worktreeSandbox.js";

let repo: string;
let worktrees: string;

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), "evo-repo-"));
  worktrees = mkdtempSync(join(tmpdir(), "evo-wt-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.email", "t@t.local");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node test.js" } }));
  writeFileSync(join(repo, "test.js"), "process.exit(1);\n");
  git("add", "-A");
  git("commit", "-m", "init");
});

describe("Phase B — git worktree sandbox", () => {
  it("creates a worktree on evolution/<id>, runs tests, returns diff, cleans up", async () => {
    const sb = new WorktreeSandbox({ repoRoot: repo, worktreesDir: worktrees, testCmd: ["node", ["test.js"]] });
    const { dir, branch } = await sb.create("p1");
    expect(branch).toBe("evolution/p1");
    expect(existsSync(dir)).toBe(true);
    const before = await sb.runTests("p1");
    expect(before.code).not.toBe(0);
    sb.writeFiles("p1", { "test.js": "process.exit(0);\n" });
    const after = await sb.runTests("p1");
    expect(after.code).toBe(0);
    const diff = await sb.diff("p1");
    expect(diff).toContain("process.exit(0)");
    expect(await sb.changedFiles("p1")).toContain("test.js");
    await sb.cleanup("p1", true);
    expect(existsSync(dir)).toBe(false);
  });

  it("blocks path traversal on write", async () => {
    const sb = new WorktreeSandbox({ repoRoot: repo, worktreesDir: worktrees });
    await sb.create("p2");
    expect(() => sb.writeFiles("p2", { "../evil.txt": "x" })).toThrow(/illegal path/);
    await sb.cleanup("p2", true);
  });

  it("fails cleanly when the base branch does not exist", async () => {
    const sb = new WorktreeSandbox({ repoRoot: repo, worktreesDir: worktrees, baseBranch: "nope", exec: defaultExec });
    await expect(sb.create("p3")).rejects.toThrow(/worktree_add_failed/);
  });
});

describe("W0-2 — linkNodeModules", () => {
  it("symlinks node_modules into a fresh worktree and passes the configured test args", async () => {
    const nm = mkdtempSync(join(tmpdir(), "evo-nm-"));
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const sb = new WorktreeSandbox({
      repoRoot: repo,
      worktreesDir: worktrees,
      linkNodeModules: nm,
      testCmd: ["npm", ["test", "-w", "@griha/evolution"]],
      exec: async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "git") return await defaultExec(cmd, args, repo);
        return { code: 0, output: "ok" };
      },
    });
    const { dir } = await sb.create("p-link");
    expect(existsSync(join(dir, "node_modules"))).toBe(true);
    await sb.runTests("p-link");
    const t = calls.find((c) => c.cmd === "npm");
    expect(t?.args).toEqual(["test", "-w", "@griha/evolution"]);
  });
});
