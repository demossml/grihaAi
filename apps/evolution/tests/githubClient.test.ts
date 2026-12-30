import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubClient } from "../src/github/client.js";
import { Outbox } from "../src/github/outbox.js";

type Call = { url: string; method: string; body?: unknown };

function fakeFetch(routes: Array<{ match: (url: string, method: string) => boolean; status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = routes.find((rt) => rt.match(String(url), method));
    const status = r?.status ?? (r ? 200 : 404);
    const body = r ? r.body : { message: "Not Found" };
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("Phase E — GitHub REST client", () => {
  it("lists issues, skipping pull requests, with labels filter", async () => {
    const { impl, calls } = fakeFetch([
      {
        match: (u) => u.includes("/issues"),
        body: [
          { number: 1, title: "Fix bug", body: "b", labels: [{ name: "evolution" }], state: "open", html_url: "u1" },
          { number: 2, title: "A PR", pull_request: {}, labels: [] },
        ],
      },
    ]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    const issues = await c.listIssues({ labels: ["evolution"] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ number: 1, title: "Fix bug", labels: ["evolution"] });
    expect(calls[0].url).toContain("labels=evolution");
  });

  it("reads a file (base64) and returns null on 404", async () => {
    const { impl } = fakeFetch([
      { match: (u) => u.endsWith("/contents/tests/a.ts"), body: { path: "tests/a.ts", sha: "s", content: Buffer.from("hello").toString("base64") } },
    ]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    expect((await c.getFile("tests/a.ts"))?.content).toBe("hello");
    expect(await c.getFile("missing.ts")).toBeNull();
  });

  it("refuses to create or commit to main", async () => {
    const { impl, calls } = fakeFetch([]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    await expect(c.createBranch("main", "abc")).rejects.toThrow(/Refusing to target main/);
    await expect(c.commitFiles("main", "m", { a: "b" })).rejects.toThrow(/Refusing to target main/);
    expect(calls).toHaveLength(0);
  });

  it("commits files: blob → tree → commit → ref, then opens a PR", async () => {
    const { impl, calls } = fakeFetch([
      { match: (u, m) => u.includes("/git/ref/heads/evolution/p1") && m === "GET", body: { object: { sha: "head1" } } },
      { match: (u) => u.includes("/git/commits/head1"), body: { tree: { sha: "tree0" } } },
      { match: (u, m) => u.endsWith("/git/blobs") && m === "POST", body: { sha: "blob1" } },
      { match: (u, m) => u.endsWith("/git/trees") && m === "POST", body: { sha: "tree1" } },
      { match: (u, m) => u.endsWith("/git/commits") && m === "POST", body: { sha: "commit1" } },
      { match: (u, m) => u.includes("/git/refs/heads/evolution/p1") && m === "PATCH", body: {} },
      { match: (u, m) => u.endsWith("/pulls") && m === "POST", body: { html_url: "https://gh/pr/7", number: 7 } },
    ]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    const { commitSha } = await c.commitFiles("evolution/p1", "msg", { "PR.md": "# hi" });
    expect(commitSha).toBe("commit1");
    const pr = await c.createPullRequest({ title: "t", head: "evolution/p1", base: "main", body: "b" });
    expect(pr).toEqual({ url: "https://gh/pr/7", number: 7 });
    expect(calls.map((x) => `${x.method} ${x.url.replace(/^https:\/\/api\.github\.com/, "")}`)).toEqual([
      "GET /repos/o/r/git/ref/heads/evolution/p1",
      "GET /repos/o/r/git/commits/head1",
      "POST /repos/o/r/git/blobs",
      "POST /repos/o/r/git/trees",
      "POST /repos/o/r/git/commits",
      "PATCH /repos/o/r/git/refs/heads/evolution/p1",
      "POST /repos/o/r/pulls",
    ]);
  });

  it("retries 503 and succeeds on the next attempt", async () => {
    let n = 0;
    const impl = (async () => {
      n += 1;
      if (n === 1) return { ok: false, status: 503, json: async () => ({}), text: async () => "down" } as unknown as Response;
      return { ok: true, status: 200, json: async () => ({ default_branch: "main" }), text: async () => "" } as unknown as Response;
    }) as unknown as typeof fetch;
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl, retryDelayMs: 1 });
    expect(await c.getDefaultBranch()).toBe("main");
    expect(n).toBe(2);
  });

  it("outbox keeps failed pushes and drains them later", async () => {
    const ob = new Outbox(join(mkdtempSync(join(tmpdir(), "evo-ob-")), "outbox.jsonl"));
    ob.add({ branch: "evolution/x", title: "t", body: "b", files: { "PR.md": "# x" } });
    ob.add({ branch: "evolution/y", title: "t2", body: "b2", files: {} });
    expect(ob.list()).toHaveLength(2);
    let failFirst = true;
    const first = await ob.drain(async () => {
      if (failFirst) {
        failFirst = false;
        throw new Error("offline");
      }
    });
    expect(first).toEqual({ sent: 1, failed: 1 });
    expect(ob.list()).toHaveLength(1);
    expect(ob.list()[0].attempts).toBe(1);
    const second = await ob.drain(async () => {});
    expect(second).toEqual({ sent: 1, failed: 0 });
    expect(ob.list()).toHaveLength(0);
  });
});

describe("W3-3 — GitHub client: PR merge / comments / issue close / delete files", () => {
  it("reads a pull request", async () => {
    const { impl, calls } = fakeFetch([
      {
        match: (u) => u.endsWith("/pulls/5"),
        body: { number: 5, state: "open", merged: false, mergeable_state: "clean", head: { ref: "evolution/x", sha: "h1" }, base: { ref: "main" }, title: "T" },
      },
    ]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    const pr = await c.getPullRequest(5);
    expect(pr).toMatchObject({ number: 5, merged: false, head: { ref: "evolution/x", sha: "h1" }, base: { ref: "main" } });
    expect(calls[0].method).toBe("GET");
  });

  it("merges a pull request with squash and returns the merge sha", async () => {
    const { impl, calls } = fakeFetch([
      { match: (u, m) => u.endsWith("/pulls/5/merge") && m === "PUT", body: { merged: true, sha: "m1", message: "ok" } },
    ]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    const res = await c.mergePullRequest(5, { method: "squash", sha: "h1" });
    expect(res).toEqual({ merged: true, sha: "m1", message: "ok" });
    expect(calls[0].body).toEqual({ merge_method: "squash", sha: "h1" });
  });

  it("creates an issue comment and closes the issue", async () => {
    const { impl, calls } = fakeFetch([
      { match: (u, m) => u.endsWith("/issues/12/comments") && m === "POST", body: { id: 99 } },
      { match: (u, m) => u.endsWith("/issues/12") && m === "PATCH", body: { number: 12, state: "closed" } },
    ]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    expect(await c.createIssueComment(12, "merged")).toEqual({ id: 99 });
    await c.closeIssue(12);
    expect(calls[1].method).toBe("PATCH");
    expect(calls[1].body).toEqual({ state: "closed" });
  });

  it("commitFiles with null deletes the path via a null-sha tree entry", async () => {
    const { impl, calls } = fakeFetch([
      { match: (u) => u.includes("/git/ref/heads/evolution/x"), body: { object: { sha: "head1" } } },
      { match: (u) => u.includes("/git/commits/head1"), body: { tree: { sha: "tree1" } } },
      { match: (u) => u.endsWith("/git/trees") && u.includes("/git/") === true, body: { sha: "tree2" } },
      { match: (u) => u.endsWith("/git/commits"), body: { sha: "commit2" } },
      { match: (u, m) => u.endsWith("/git/refs/heads/evolution/x") && m === "PATCH", body: { object: { sha: "commit2" } } },
    ]);
    const c = new GitHubClient({ repo: "o/r", token: "t", fetchImpl: impl });
    await c.commitFiles("evolution/x", "revert", { "a.ts": null });
    const treeCall = calls.find((x) => x.url.endsWith("/git/trees"));
    expect(treeCall?.body).toMatchObject({ tree: [{ path: "a.ts", mode: "100644", type: "blob", sha: null }] });
  });
});
