/**
 * Phase I — end-to-end proof of the self-improvement loop:
 * GitHub issue → GitHubReader → AgentCodegen (worktree + agent loop) →
 * tests green → PR (branch + commit + PR via GitHubClient mock).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { AgentCodegen } from "../src/codegen/agentCodegen.js";
import { WorktreeSandbox } from "../src/codegen/worktreeSandbox.js";
import { GitHubPublisher } from "../src/github/publisher.js";
import { GitHubReader } from "../src/github/reader.js";
import { SessionStore } from "../src/core/sessions.js";
import { Outbox } from "../src/github/outbox.js";
import type { LLMProvider } from "../src/analysis/analyst.js";

let repo: string;

const BUGGY = `export function backoff(attempt) {\n  return attempt * 1000; // bug: no cap\n}\n`;
const FIXED = `export function backoff(attempt) {\n  return Math.min(attempt * 1000, 30000); // capped\n}\n`;

function scriptedLLM(replies: Array<Record<string, unknown>>): LLMProvider {
  let i = 0;
  return { complete: async () => ({ text: JSON.stringify(replies[Math.min(i++, replies.length - 1)]), tokens: 15 }) };
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "evo-e2e-repo-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
  git("init", "-b", "main");
  git("config", "user.email", "t@t.local");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", type: "module", scripts: { test: "node --test tests/" } }));
  mkdirSync(join(repo, "apps", "evolution", "src", "plugins"), { recursive: true });
  mkdirSync(join(repo, "apps", "evolution", "tests"), { recursive: true });
  writeFileSync(join(repo, "apps", "evolution", "src", "plugins", "retry.js"), BUGGY);
  writeFileSync(
    join(repo, "apps", "evolution", "tests", "retry.test.js"),
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { backoff } from "../src/plugins/retry.js";\n\ntest("backoff is capped at 30s", () => {\n  assert.equal(backoff(60), 30000);\n});\n`,
  );
  git("add", "-A");
  git("commit", "-m", "init");
});

describe("Phase I — E2E self-improvement loop", () => {
  it("issue → agent edits in worktree → tests green → PR created", async () => {
    const issue = {
      number: 12,
      title: "Cap retry backoff at 30s",
      body: "Retries can grow unbounded.\n\ntargets: apps/evolution/src/plugins/retry.js, apps/evolution/tests/retry.test.js\nacceptance: apps/evolution/tests/retry.test.js",
      labels: ["evolution"],
      state: "open",
      html_url: "https://github.com/o/r/issues/12",
    };
    const reader = new GitHubReader({ listIssues: async () => [issue] });
    const [task] = await reader.poll();
    expect(task.findingId).toBe("GH-12");

    const worktrees = mkdtempSync(join(tmpdir(), "evo-e2e-wt-"));
    const responses = [
      { tool: "search_files", args: { query: "backoff" } },
      { tool: "read_file", args: { path: "apps/evolution/src/plugins/retry.js" } },
      { tool: "write_file", args: { path: "apps/evolution/src/plugins/retry.js", content: FIXED } },
      { tool: "run_tests", args: {} },
      { done: true, summary: "capped backoff at 30s" },
    ];
    const sessions = new SessionStore(mkdtempSync(join(tmpdir(), "evo-e2e-sess-")));
    const worktree = new WorktreeSandbox({ repoRoot: repo, worktreesDir: worktrees, testCmd: ["node", ["--test"]] });

    // fake GitHub client (same surface as GitHubClient)
    const calls: string[] = [];
    const ghClient = {
      getHeadSha: async () => execFileSync("git", ["rev-parse", "main"], { cwd: repo }).toString().trim(),
      createBranch: async (name: string) => { calls.push(`branch:${name}`); },
      commitFiles: async (branch: string, _m: string, files: Record<string, string>) => { calls.push(`commit:${branch}:${Object.keys(files).join(",")}`); return { commitSha: "c_e2e" }; },
      createPullRequest: async (x: { title: string; head: string; base: string }) => { calls.push(`pr:${x.title}:${x.head}->${x.base}`); return { url: "https://github.com/o/r/pull/99", number: 99 }; },
    };
    const outbox = new Outbox(join(mkdtempSync(join(tmpdir(), "evo-e2e-ob-")), "outbox.jsonl"));
    const publisher = new GitHubPublisher({} as never, { record: () => {} } as never, {
      enabled: true, repository: "o/r", branchPrefix: "evolution/",
      localMirror: mkdtempSync(join(tmpdir(), "evo-e2e-mirror-")),
      client: ghClient as never, outbox, baseBranch: "main",
    });

    const agent = new AgentCodegen({ llm: scriptedLLM(responses), worktree, publisher, sessions, maxIterations: 8 });
    const out = await agent.propose({
      findingId: task.findingId,
      title: task.title,
      spec: task.spec,
      targetPaths: task.targetPaths,
      acceptanceTest: task.acceptanceTest,
    });

    expect(out.ok).toBe(true);
    expect(out.request.status).toBe("ready_for_review");
    expect(out.files).toEqual(["apps/evolution/src/plugins/retry.js"]);
    expect(out.diff).toContain("Math.min(attempt * 1000, 30000)");
    expect(out.testOutput.length).toBeGreaterThan(0);
    expect(existsSync(worktree.dirFor(out.request.id))).toBe(true);
    expect(sessions.entries(out.sessionId!).length).toBeGreaterThan(4);

    const pr = await publisher.publishPatchRemote({
      requestId: out.request.id,
      title: out.request.title,
      spec: out.request.spec,
      diff: out.diff,
      testResult: out.testOutput.slice(-2000),
      files: out.files,
    });
    expect(pr.status).toBe("pr_created");
    expect(pr.pr_url).toBe("https://github.com/o/r/pull/99");
    expect(calls[0]).toMatch(/^branch:evolution\/patch_/);
    expect(calls[1]).toMatch(/^commit:evolution\/patch_.*:PR\.md,patch\.diff$/);
    expect(calls[2]).toMatch(/^pr:Cap retry backoff at 30s:evolution\/patch_.*->main$/);
    await worktree.cleanup(out.request.id, true);
  });
});
