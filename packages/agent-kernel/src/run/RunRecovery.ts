import type { RunGraphPersistence, RunRecord } from "./RunPersistence.js";

export interface RecoveryReport {
  readonly released: readonly string[];
  readonly resetNodes: readonly string[];
  readonly manualReview: readonly string[];
}

export class RunRecovery {
  constructor(private readonly persistence: RunGraphPersistence) {}

  async recoverExpired(input: { readonly nowIso: string; readonly maxAttempts?: number }): Promise<RecoveryReport> {
    const expired = await this.persistence.releaseExpiredLeases(input.nowIso);
    const released: string[] = [];
    const resetNodes: string[] = [];
    const manualReview: string[] = [];
    for (const run of expired) {
      const maxAttempts = input.maxAttempts ?? run.maxAttempts;
      const nodes = await this.persistence.listNodes(run.runId);
      for (const node of nodes) {
        if (node.status === "running") {
          await this.persistence.upsertNode({ ...node, status: "pending", attempt: Math.max(1, node.attempt), error: node.error ?? "recovered_after_lease_expiry", updatedAt: input.nowIso });
          resetNodes.push(`${run.runId}:${node.nodeId}`);
        }
      }
      if (run.attempt >= maxAttempts) {
        const next = await this.persistence.updateRun(run.runId, {
          status: "dead_letter",
          error: "lease_expired_max_attempts",
          leaseOwner: undefined,
          leaseUntil: undefined,
          completedAt: input.nowIso,
          updatedAt: input.nowIso,
        });
        if (next) manualReview.push(run.runId);
      } else {
        // released leases are already queued by persistence.
        released.push(run.runId);
      }
    }
    return { released, resetNodes, manualReview };
  }

  async inspect(runId: string): Promise<{ run: RunRecord | null; stuckNodes: readonly string[] }> {
    const run = await this.persistence.getRun(runId);
    if (!run) return { run: null, stuckNodes: [] };
    const nodes = await this.persistence.listNodes(runId);
    return { run, stuckNodes: nodes.filter((node) => node.status === "running").map((node) => node.nodeId) };
  }
}
