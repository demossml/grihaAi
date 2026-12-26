import { randomUUID } from "node:crypto";
import type { JsonValue } from "../contracts/json.js";
import type { RunGraph, RunNode, RunNodeStatus } from "../contracts/graph.js";

export type RunStatus = "queued" | "running" | "waiting" | "paused" | "succeeded" | "failed" | "cancelled" | "dead_letter";

export interface RunRecord {
  readonly runId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly planId: string;
  readonly planHash?: string;
  readonly workflowName?: string;
  readonly graph: RunGraph;
  readonly status: RunStatus;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly leaseOwner?: string;
  readonly leaseUntil?: string;
  readonly state: JsonValue;
  readonly output?: JsonValue;
  readonly error?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
}

export interface RunNodeRecord {
  readonly runId: string;
  readonly nodeId: string;
  readonly status: RunNodeStatus;
  readonly attempt: number;
  readonly input?: JsonValue;
  readonly output?: JsonValue;
  readonly error?: string;
  readonly updatedAt: string;
}

export interface RunGraphPersistence {
  createRun(run: RunRecord): RunRecord | "exists" | Promise<RunRecord | "exists">;
  getRun(runId: string): RunRecord | null | Promise<RunRecord | null>;
  updateRun(runId: string, patch: Partial<RunRecord>): RunRecord | null | Promise<RunRecord | null>;
  listRuns(tenantId: string, options?: { readonly status?: RunStatus; readonly limit?: number }): RunRecord[] | Promise<RunRecord[]>;
  claimNextRuns(workerId: string, options: { readonly nowIso: string; readonly leaseMs: number; readonly limit?: number }): RunRecord[] | Promise<RunRecord[]>;
  releaseExpiredLeases(nowIso: string): RunRecord[] | Promise<RunRecord[]>;
  getNode(runId: string, nodeId: string): RunNodeRecord | null | Promise<RunNodeRecord | null>;
  upsertNode(record: RunNodeRecord): RunNodeRecord | Promise<RunNodeRecord>;
  listNodes(runId: string): RunNodeRecord[] | Promise<RunNodeRecord[]>;
}

export class MemoryRunPersistence implements RunGraphPersistence {
  private readonly runs = new Map<string, RunRecord>();
  private readonly nodes = new Map<string, RunNodeRecord>();

  async createRun(run: RunRecord): Promise<RunRecord | "exists"> {
    if (this.runs.has(run.runId)) return "exists";
    this.runs.set(run.runId, run);
    return run;
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    return this.runs.get(runId) ?? null;
  }

  async updateRun(runId: string, patch: Partial<RunRecord>): Promise<RunRecord | null> {
    const current = this.runs.get(runId);
    if (!current) return null;
    const next = { ...current, ...patch } as RunRecord;
    this.runs.set(runId, next);
    return next;
  }

  async listRuns(tenantId: string, options: { readonly status?: RunStatus; readonly limit?: number } = {}): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .filter((run) => run.tenantId === tenantId && (!options.status || run.status === options.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit ?? 100);
  }

  async claimNextRuns(workerId: string, options: { readonly nowIso: string; readonly leaseMs: number; readonly limit?: number }): Promise<RunRecord[]> {
    const now = Date.parse(options.nowIso);
    const candidates = [...this.runs.values()]
      .filter((run) => {
        if (run.status === "queued") return true;
        if (run.status === "waiting") return !run.leaseUntil || Date.parse(run.leaseUntil) <= now;
        if (run.status === "running") return Boolean(run.leaseUntil) && Date.parse(run.leaseUntil!) <= now;
        return false;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, options.limit ?? 5);
    const claimed: RunRecord[] = [];
    for (const run of candidates) {
      const next = await this.updateRun(run.runId, {
        status: "running",
        leaseOwner: workerId,
        leaseUntil: new Date(now + options.leaseMs).toISOString(),
        attempt: run.attempt + 1,
        updatedAt: options.nowIso,
      });
      if (next) claimed.push(next);
    }
    return claimed;
  }

  async releaseExpiredLeases(nowIso: string): Promise<RunRecord[]> {
    const now = Date.parse(nowIso);
    const released: RunRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.status === "running" && run.leaseUntil && Date.parse(run.leaseUntil) <= now) {
        const next = await this.updateRun(run.runId, { status: "queued", leaseOwner: undefined, leaseUntil: undefined, updatedAt: nowIso });
        if (next) released.push(next);
      }
    }
    return released;
  }

  async getNode(runId: string, nodeId: string): Promise<RunNodeRecord | null> {
    return this.nodes.get(`${runId}:${nodeId}`) ?? null;
  }

  async upsertNode(record: RunNodeRecord): Promise<RunNodeRecord> {
    this.nodes.set(`${record.runId}:${record.nodeId}`, record);
    return record;
  }

  async listNodes(runId: string): Promise<RunNodeRecord[]> {
    return [...this.nodes.values()].filter((node) => node.runId === runId);
  }
}

export function createRunRecord(input: {
  readonly tenantId: string;
  readonly userId: string;
  readonly planId: string;
  readonly planHash?: string;
  readonly workflowName?: string;
  readonly graph: RunGraph;
  readonly state?: JsonValue;
  readonly createdAt: string;
  readonly maxAttempts?: number;
  readonly runId?: string;
}): RunRecord {
  return {
    runId: input.runId ?? input.graph.runId ?? `run_${randomUUID()}`,
    tenantId: input.tenantId,
    userId: input.userId,
    planId: input.planId,
    ...(input.planHash ? { planHash: input.planHash } : {}),
    ...(input.workflowName ? { workflowName: input.workflowName } : {}),
    graph: input.graph,
    status: "queued",
    attempt: 0,
    maxAttempts: Math.max(1, input.maxAttempts ?? 3),
    state: input.state ?? {},
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}

export function nodesForLog(nodes: readonly RunNode[]): readonly string[] {
  return nodes.map((node) => `${node.id}:${node.kind}`);
}
