import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvolutionOrchestrator } from "../src/github/orchestrator.js";
import { Outbox } from "../src/github/outbox.js";

const input = (n: number) => ({
  issue: n, url: `https://gh/issues/${n}`, findingId: `GH-${n}`, title: `Issue ${n}`,
  spec: "spec", targetPaths: ["tests/a.test.ts"], acceptanceTest: "tests/a.test.ts",
});

function fakeClient(log: string[]) {
  return {
    getHeadSha: async (b: string) => { log.push(`head:${b}`); return "sha0"; },
    createBranch: async (n: string) => { log.push(`branch:${n}`); },
    commitFiles: async (b: string, _m: string, files: Record<string, string>) => { log.push(`commit:${b}:${Object.keys(files).join(",")}`); return { commitSha: "c1" }; },
    createPullRequest: async (x: { head: string; base: string }) => { log.push(`pr:${x.head}->${x.base}`); return { url: "https://gh/pr/1", number: 1 }; },
  };
}

describe("Waves J–L — orchestrator closes the loop", () => {
  it("pollIssues starts a patch per unseen issue and isolates failures", async () => {
    const orch = new EvolutionOrchestrator({
      reader: { poll: async () => [input(1), input(2), input(3)] },
      propose: async (i) => {
        if (i.issue === 2) throw new Error("boom");
        return { request: { id: `patch_${i.issue}`, status: "ready_for_review", branch: `evolution/patch_${i.issue}` } };
      },
    });
    const res = await orch.pollIssues();
    expect(res.started).toEqual([
      { issue: 1, patchId: "patch_1", status: "ready_for_review" },
      { issue: 3, patchId: "patch_3", status: "ready_for_review" },
    ]);
    expect(res.failed).toEqual([{ issue: 2, error: "Error: boom" }]);
  });

  it("drainOutbox re-pushes entries as branch → commit → PR and empties the outbox", async () => {
    const log: string[] = [];
    const ob = new Outbox(join(mkdtempSync(join(tmpdir(), "ob-")), "o.jsonl"));
    ob.add({ branch: "evolution/x", title: "T", body: "B", files: { "PR.md": "# x" } });
    const orch = new EvolutionOrchestrator({ client: fakeClient(log), baseBranch: "main" });
    const res = await orch.drainOutbox(ob);
    expect(res).toEqual({ sent: 1, failed: 0 });
    expect(ob.list()).toEqual([]);
    expect(log).toEqual(["head:main", "branch:evolution/x", "commit:evolution/x:PR.md", "pr:evolution/x->main"]);
  });

  it("drainOutbox keeps entries when the client fails", async () => {
    const ob = new Outbox(join(mkdtempSync(join(tmpdir(), "ob-")), "o.jsonl"));
    ob.add({ branch: "evolution/x", title: "T", body: "B", files: {} });
    const orch = new EvolutionOrchestrator({
      client: { getHeadSha: async () => { throw new Error("offline"); }, createBranch: async () => {}, commitFiles: async () => ({ commitSha: "c" }), createPullRequest: async () => ({ url: "u", number: 1 }) },
    });
    const res = await orch.drainOutbox(ob);
    expect(res).toEqual({ sent: 0, failed: 1 });
    expect(ob.list()[0].attempts).toBe(1);
  });

  it("archiveState builds the archive and pushes it as a branch + PR", async () => {
    const log: string[] = [];
    const orch = new EvolutionOrchestrator({
      archive: {
        build: async () => ({ branch: "evolution/state-self-20260101T0000", files: ["state/CHANGES.diff"], commitSha: "c0", redacted: 0, contents: { "state/CHANGES.diff": "diff" } }),
      },
      client: fakeClient(log),
      baseBranch: "main",
    });
    const res = await orch.archiveState({ sinceSha: "shaA", label: "self" });
    expect(res.pushed).toBe(true);
    expect(res.prUrl).toBe("https://gh/pr/1");
    expect(log).toEqual(["head:main", "branch:evolution/state-self-20260101T0000", "commit:evolution/state-self-20260101T0000:state/CHANGES.diff", "pr:evolution/state-self-20260101T0000->main"]);
  });

  it("archiveState without a client keeps the archive local", async () => {
    const orch = new EvolutionOrchestrator({
      archive: { build: async () => ({ branch: "evolution/state-1", files: [], commitSha: "c", redacted: 0, contents: {} }) },
    });
    expect((await orch.archiveState()).pushed).toBe(false);
  });
});

describe("W3-6 — finalizePatch", () => {
  it("merges then deploys when the policy allows", async () => {
    const calls: string[] = [];
    const orch = new EvolutionOrchestrator({
      autonomy: {
        merger: { evaluateAndMerge: async () => ({ merged: true, outcome: "merged", reason: "merged", mergeSha: "m1" }) } as never,
        deployer: { afterMerge: async (x) => { calls.push(`deploy:${x.mergeSha}`); return { deployed: true, toSha: "m1" }; } } as never,
      },
    });
    const res = await orch.finalizePatch({
      patchId: "p1", prNumber: 5, branch: "evolution/p1", title: "t", files: ["docs/x.md"],
      linesChanged: 1, testsPassed: true, tokensUsed: 10, revertBase: { "docs/x.md": "old" },
    });
    expect(res.merge.merged).toBe(true);
    expect(res.deploy).toEqual({ deployed: true, toSha: "m1" });
    expect(calls).toEqual(["deploy:m1"]);
  });

  it("does not deploy when merge needs a human", async () => {
    const deployer = { afterMerge: async () => ({ deployed: true }) };
    const orch = new EvolutionOrchestrator({
      autonomy: {
        merger: { evaluateAndMerge: async () => ({ merged: false, outcome: "human_approval", reason: "outside_auto_merge_paths:x" }) } as never,
        deployer: deployer as never,
      },
    });
    const res = await orch.finalizePatch({
      patchId: "p1", prNumber: 5, branch: "evolution/p1", title: "t", files: ["apps/api/x.ts"],
      linesChanged: 1, testsPassed: true, tokensUsed: 10, revertBase: {},
    });
    expect(res.merge.outcome).toBe("human_approval");
    expect(res.deploy).toBeUndefined();
  });
});
