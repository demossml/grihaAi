import { randomUUID } from "node:crypto";
import type { ActorContext } from "../contracts/actor.js";
import { getSubagentSpec, type SubagentRole, type SubagentSpec } from "./SubagentSpec.js";
import { createSubagentContext, type SubagentContext } from "./SubagentContext.js";
import { boundedHandoff, type SubagentHandoff, type SubagentStatus, type SubagentUsage } from "./Handoff.js";

export interface DelegationLimits {
  readonly maxDepth: number;
  readonly maxConcurrency: number;
  readonly maxTokensTotal: number;
  readonly maxWallMs: number;
  readonly maxTasks: number;
}

export const DEFAULT_DELEGATION_LIMITS: DelegationLimits = {
  maxDepth: 2,
  maxConcurrency: 4,
  maxTokensTotal: 64_000,
  maxWallMs: 300_000,
  maxTasks: 12,
};

export interface DelegationInput {
  readonly goal: string;
  readonly context?: string;
  readonly role: SubagentRole;
  readonly requestedScopes?: readonly string[];
  readonly depth?: number;
  readonly maxTokens?: number;
  readonly idempotencyKey?: string;
}

export interface SubagentTaskRecord {
  readonly taskId: string;
  readonly idempotencyKey?: string;
  readonly goal: string;
  readonly context?: string;
  readonly role: SubagentRole;
  readonly contextSpec: SubagentContext;
  readonly status: SubagentStatus;
  readonly handoff?: SubagentHandoff;
  readonly cancel: () => void;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DelegationRunner {
  (input: {
    readonly task: SubagentTaskRecord;
    readonly actor: ActorContext;
    readonly spec: SubagentSpec;
    readonly signal: AbortSignal;
  }): Promise<SubagentHandoff>;
}

export interface DelegationPersistence {
  save(record: SubagentTaskRecord): void | Promise<void>;
  get(taskId: string): SubagentTaskRecord | null | Promise<SubagentTaskRecord | null>;
  findByKey(tenantId: string, key: string): SubagentTaskRecord | null | Promise<SubagentTaskRecord | null>;
}

export class MemoryDelegationPersistence implements DelegationPersistence {
  private readonly tasks = new Map<string, SubagentTaskRecord>();
  private readonly keys = new Map<string, string>();

  save(record: SubagentTaskRecord): void {
    this.tasks.set(record.taskId, record);
    if (record.idempotencyKey) this.keys.set(`${record.contextSpec.childActor.tenantId}:${record.idempotencyKey}`, record.taskId);
  }

  get(taskId: string): SubagentTaskRecord | null {
    return this.tasks.get(taskId) ?? null;
  }

  findByKey(tenantId: string, key: string): SubagentTaskRecord | null {
    const id = this.keys.get(`${tenantId}:${key}`);
    return id ? (this.tasks.get(id) ?? null) : null;
  }
}

export class DelegationService {
  private readonly tasks = new Map<string, SubagentTaskRecord>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly running = new Map<string, Promise<SubagentHandoff>>();

  constructor(
    private readonly options: {
      readonly runner: DelegationRunner;
      readonly limits?: Partial<DelegationLimits>;
      readonly persistence?: DelegationPersistence;
      readonly now?: () => Date;
    },
  ) {}

  private get limits(): DelegationLimits {
    return { ...DEFAULT_DELEGATION_LIMITS, ...(this.options.limits ?? {}) };
  }

  private now(): string {
    return (this.options.now ?? (() => new Date()))().toISOString();
  }

  async submit(actor: ActorContext, tasks: readonly DelegationInput[]): Promise<readonly SubagentTaskRecord[]> {
    if (tasks.length === 0) throw new Error("delegation_no_tasks");
    if (tasks.length > this.limits.maxTasks) throw new Error("delegation_max_tasks_exceeded");
    const activeCount = [...this.tasks.values()].filter((task) => task.status === "running" || task.status === "queued").length;
    if (activeCount + tasks.length > this.limits.maxConcurrency * 4) throw new Error("delegation_concurrency_exceeded");
    const records: SubagentTaskRecord[] = [];
    for (const input of tasks) {
      const spec = getSubagentSpec(input.role);
      if (!spec) throw new Error(`unknown_subagent_role:${input.role}`);
      const depth = input.depth ?? 0;
      if (depth > this.limits.maxDepth || depth > spec.maxDepth) throw new Error("delegation_depth_exceeded");
      if (input.idempotencyKey) {
        const existing = await this.options.persistence?.findByKey(actor.tenantId, input.idempotencyKey) ?? null;
        if (existing) {
          const local = this.tasks.get(existing.taskId);
          records.push(local ?? existing);
          continue;
        }
      }
      const contextSpec = createSubagentContext({ parent: actor, spec, depth, ...(input.requestedScopes ? { requestedScopes: input.requestedScopes } : {}) });
      const controller = new AbortController();
      const taskId = `sub_${randomUUID()}`;
      const record: SubagentTaskRecord = {
        taskId,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        goal: input.goal,
        ...(input.context ? { context: input.context } : {}),
        role: input.role,
        contextSpec,
        status: "queued",
        cancel: () => controller.abort("parent_cancelled"),
        createdAt: this.now(),
        updatedAt: this.now(),
      };
      this.tasks.set(taskId, record);
      this.controllers.set(taskId, controller);
      await this.options.persistence?.save(record);
      records.push(record);
    }
    return records;
  }

  async run(taskId: string): Promise<SubagentHandoff> {
    const existing = this.running.get(taskId);
    if (existing) return existing;
    const task = this.tasks.get(taskId) ?? (await this.options.persistence?.get(taskId) ?? null);
    if (!task) throw new Error(`subagent_not_found:${taskId}`);
    if (task.status === "succeeded" && task.handoff) return task.handoff;
    if (task.status === "failed" || task.status === "cancelled") return task.handoff ?? { status: task.status, usage: zeroUsage(), error: "task_not_runnable" };
    const controller = this.controllers.get(taskId) ?? new AbortController();
    this.controllers.set(taskId, controller);
    const started = Date.now();
    const running = (async (): Promise<SubagentHandoff> => {
      this.update(taskId, { status: "running" });
      try {
        const handoff = await this.options.runner({
          task: this.tasks.get(taskId)!,
          actor: task.contextSpec.childActor,
          spec: task.contextSpec.spec,
          signal: controller.signal,
        });
        const normalized = this.normalizeHandoff(task, handoff, started);
        this.update(taskId, { status: normalized.status, handoff: normalized });
        return normalized;
      } catch (error) {
        const cancelled = controller.signal.aborted;
        const handoff: SubagentHandoff = {
          status: cancelled ? "cancelled" : "failed",
          usage: { ...zeroUsage(), durationMs: Date.now() - started },
          error: error instanceof Error ? error.message : String(error),
        };
        this.update(taskId, { status: handoff.status, handoff });
        return handoff;
      }
    })();
    this.running.set(taskId, running);
    try {
      return await running;
    } finally {
      this.running.delete(taskId);
    }
  }

  async runAll(actor: ActorContext, inputs: readonly DelegationInput[]): Promise<readonly SubagentHandoff[]> {
    const records = await this.submit(actor, inputs);
    const pending = records.filter((record) => record.status === "queued" && !record.handoff);
    const results: SubagentHandoff[] = [];
    const maxConcurrency = this.limits.maxConcurrency;
    const queue = [...pending];
    const workers = Array.from({ length: Math.min(maxConcurrency, queue.length) }, async () => {
      while (queue.length > 0) {
        const task = queue.shift()!;
        results.push(await this.run(task.taskId));
      }
    });
    await Promise.all(workers);
    return records.map((record) => this.tasks.get(record.taskId)?.handoff ?? record.handoff ?? { status: record.status, usage: zeroUsage() });
  }

  async cancel(taskId: string): Promise<void> {
    this.controllers.get(taskId)?.abort("cancelled");
    this.update(taskId, { status: "cancelled" });
  }

  async cancelAll(): Promise<void> {
    for (const controller of this.controllers.values()) controller.abort("cancelled");
  }

  list(): readonly SubagentTaskRecord[] {
    return [...this.tasks.values()];
  }

  get(taskId: string): SubagentTaskRecord | null {
    return this.tasks.get(taskId) ?? null;
  }

  private update(taskId: string, patch: Partial<SubagentTaskRecord>): void {
    const current = this.tasks.get(taskId);
    if (!current) return;
    const next = { ...current, ...patch, updatedAt: this.now() } as SubagentTaskRecord;
    this.tasks.set(taskId, next);
    void this.options.persistence?.save(next);
  }

  private normalizeHandoff(task: SubagentTaskRecord, handoff: SubagentHandoff, started: number): SubagentHandoff {
    const spec = task.contextSpec.spec;
    const status = handoff.status === "succeeded" && handoff.answer === undefined ? "failed" : handoff.status;
    const usage: SubagentUsage = {
      inputTokens: Math.max(0, handoff.usage?.inputTokens ?? 0),
      outputTokens: Math.max(0, Math.min(spec.maxTokens, handoff.usage?.outputTokens ?? 0)),
      costUsd: Math.max(0, handoff.usage?.costUsd ?? 0),
      durationMs: Math.min(spec.maxWallMs, handoff.usage?.durationMs ?? Date.now() - started),
    };
    return boundedHandoff({
      ...handoff,
      status,
      usage,
      ...(status === "failed" && !handoff.error ? { error: "invalid_handoff" } : {}),
    });
  }
}

function zeroUsage(): SubagentUsage {
  return { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0 };
}
