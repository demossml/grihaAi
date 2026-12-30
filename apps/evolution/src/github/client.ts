/**
 * Phase E — GitHub REST client (fetch only, no extra dependencies).
 * Never targets `main`/`master`: branches created or committed are `evolution/*`.
 */
export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: string;
  html_url: string;
}

export interface GitHubFile {
  path: string;
  content: string;
  sha: string;
}

export interface GitHubClientOptions {
  repo: string;
  token: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
  maxRetries?: number;
}

const FORBIDDEN = new Set(["main", "master"]);

export class GitHubClient {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly retryDelayMs: number;
  private readonly maxRetries: number;

  constructor(private readonly opts: GitHubClientOptions) {
    this.apiBase = (opts.apiBase ?? "https://api.github.com").replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.retryDelayMs = opts.retryDelayMs ?? 300;
    this.maxRetries = opts.maxRetries ?? 3;
  }

  private assertBranch(name: string): void {
    if (!name || FORBIDDEN.has(name) || name.split("/").includes("main") || name.split("/").includes("master")) {
      throw new Error(`Refusing to target ${name || "empty branch"}`);
    }
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.apiBase}${path}`;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.opts.token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        if (res.status === 404) throw Object.assign(new Error(`not_found: ${path}`), { notFound: true });
        if (res.status >= 500 || res.status === 429) {
          lastErr = new Error(`github_${res.status}: ${path}`);
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
            continue;
          }
          throw lastErr;
        }
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`github_${res.status}: ${method} ${path} ${text.slice(0, 200)}`);
        }
        if (res.status === 204) return undefined as T;
        return (await res.json()) as T;
      } catch (err) {
        if ((err as { notFound?: boolean }).notFound) throw err;
        lastErr = err;
        if (attempt >= this.maxRetries) throw err;
        await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("github_request_failed");
  }

  async getDefaultBranch(): Promise<string> {
    const repo = await this.request<{ default_branch: string }>("GET", `/repos/${this.opts.repo}`);
    return repo.default_branch;
  }

  async getBranchSha(branch: string): Promise<string> {
    const ref = await this.request<{ object: { sha: string } }>("GET", `/repos/${this.opts.repo}/git/ref/heads/${branch}`);
    return ref.object.sha;
  }

  async listIssues(filter: { state?: "open" | "closed" | "all"; labels?: string[] } = {}): Promise<GitHubIssue[]> {
    const params = new URLSearchParams({ state: filter.state ?? "open", per_page: "50" });
    if (filter.labels?.length) params.set("labels", filter.labels.join(","));
    const items = await this.request<Array<Record<string, unknown>>>("GET", `/repos/${this.opts.repo}/issues?${params.toString()}`);
    return items
      .filter((i) => !i.pull_request)
      .map((i) => ({
        number: Number(i.number),
        title: String(i.title ?? ""),
        body: String(i.body ?? ""),
        labels: Array.isArray(i.labels)
          ? (i.labels as Array<{ name?: string }>).map((l) => String(l.name ?? "")).filter(Boolean)
          : [],
        state: String(i.state ?? "open"),
        html_url: String(i.html_url ?? ""),
      }));
  }

  async getFile(path: string, ref?: string): Promise<GitHubFile | null> {
    try {
      const data = await this.request<{ content: string; sha: string; path: string }>(
        "GET",
        `/repos/${this.opts.repo}/contents/${path}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`,
      );
      return { path: data.path, sha: data.sha, content: Buffer.from(data.content, "base64").toString("utf8") };
    } catch (err) {
      if ((err as { notFound?: boolean }).notFound) return null;
      throw err;
    }
  }

  async getHeadSha(branch: string): Promise<string> {
    const ref = await this.request<{ object: { sha: string } }>("GET", `/repos/${this.opts.repo}/git/ref/heads/${branch}`);
    return ref.object.sha;
  }

  async createBranch(name: string, fromSha: string): Promise<void> {
    this.assertBranch(name);
    await this.request("POST", `/repos/${this.opts.repo}/git/refs`, { ref: `refs/heads/${name}`, sha: fromSha });
  }

  /** Create blobs → tree → commit → move the branch ref. */
  async commitFiles(branch: string, message: string, files: Record<string, string | null>): Promise<{ commitSha: string }> {
    this.assertBranch(branch);
    const headSha = await this.getHeadSha(branch);
    const headCommit = await this.request<{ tree: { sha: string } }>("GET", `/repos/${this.opts.repo}/git/commits/${headSha}`);
    const tree: Array<{ path: string; mode: string; type: string; sha: string | null }> = [];
    for (const [path, content] of Object.entries(files)) {
      if (content === null) {
        // W3-3: null deletes the path from the tree
        tree.push({ path, mode: "100644", type: "blob", sha: null });
        continue;
      }
      const blob = await this.request<{ sha: string }>("POST", `/repos/${this.opts.repo}/git/blobs`, {
        content,
        encoding: "utf-8",
      });
      tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
    }
    const newTree = await this.request<{ sha: string }>("POST", `/repos/${this.opts.repo}/git/trees`, {
      base_tree: headCommit.tree.sha,
      tree,
    });
    const commit = await this.request<{ sha: string }>("POST", `/repos/${this.opts.repo}/git/commits`, {
      message,
      tree: newTree.sha,
      parents: [headSha],
    });
    await this.request("PATCH", `/repos/${this.opts.repo}/git/refs/heads/${branch}`, { sha: commit.sha });
    return { commitSha: commit.sha };
  }

  async getPullRequest(number: number): Promise<{
    number: number;
    state: string;
    merged: boolean;
    mergeable_state?: string;
    head: { ref: string; sha: string };
    base: { ref: string };
    title: string;
  }> {
    const pr = await this.request<{
      number: number;
      state: string;
      merged?: boolean;
      mergeable_state?: string;
      head: { ref: string; sha: string };
      base: { ref: string };
      title: string;
    }>("GET", `/repos/${this.opts.repo}/pulls/${number}`);
    return {
      number: pr.number,
      state: pr.state,
      merged: Boolean(pr.merged),
      mergeable_state: pr.mergeable_state,
      head: pr.head,
      base: pr.base,
      title: pr.title,
    };
  }

  async mergePullRequest(
    number: number,
    opts: { method?: "merge" | "squash" | "rebase"; sha?: string } = {},
  ): Promise<{ merged: boolean; sha: string; message: string }> {
    const res = await this.request<{ merged?: boolean; sha?: string; message?: string }>(
      "PUT",
      `/repos/${this.opts.repo}/pulls/${number}/merge`,
      { merge_method: opts.method ?? "squash", ...(opts.sha ? { sha: opts.sha } : {}) },
    );
    return { merged: Boolean(res.merged), sha: res.sha ?? "", message: res.message ?? "" };
  }

  async createIssueComment(issueNumber: number, body: string): Promise<{ id: number }> {
    return this.request<{ id: number }>("POST", `/repos/${this.opts.repo}/issues/${issueNumber}/comments`, { body });
  }

  async closeIssue(issueNumber: number): Promise<void> {
    await this.request("PATCH", `/repos/${this.opts.repo}/issues/${issueNumber}`, { state: "closed" });
  }

  async createPullRequest(input: { title: string; head: string; base: string; body: string }): Promise<{ url: string; number: number }> {
    this.assertBranch(input.head); // the PR head is always evolution/*; base may be main
    const pr = await this.request<{ html_url: string; number: number }>("POST", `/repos/${this.opts.repo}/pulls`, {
      title: input.title,
      head: input.head,
      base: input.base,
      body: input.body,
    });
    return { url: pr.html_url, number: pr.number };
  }
}
