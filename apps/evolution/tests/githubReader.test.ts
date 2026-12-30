import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubReader, issueToPatchInput } from "../src/github/reader.js";

const issue = (n: number, body = "targets: tests/a.test.ts\nacceptance: tests/a.test.ts") => ({
  number: n,
  title: `Issue ${n}`,
  body,
  labels: ["evolution"],
  state: "open",
  html_url: `https://gh/issues/${n}`,
});

describe("Phase F — GitHub issues → patch input", () => {
  it("maps issue fields to a patch input", () => {
    const input = issueToPatchInput(issue(4));
    expect(input).toMatchObject({
      issue: 4,
      findingId: "GH-4",
      title: "Issue 4",
      targetPaths: ["tests/a.test.ts"],
      acceptanceTest: "tests/a.test.ts",
    });
  });

  it("polls only unseen issues, dedupes across restarts via seen file", async () => {
    const seenFile = join(mkdtempSync(join(tmpdir(), "evo-seen-")), "seen.json");
    const client = { listIssues: async () => [issue(1), issue(2)] };
    const r1 = new GitHubReader(client, { seenFile });
    expect((await r1.poll()).map((i) => i.issue)).toEqual([1, 2]);
    expect(await r1.poll()).toEqual([]);

    const r2 = new GitHubReader({ listIssues: async () => [issue(2), issue(3)] }, { seenFile });
    expect((await r2.poll()).map((i) => i.issue)).toEqual([3]);
  });

  it("passes the label filter", async () => {
    let label: string | undefined;
    const r = new GitHubReader({ listIssues: async (f) => { label = f?.labels?.[0]; return []; } }, { label: "grisha" });
    await r.poll();
    expect(label).toBe("grisha");
  });
});
