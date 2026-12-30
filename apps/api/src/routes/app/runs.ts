import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { runGraphSchema, validateRunGraph, type RunGraph, type RunStatus } from "@griha/agent-kernel";
import type { SecretaryStore } from "@griha/secretary-data";
import type { ApiKernel } from "../../app/kernel.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const CreateRunSchema = z.object({
  graph: runGraphSchema.optional(),
  planId: z.string().min(1).max(160).optional(),
  workflowName: z.string().min(1).max(120).optional(),
  nodes: z.array(z.object({ id: z.string().min(1), kind: z.enum(["model", "tool", "subagent", "approval", "wait", "condition", "artifact", "verify", "compensate"]), input: z.unknown().optional(), toolName: z.string().optional(), toolVersion: z.string().optional(), approvalAction: z.string().optional(), dependsOn: z.array(z.string()).optional() })).optional(),
});

function isAdmin(role: string): boolean {
  return role === "owner" || role === "admin";
}

export function createRunRoutes(kernel: ApiKernel, store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    try {
      const user = appUser(c);
      const status = c.req.query("status") as RunStatus | undefined;
      const limitRaw = Number(c.req.query("limit") ?? "50");
      const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
      const runs = await kernel.runPersistence.listRuns(user.tenantId, { ...(status ? { status } : {}), limit });
      const visible = isAdmin(user.role) ? runs : runs.filter((run) => run.userId === user.id);
      return c.json({ ok: true, runs: visible.map((run) => ({ ...run, graph: undefined, nodeCount: run.graph.nodes.length })) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      if (!kernel.config.actionCenter) throw new AppError(404, "action_center_disabled");
      if (!isAdmin(user.role)) throw new AppError(403, "run_create_forbidden");
      const parsed = CreateRunSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const body = parsed.data;
      const runId = `run_${randomUUID()}`;
      const planId = body.planId ?? `plan_${randomUUID()}`;
      const graph: RunGraph = (body.graph as RunGraph | undefined) ?? {
        runId,
        planId,
        version: 1,
        nodes: (body.nodes ?? []).map((node) => ({
          id: node.id,
          kind: node.kind,
          input: (node.input ?? {}) as RunGraph["nodes"][number]["input"],
          retry: { maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 5_000, jitter: true },
          timeoutMs: 30_000,
          idempotencyKey: `${runId}:${node.id}`,
          capabilityScopes: ["tools:write"],
          ...(node.toolName ? { toolName: node.toolName } : {}),
          ...(node.toolVersion ? { toolVersion: node.toolVersion } : {}),
          ...(node.approvalAction ? { approvalAction: node.approvalAction } : {}),
          ...(node.dependsOn ? { dependsOn: node.dependsOn } : {}),
        })),
        edges: [],
        stateSchema: { type: "object" },
        maxWallMs: 300_000,
        maxModelCalls: 4,
        maxParallelism: 2,
      };
      if (graph.nodes.length === 0) throw new AppError(400, "graph_nodes_required");
      const normalizedGraph = { ...graph, runId, planId };
      const graphErrors = validateRunGraph(normalizedGraph);
      if (graphErrors.length > 0) throw new AppError(400, `graph_invalid:${graphErrors.join(",")}`);
      for (const node of normalizedGraph.nodes) {
        if (node.kind !== "tool" || !node.toolName) continue;
        const resolved = kernel.registry.resolve(node.toolName, node.toolVersion);
        if (!resolved.ok) throw new AppError(400, `tool_not_found:${node.toolName}`);
      }
      const created = await kernel.executor.create({
        tenantId: user.tenantId,
        userId: user.id,
        planId,
        ...(body.workflowName ? { workflowName: body.workflowName } : {}),
        graph: normalizedGraph,
        runId,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "kernel.run_created", targetType: "run", targetId: created.runId, meta: { planId, nodes: graph.nodes.length } });
      return c.json({ ok: true, run: { ...created, graph: undefined, nodeCount: created.graph.nodes.length } }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:runId", async (c) => {
    try {
      const user = appUser(c);
      const run = await kernel.runPersistence.getRun(c.req.param("runId"));
      if (!run || run.tenantId !== user.tenantId || (!isAdmin(user.role) && run.userId !== user.id)) throw new AppError(404, "run_not_found");
      const nodes = await kernel.runPersistence.listNodes(run.runId);
      const effects = (await kernel.effects.listByRun(run.runId)).map((effect) => ({ ...effect }));
      const usage = aggregateRunUsage(store, user.tenantId, run.runId, run.userId, nodes);
      const filesTouched = collectFilesTouched(nodes);
      return c.json({ ok: true, run: { ...run, graph: undefined, nodeCount: run.graph.nodes.length, usage, filesTouched }, nodes, effects, usage, filesTouched });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:runId/pause", async (c) => {
    try {
      const user = appUser(c);
      const run = await loadOwnedRun(kernel, user, c.req.param("runId"));
      if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled" || run.status === "dead_letter" || run.status === "paused") throw new AppError(409, "run_not_active");
      const updated = await kernel.runPersistence.updateRun(run.runId, { status: "paused", leaseOwner: undefined, leaseUntil: undefined, error: "paused_by_user", updatedAt: new Date().toISOString() });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "kernel.run_paused", targetType: "run", targetId: run.runId });
      return c.json({ ok: true, run: { ...updated, graph: undefined } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:runId/resume", async (c) => {
    try {
      const user = appUser(c);
      const run = await loadOwnedRun(kernel, user, c.req.param("runId"));
      if (run.status !== "paused" && run.status !== "waiting" && run.status !== "queued" && run.status !== "dead_letter") throw new AppError(409, "run_not_paused");
      if (run.status === "dead_letter") {
        for (const node of await kernel.runPersistence.listNodes(run.runId)) {
          if (node.status === "failed" || node.status === "running" || node.status === "waiting") {
            await kernel.runPersistence.upsertNode({ ...node, status: "pending", attempt: 0, error: undefined, updatedAt: new Date().toISOString() });
          }
        }
      }
      const updated = await kernel.runPersistence.updateRun(run.runId, { status: "queued", error: undefined, ...(run.status === "dead_letter" ? { attempt: 0, output: undefined } : {}), leaseOwner: undefined, leaseUntil: undefined, updatedAt: new Date().toISOString() });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "kernel.run_resumed", targetType: "run", targetId: run.runId });
      return c.json({ ok: true, run: { ...updated, graph: undefined } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:runId/cancel", async (c) => {
    try {
      const user = appUser(c);
      const run = await loadOwnedRun(kernel, user, c.req.param("runId"));
      if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled" || run.status === "dead_letter") throw new AppError(409, "run_not_active");
      const updated = await kernel.runPersistence.updateRun(run.runId, { status: "cancelled", leaseOwner: undefined, leaseUntil: undefined, completedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      for (const node of await kernel.runPersistence.listNodes(run.runId)) {
        if (node.status === "pending" || node.status === "running" || node.status === "waiting") {
          await kernel.runPersistence.upsertNode({ ...node, status: "cancelled", updatedAt: new Date().toISOString() });
        }
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "kernel.run_cancelled", targetType: "run", targetId: run.runId });
      return c.json({ ok: true, run: { ...updated, graph: undefined } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}

function aggregateRunUsage(
  store: SecretaryStore,
  tenantId: string,
  runId: string,
  userId: string,
  nodes: Array<{ output?: unknown; input?: unknown }>,
): { calls: number; inputTokens: number; outputTokens: number; cacheHitTokens: number; cacheHitRate: number; totalCostUsd: number; avgLatencyMs: number } {
  let calls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheHitTokens = 0;
  let totalCostUsd = 0;
  let latencyTotal = 0;
  let latencyCount = 0;
  const rows = store.db
    .prepare(`SELECT input_tokens, output_tokens, cache_hit_tokens, cost_usd, latency_ms FROM provider_usage WHERE tenant_id = ? AND (job_id = ? OR turn_id = ?) AND (user_id = ? OR billing_user_id = ?)`)
    .all(tenantId, runId, runId, userId, userId) as Array<Record<string, unknown>>;
  for (const row of rows) {
    calls += 1;
    inputTokens += Number(row.input_tokens ?? 0);
    outputTokens += Number(row.output_tokens ?? 0);
    cacheHitTokens += Number(row.cache_hit_tokens ?? 0);
    totalCostUsd += Number(row.cost_usd ?? 0);
    if (row.latency_ms !== null && row.latency_ms !== undefined) {
      latencyTotal += Number(row.latency_ms);
      latencyCount += 1;
    }
  }
  if (calls === 0) {
    for (const node of nodes) {
      const raw = node.output && typeof node.output === "object" ? (node.output as Record<string, unknown>) : null;
      if (!raw) continue;
      const usage = raw.usage && typeof raw.usage === "object" ? raw.usage as Record<string, unknown> : raw;
      const inT = Number(usage.inputTokens ?? usage.input_tokens ?? 0);
      const outT = Number(usage.outputTokens ?? usage.output_tokens ?? 0);
      if (!inT && !outT && usage.costUsd === undefined && usage.cost_usd === undefined) continue;
      calls += 1;
      inputTokens += inT;
      outputTokens += outT;
      cacheHitTokens += Number(usage.cacheHitTokens ?? usage.cache_hit_tokens ?? 0);
      totalCostUsd += Number(usage.costUsd ?? usage.cost_usd ?? 0);
      if (usage.latencyMs !== undefined || usage.latency_ms !== undefined) {
        latencyTotal += Number(usage.latencyMs ?? usage.latency_ms ?? 0);
        latencyCount += 1;
      }
    }
  }
  return {
    calls,
    inputTokens,
    outputTokens,
    cacheHitTokens,
    cacheHitRate: inputTokens > 0 ? cacheHitTokens / inputTokens : 0,
    totalCostUsd,
    avgLatencyMs: latencyCount > 0 ? latencyTotal / latencyCount : 0,
  };
}

function collectFilesTouched(nodes: Array<{ input?: unknown; toolName?: string }>): Array<{ path: string; ops: Array<"read" | "write"> }> {
  const map = new Map<string, Set<"read" | "write">>();
  for (const node of nodes) {
    const input = node.input && typeof node.input === "object" ? node.input as Record<string, unknown> : null;
    if (!input) continue;
    const pathValue = typeof input.path === "string" ? input.path : typeof input.filePath === "string" ? input.filePath : typeof input.file_path === "string" ? input.file_path : "";
    if (!pathValue) continue;
    const tool = String(node.toolName ?? "");
    const op: "read" | "write" = /write|edit|create|delete|apply|patch/i.test(tool) ? "write" : "read";
    const set = map.get(pathValue) ?? new Set<"read" | "write">();
    set.add(op);
    map.set(pathValue, set);
  }
  return [...map.entries()].map(([path, ops]) => ({ path, ops: [...ops] })).sort((a, b) => a.path.localeCompare(b.path));
}

async function loadOwnedRun(kernel: ApiKernel, user: { id: string; tenantId: string; role: string }, runId: string) {
  const run = await kernel.runPersistence.getRun(runId);
  if (!run || run.tenantId !== user.tenantId || (!isAdmin(user.role) && run.userId !== user.id)) throw new AppError(404, "run_not_found");
  return run;
}
