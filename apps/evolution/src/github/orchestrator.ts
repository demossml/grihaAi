/**
 * Waves J–L — the orchestrator that closes the loop:
 *   issues → patch → PR      (pollIssues)
 *   outbox → re-push         (drainOutbox)
 *   merged work → state push (archiveState)
 */
import type { PatchInputFromIssue } from "./reader.js";
import type { Outbox, OutboxEntry } from "./outbox.js";
import type { StateArchiveResult } from "./stateArchive.js";
import type { AutoMerger, AutoMergeInput, AutoMergeResult } from "./autoMerger.js";
import type { AutoDeployer, AutoDeployResult, AfterMergeInput } from "./autoDeployer.js";

export interface GitHubLike {
  getHeadSha(branch: string): Promise<string>;
  createBranch(name: string, fromSha: string): Promise<void>;
  commitFiles(branch: string, message: string, files: Record<string, string>): Promise<{ commitSha: string }>;
  createPullRequest(input: { title: string; head: string; base: string; body: string }): Promise<{ url: string; number: number }>;
}

export interface OrchestratorDeps {
  reader?: { poll(): Promise<PatchInputFromIssue[]> };
  propose?: (input: PatchInputFromIssue) => Promise<{ request: { id: string; status: string; branch?: string }; ok?: boolean; reason?: string }>;
  archive?: { build(opts: { sinceSha?: string; label?: string }): Promise<StateArchiveResult & { contents?: Record<string, string> }> };
  client?: GitHubLike;
  baseBranch?: string;
  audit?: { record(event: string, data?: { details?: Record<string, unknown> }): void };
  /** W3-6: autonomy gate (merge + deploy after a PR is ready). */
  autonomy?: { merger: AutoMerger; deployer: AutoDeployer };
}

export interface FinalizePatchInput extends AutoMergeInput {
  title: string;
  revertBase: Record<string, string | null>;
}

export class EvolutionOrchestrator {
  constructor(private readonly deps: OrchestratorDeps) {}

  /** W3-6: patch ready → policy merge → self-update deploy (with auto-revert on failure). */
  async finalizePatch(input: FinalizePatchInput): Promise<{ merge: AutoMergeResult; deploy?: AutoDeployResult }> {
    if (!this.deps.autonomy) return { merge: { merged: false, outcome: "denied", reason: "autonomy_not_configured" } };
    const merge = await this.deps.autonomy.merger.evaluateAndMerge(input);
    if (!merge.merged || !merge.mergeSha) return { merge };
    const after: AfterMergeInput = { ...input, mergeSha: merge.mergeSha };
    const deploy = await this.deps.autonomy.deployer.afterMerge(after);
    return { merge, deploy };
  }

  /** Polls issues and starts a patch for each unseen one. Never throws on a single patch failure. */
  async pollIssues(): Promise<{ started: Array<{ issue: number; patchId: string; status: string }>; failed: Array<{ issue: number; error: string }> }> {
    const started: Array<{ issue: number; patchId: string; status: string }> = [];
    const failed: Array<{ issue: number; error: string }> = [];
    if (!this.deps.reader || !this.deps.propose) return { started, failed };
    const fresh = await this.deps.reader.poll();
    for (const input of fresh) {
      try {
        const out = await this.deps.propose(input);
        started.push({ issue: input.issue, patchId: out.request.id, status: out.request.status });
        this.deps.audit?.record("github.issue_started", { details: { issue: input.issue, patch_id: out.request.id, status: out.request.status } });
      } catch (err) {
        failed.push({ issue: input.issue, error: String(err).slice(0, 200) });
      }
    }
    return { started, failed };
  }

  /** Re-pushes outbox entries: branch → commit → PR. Leaves failures in the outbox. */
  async drainOutbox(outbox: Outbox): Promise<{ sent: number; failed: number }> {
    const client = this.deps.client;
    if (!client) return { sent: 0, failed: outbox.list().length };
    const base = this.deps.baseBranch ?? "main";
    return outbox.drain(async (e: OutboxEntry) => {
      const sha = await client.getHeadSha(base);
      try {
        await client.createBranch(e.branch, sha);
      } catch (err) {
        if (!/already exists|422/i.test(String(err))) throw err;
      }
      await client.commitFiles(e.branch, e.title, e.files);
      await client.createPullRequest({ title: e.title, head: e.branch, base, body: e.body });
      this.deps.audit?.record("github.outbox_sent", { details: { branch: e.branch } });
    });
  }

  /** Builds the state archive and pushes it to GitHub as a branch (PR to base). */
  async archiveState(opts: { sinceSha?: string; label?: string } = {}): Promise<{ branch: string; pushed: boolean; prUrl?: string }> {
    if (!this.deps.archive) return { branch: "", pushed: false };
    const res = await this.deps.archive.build(opts);
    const files = res.contents ?? {};
    if (!this.deps.client || Object.keys(files).length === 0) {
      return { branch: res.branch, pushed: false };
    }
    const base = this.deps.baseBranch ?? "main";
    const sha = await this.deps.client.getHeadSha(base);
    try {
      await this.deps.client.createBranch(res.branch, sha);
    } catch (err) {
      if (!/already exists|422/i.test(String(err))) throw err;
    }
    await this.deps.client.commitFiles(res.branch, `state archive ${opts.label ?? "self"}`, files);
    const pr = await this.deps.client.createPullRequest({
      title: `State archive: ${opts.label ?? "self"}`,
      head: res.branch,
      base,
      body: "Автоматический архив состояния Evolution (изменения, сессии, отчёты; секреты отфильтрованы).",
    });
    this.deps.audit?.record("state_pushed", { details: { branch: res.branch, pr_url: pr.url } });
    return { branch: res.branch, pushed: true, prUrl: pr.url };
  }
}
