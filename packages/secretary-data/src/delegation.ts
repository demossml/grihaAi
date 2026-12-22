/**
 * Canonical delegation queue facade over secretary.sqlite background_jobs.
 * Both PWA routes/workers and Telegram multi-agent tools use this same queue,
 * limits and status model.
 */
import {
  DEFAULT_DELEGATION_LIMITS,
  DelegationGuard,
  MAX_DELEGATION_PROMPT_CHARS,
  type DelegationLimits,
} from "@griha/core";
import type { BackgroundJob } from "@griha/secretary-core";
import type { SecretaryStore } from "./store.js";

export interface DelegationTaskInput {
  goal: string;
  context?: string;
  role?: string;
}

export interface SubmitDelegationInput {
  tenantId: string;
  userId: string;
  tasks: DelegationTaskInput[];
  conversationId?: string;
  source?: string;
  parentJobId?: string;
}

export class DelegationService {
  private readonly guard: DelegationGuard;

  constructor(
    private readonly store: SecretaryStore,
    private readonly limits: DelegationLimits = DEFAULT_DELEGATION_LIMITS,
  ) {
    this.guard = new DelegationGuard(this.limits);
  }

  submit(input: SubmitDelegationInput): BackgroundJob[] {
    if (input.tasks.length === 0) throw new Error("delegation_no_tasks");
    const active = this.store
      .listJobs(input.tenantId, input.userId, 100)
      .filter((job) => job.kind === "subagent" && (job.status === "queued" || job.status === "running"));
    const parent = input.parentJobId ? this.store.getJob(input.parentJobId) : null;
    const parentDepth = parent && typeof parent.input.depth === "number" ? parent.input.depth : 0;
    const jobs: BackgroundJob[] = [];
    for (const task of input.tasks) {
      const activeDecision = this.guard.canDelegate({ currentDepth: parentDepth, elapsedMs: 0, usedTokens: 0, workerCount: active.length + jobs.length });
      if (!activeDecision.allowed) throw new Error(activeDecision.reason);
      const goal = task.goal.trim();
      if (!goal) throw new Error("delegation_goal_required");
      const prompt = task.context ? `Context:\n${task.context}\n\nGoal:\n${goal}` : goal;
      if (prompt.length > MAX_DELEGATION_PROMPT_CHARS) throw new Error("prompt_too_long");
      const job = this.store.createJob({
        tenantId: input.tenantId,
        userId: input.userId,
        kind: "subagent",
        ...(input.parentJobId ? { parentJobId: input.parentJobId } : {}),
        input: {
          prompt,
          goal,
          ...(task.context ? { context: task.context } : {}),
          ...(task.role ? { role: task.role } : {}),
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          source: input.source ?? "api",
          depth: parent ? parentDepth + 1 : 0,
        },
      });
      jobs.push(job);
    }
    return jobs;
  }

  list(tenantId: string, userId: string, source?: string): BackgroundJob[] {
    const jobs = this.store.listJobs(tenantId, userId, 100).filter((job) => job.kind === "subagent");
    return source ? jobs.filter((job) => job.input.source === source) : jobs;
  }

  get(tenantId: string, userId: string, jobId: string): BackgroundJob | null {
    const job = this.store.getJob(jobId);
    if (!job || job.tenantId !== tenantId || job.userId !== userId || job.kind !== "subagent") return null;
    return job;
  }

  cancel(tenantId: string, userId: string, jobId: string): BackgroundJob | null {
    return this.store.cancelJob(jobId, tenantId, userId);
  }

  async waitFor(jobId: string, timeoutMs: number = this.limits.timeoutMs, pollMs = 200): Promise<BackgroundJob> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const job = this.store.getJob(jobId);
      if (!job) throw new Error("job_not_found");
      if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") return job;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    const current = this.store.getJob(jobId);
    if (current && (current.status === "queued" || current.status === "running")) {
      this.store.finishJob(jobId, "failed", { error: "delegation_timeout" });
    }
    throw new Error("delegation_timeout");
  }
}
