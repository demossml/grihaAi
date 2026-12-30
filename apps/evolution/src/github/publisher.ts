import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "../storage/database.js";
import type { AuditLog } from "../security/audit.js";
import { newId } from "../collector/eventModels.js";
import { logger } from "../app/logger.js";
import { RoleGuard } from "../core/roles.js";
import type { GitHubClient } from "./client.js";
import { Outbox } from "./outbox.js";

const BRANCH_RE = /^evolution\/[a-z0-9][a-z0-9\-_./]*$/i;

export class GitHubPublisher {
  published = 0;

  constructor(
    private readonly db: Database,
    private readonly audit: AuditLog,
    private readonly opts: {
      enabled?: boolean;
      branchPrefix?: string;
      localMirror?: string;
      repository?: string;
      client?: GitHubClient;
      outbox?: Outbox;
      baseBranch?: string;
    } = {},
  ) {}

  get stats() {
    return { published: this.published };
  }

  private safeBranch(issueSlug: string): string {
    const slug = issueSlug.toLowerCase().replace(/[^a-z0-9\-_]/g, "-").slice(0, 60);
    const prefix = this.opts.branchPrefix ?? "evolution/";
    const branch = `${prefix}${slug}`.replace(/^\/+|\/+$/g, "");
    if (!BRANCH_RE.test(branch)) throw new Error(`Invalid evolution branch name: ${branch}`);
    if (branch === "main" || branch.split("/").includes("main")) {
      throw new Error("Refusing to target main");
    }
    return branch;
  }


  /** Phase 4: publish a generated patch to an evolution/* branch mirror (never main). */
  publishPatch(opts: {
    requestId: string;
    actor?: "owner" | "agent";
    title: string;
    spec: string;
    diff: string;
    testResult: string;
    files: string[];
  }): Record<string, unknown> {
    new RoleGuard(opts.actor ?? "agent").assert("propose");
    const branch = this.safeBranch(opts.requestId);
    const mirror = this.opts.localMirror ?? "data/github_mirror";
    const target = join(mirror, branch.replace(/\//g, "_"));
    mkdirSync(target, { recursive: true });
    writeFileSync(
      join(target, "PR.md"),
      `# ${opts.title}\n\nBranch: \`${branch}\`\n\n## Spec\n${opts.spec}\n\n## Files\n${opts.files
        .map((f) => "- " + f)
        .join("\n")}\n\n## Test result\n\`\`\`\n${opts.testResult}\n\`\`\`\n`,
      "utf8",
    );
    writeFileSync(join(target, "patch.diff"), opts.diff, "utf8");
    this.published += 1;
    this.audit.record("patch_published", { details: { request_id: opts.requestId, branch } });
    logger.info({ msg: "github.patch_published", request_id: opts.requestId, branch });
    return { requestId: opts.requestId, branch, status: "local_mirror", dir: target };
  }

  publishReport(opts: {
    reportId: string;
    title: string;
    fullReport: string;
    prompt: string;
    commitSha?: string | null;
    issueSlug?: string;
  }): Record<string, unknown> {
    const slug = opts.issueSlug || opts.reportId;
    const branch = this.safeBranch(slug);
    const mirror = this.opts.localMirror ?? "data/github_mirror";
    const target = join(mirror, branch.replace(/\//g, "_"));
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "README.md"), `# ${opts.title}\n\nBranch: \`${branch}\`\n`, "utf8");
    writeFileSync(join(target, "ANALYSIS.md"), opts.fullReport, "utf8");
    writeFileSync(join(target, "PROMPT.md"), opts.prompt, "utf8");
    if (opts.commitSha) {
      writeFileSync(join(target, "BASE_COMMIT.txt"), opts.commitSha, "utf8");
    }

    const pubId = newId("pub");
    let status = "local_only";
    if (this.opts.enabled && this.opts.repository) {
      status = "pending_remote";
      logger.info({
        msg: "github.remote_publish_skipped",
        reason: "GitHub App not configured in this environment",
      });
    }

    this.db.execute(
      `INSERT INTO github_publications
       (publication_id, report_id, repository, branch, commit_sha, publication_status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        pubId,
        opts.reportId,
        this.opts.repository || "local",
        branch,
        opts.commitSha ?? null,
        status,
      ],
    );
    this.audit.record("github_publish", {
      details: {
        publication_id: pubId,
        branch,
        status,
        report_id: opts.reportId,
      },
    });
    this.published += 1;
    logger.info({ msg: "github.published", branch, status, path: target });
    return { publication_id: pubId, branch, status, local_path: target };
  }

  /**
   * Phase E — real push: local artifacts first (same as publishPatch), then
   * branch → commit → PR via GitHubClient. Network failure is queued in the
   * outbox instead of being lost.
   */
  async publishPatchRemote(opts: {
    requestId: string;
    actor?: "owner" | "agent";
    title: string;
    spec: string;
    diff: string;
    testResult: string;
    files: string[];
  }): Promise<Record<string, unknown>> {
    const local = this.publishPatch(opts);
    const branch = String(local.branch);
    if (!this.opts.enabled || !this.opts.client) {
      return { ...local, status: "local_only" };
    }
    const body = `## Spec\n${opts.spec}\n\n## Files\n${opts.files.map((f) => "- " + f).join("\n")}\n\n## Test result\n\`\`\`\n${opts.testResult}\n\`\`\``;
    const files: Record<string, string> = {
      "PR.md": `# ${opts.title}\n\nBranch: \`${branch}\`\n`,
      "patch.diff": opts.diff,
    };
    try {
      const base = this.opts.baseBranch ?? "main";
      const baseSha = await this.opts.client.getHeadSha(base);
      try {
        await this.opts.client.createBranch(branch, baseSha);
      } catch (err) {
        // branch may already exist on retry — continue with the existing ref
        if (!/already exists|422/i.test(String(err))) throw err;
      }
      const { commitSha } = await this.opts.client.commitFiles(branch, `${opts.title} (${opts.requestId})`, files);
      const pr = await this.opts.client.createPullRequest({
        title: opts.title,
        head: branch,
        base,
        body,
      });
      this.audit.record("pr_created", { details: { request_id: opts.requestId, branch, pr_url: pr.url, commit: commitSha } });
      return { ...local, status: "pr_created", pr_url: pr.url, pr_number: pr.number, commit_sha: commitSha };
    } catch (err) {
      this.opts.outbox?.add({ branch, title: opts.title, body, files });
      this.audit.record("github_push_failed", { details: { request_id: opts.requestId, branch, error: String(err).slice(0, 200) } });
      logger.warn({ msg: "github.push_failed_queued", branch, error: String(err).slice(0, 200) });
      return { ...local, status: "queued_outbox" };
    }
  }
}
