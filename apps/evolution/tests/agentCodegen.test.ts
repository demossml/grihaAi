import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { AgentCodegen } from "../src/codegen/agentCodegen.js";
import { WorktreeSandbox } from "../src/codegen/worktreeSandbox.js";
import { GitHubPublisher } from "../src/github/publisher.js";
import { SessionStore } from "../src/core/sessions.js";
import { SkillRegistry } from "../src/core/skills.js";
import type { LLMProvider } from "../src/analysis/analyst.js";
import { DEFAULT_PATCH_LIMITS, type PatchLimits } from "../src/codegen/patchPlanner.js";

const LIMITS: PatchLimits = { ...DEFAULT_PATCH_LIMITS, allowedPaths: ["tests/"], forbiddenPaths: ["src/core/"] };
let repo: string;
let worktrees: string;

function scripted(replies: string[]): LLMProvider {
  let i = 0;
  return { complete: async () => ({ text: replies[Math.min(i++, replies.length - 1)], tokens: 12 }) };
}

function makeAgent(replies: string[], opts: { worktrees?: string } = {}) {
  const mirror = mkdtempSync(join(tmpdir(), "evo-mirror-"));
  const sessions = new SessionStore(mkdtempSync(join(tmpdir(), "evo-sess-")));
  const worktree = new WorktreeSandbox({
    repoRoot: repo,
    worktreesDir: opts.worktrees ?? worktrees,
    testCmd: ["node", ["tests/t.test.js"]],
  });
  const publisher = new GitHubPublisher({} as never, { record: () => {} } as never, { localMirror: mirror, branchPrefix: "evolution/" });
  const skills = new SkillRegistry();
  skills.scan([join(process.cwd(), "skills")]);
  const agent = new AgentCodegen({ llm: scripted(replies), worktree, publisher, sessions, skills, limits: LIMITS, maxIterations: 6 });
  return { agent, sessions, worktree, mirror };
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "evo-agent-repo-"));
  worktrees = mkdtempSync(join(tmpdir(), "evo-agent-wt-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.email", "t@t.local");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node tests/t.test.js" } }));
  execFileSync("mkdir", ["-p", join(repo, "tests")]);
  writeFileSync(join(repo, "tests", "t.test.js"), "process.exit(1);\n");
  git("add", "-A");
  git("commit", "-m", "init");
});

const input = {
  findingId: "F-1",
  title: "fix failing test",
  spec: "make tests/t.test.js pass",
  targetPaths: ["tests/t.test.js"],
  acceptanceTest: "tests/t.test.js",
};

describe("Phase C+D — agent codegen (worktree + loop + sessions)", () => {
  it("reads, edits, tests and publishes a PR candidate; steps are in the session", async () => {
    const { agent, sessions } = makeAgent([
      JSON.stringify({ tool: "read_file", args: { path: "tests/t.test.js" } }),
      JSON.stringify({ tool: "write_file", args: { path: "tests/t.test.js", content: "process.exit(0);\n" } }),
      JSON.stringify({ tool: "run_tests", args: {} }),
      JSON.stringify({ done: true, summary: "fixed" }),
    ]);
    const out = await agent.propose(input);
    expect(out.ok).toBe(true);
    expect(out.request.status).toBe("ready_for_review");
    expect(out.files).toEqual(["tests/t.test.js"]);
    expect(out.diff).toContain("process.exit(0)");
    expect(out.pr?.branch).toMatch(/^evolution\//);
    expect(out.sessionId).toBeTruthy();
    const entries = sessions.entries(out.sessionId!);
    expect(entries.some((e) => e.kind === "tool_call")).toBe(true);
    expect(entries[entries.length - 1].role).toBe("summary");
  });

  it("rejects edits outside allowed paths and cleans the worktree", async () => {
    const { agent } = makeAgent([
      JSON.stringify({ tool: "write_file", args: { path: "src/core/x.ts", content: "evil" } }),
      JSON.stringify({ done: true, summary: "done" }),
    ]);
    const out = await agent.propose(input);
    expect(out.ok).toBe(false);
    expect(out.request.status).toBe("failed");
    expect(existsSync(agent["deps"].worktree.dirFor(out.request.id))).toBe(false);
  });

  it("fails when the loop hits max iterations", async () => {
    const { agent } = makeAgent([JSON.stringify({ tool: "read_file", args: { path: "tests/t.test.js" } })]);
    const out = await agent.propose(input);
    expect(out.ok).toBe(false);
    expect(out.request.status).toBe("failed");
  });

  it("returns llm_not_configured without touching the repo", async () => {
    const worktree = new WorktreeSandbox({ repoRoot: repo, worktreesDir: worktrees });
    const agent = new AgentCodegen({ llm: scripted(["{}"]), worktree, limits: LIMITS, llmConfigured: () => false });
    const out = await agent.propose(input);
    expect(out.reason).toBe("llm_not_configured");
  });

  it("remotePublish uses publishPatchRemote (real PR path)", async () => {
    let remoteCalled = 0;
    const worktree = new WorktreeSandbox({ repoRoot: repo, worktreesDir: worktrees, testCmd: ["node", ["tests/t.test.js"]] });
    const agent = new AgentCodegen({
      llm: scripted([
        JSON.stringify({ tool: "write_file", args: { path: "tests/t.test.js", content: "process.exit(0);\n" } }),
        JSON.stringify({ done: true, summary: "fixed" }),
      ]),
      worktree,
      limits: LIMITS,
      maxIterations: 4,
      remotePublish: true,
      publisher: {
        publishPatchRemote: async () => { remoteCalled += 1; return { status: "pr_created", branch: "evolution/x", pr_url: "https://gh/pr/1" }; },
        publishPatch: () => { throw new Error("should not be called"); },
      } as never,
    });
    const out = await agent.propose(input);
    expect(out.ok).toBe(true);
    expect(remoteCalled).toBe(1);
    await worktree.cleanup(out.request.id, true);
  });
});
