import type { ActorContext } from "../contracts/actor.js";
import type { DecisionPlan } from "../contracts/plan.js";
import type { RunExecutor, ExecuteRunResult } from "./RunExecutor.js";
import type { RunRecord } from "./RunPersistence.js";

export interface RunSchedulerOptions {
  readonly executor: RunExecutor;
  readonly now?: () => Date;
  readonly leaseMs?: number;
  readonly batchSize?: number;
  readonly actorForRun: (run: RunRecord) => ActorContext | null;
  readonly planForRun?: (run: RunRecord) => DecisionPlan | undefined;
  readonly onError?: (run: RunRecord, error: unknown) => void;
}

export class RunScheduler {
  private readonly now: () => Date;

  constructor(private readonly options: RunSchedulerOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async tick(): Promise<readonly ExecuteRunResult[]> {
    try {
      return await this.options.executor.claimAndExecute({
        actor: this.options.actorForRun,
        limit: this.options.batchSize ?? 5,
        leaseMs: this.options.leaseMs ?? 60_000,
        ...(this.options.planForRun ? { planFor: this.options.planForRun } : {}),
      });
    } catch (error) {
      void this.now;
      this.options.onError?.({ runId: "unknown", tenantId: "", userId: "", planId: "", graph: { runId: "unknown", planId: "", version: 0, nodes: [], edges: [], stateSchema: {}, maxWallMs: 1, maxModelCalls: 0, maxParallelism: 1 }, status: "failed", attempt: 0, maxAttempts: 1, state: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, error);
      return [];
    }
  }
}
