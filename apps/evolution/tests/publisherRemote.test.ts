import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubPublisher } from "../src/github/publisher.js";
import { Outbox } from "../src/github/outbox.js";

function makePublisher(client: Record<string, unknown> | undefined, outboxFile = join(mkdtempSync(join(tmpdir(), "ob-")), "o.jsonl")) {
  const events: string[] = [];
  const audit = { record: (e: string) => events.push(e) };
  const outbox = new Outbox(outboxFile);
  const p = new GitHubPublisher({} as never, audit as never, {
    enabled: true,
    localMirror: mkdtempSync(join(tmpdir(), "mirror-")),
    repository: "o/r",
    client: client as never,
    outbox,
    baseBranch: "main",
  });
  return { p, outbox, events };
}
const patch = { requestId: "p1", title: "T", spec: "S", diff: "+++ a", testResult: "ok", files: ["tests/a.ts"] };

describe("Phase E — remote publish", () => {
  it("push failure goes to the outbox and status queued_outbox", async () => {
    const { p, outbox } = makePublisher({
      getHeadSha: async () => { throw new Error("offline"); },
      createBranch: async () => {}, commitFiles: async () => ({ commitSha: "c" }), createPullRequest: async () => ({ url: "u", number: 1 }),
    });
    const res = await p.publishPatchRemote(patch);
    expect(res.status).toBe("queued_outbox");
    expect(outbox.list()).toHaveLength(1);
    expect(outbox.list()[0].branch).toMatch(/^evolution\//);
  });

  it("creates a PR on success: branch, commit, PR", async () => {
    const calls: string[] = [];
    const { p, events } = makePublisher({
      getHeadSha: async () => "baseSha",
      createBranch: async (name: string, sha: string) => { calls.push(`branch:${name}:${sha}`); },
      commitFiles: async (b: string, m: string, files: Record<string, string>) => { calls.push(`commit:${b}:${Object.keys(files).join(",")}`); return { commitSha: "c1" }; },
      createPullRequest: async (x: { head: string; base: string }) => { calls.push(`pr:${x.head}->${x.base}`); return { url: "https://gh/pr/1", number: 1 }; },
    });
    const res = await p.publishPatchRemote(patch);
    expect(res.status).toBe("pr_created");
    expect(res.pr_url).toBe("https://gh/pr/1");
    expect(calls).toEqual(["branch:evolution/p1:baseSha", "commit:evolution/p1:PR.md,patch.diff", "pr:evolution/p1->main"]);
    expect(events).toContain("pr_created");
  });

  it("without a client it stays local_only", async () => {
    const { p } = makePublisher(undefined);
    const res = await p.publishPatchRemote(patch);
    expect(res.status).toBe("local_only");
  });
});
