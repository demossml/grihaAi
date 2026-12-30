/**
 * Phase F — GitHub issues → patch requests. Open issues labelled `evolution`
 * become patch inputs exactly once (dedupe by issue number, persisted).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { GitHubIssue } from "./client.js";

export interface PatchInputFromIssue {
  issue: number;
  url: string;
  findingId: string;
  title: string;
  spec: string;
  targetPaths: string[];
  acceptanceTest: string;
}

function parseField(body: string, name: string): string | null {
  const m = body.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, "im"));
  return m ? m[1].trim() : null;
}

export function issueToPatchInput(issue: GitHubIssue): PatchInputFromIssue {
  const targets = (parseField(issue.body, "targets") ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    issue: issue.number,
    url: issue.html_url,
    findingId: `GH-${issue.number}`,
    title: issue.title,
    spec: issue.body.trim() || issue.title,
    targetPaths: targets.length ? targets : ["tests/"],
    acceptanceTest: parseField(issue.body, "acceptance") ?? issue.acceptanceFallback ?? "tests/",
  } as PatchInputFromIssue;
}

declare module "./client.js" {
  interface GitHubIssue {
    acceptanceFallback?: string;
  }
}

export class GitHubReader {
  private seen: Set<number>;

  constructor(
    private readonly client: { listIssues(filter?: { state?: "open" | "closed" | "all"; labels?: string[] }): Promise<GitHubIssue[]> },
    private readonly opts: { label?: string; seenFile?: string } = {},
  ) {
    this.seen = new Set();
    if (opts.seenFile && existsSync(opts.seenFile)) {
      try {
        const arr = JSON.parse(readFileSync(opts.seenFile, "utf8")) as number[];
        for (const n of arr) this.seen.add(n);
      } catch {
        /* corrupt file — start over */
      }
    }
  }

  private persist(): void {
    if (!this.opts.seenFile) return;
    mkdirSync(dirname(this.opts.seenFile), { recursive: true });
    writeFileSync(this.opts.seenFile, JSON.stringify([...this.seen]), "utf8");
  }

  /** Returns only issues not seen before (and marks them as seen). */
  async poll(): Promise<PatchInputFromIssue[]> {
    const label = this.opts.label ?? "evolution";
    const issues = await this.client.listIssues({ state: "open", labels: [label] });
    const fresh = issues.filter((i) => !this.seen.has(i.number));
    for (const i of fresh) this.seen.add(i.number);
    if (fresh.length) this.persist();
    return fresh.map(issueToPatchInput);
  }
}
