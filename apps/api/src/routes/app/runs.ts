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
      return c.json({ ok: true, run: { ...run, graph: undefined, nodeCount: run.graph.nodes.length }, nodes, effects });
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

async function loadOwnedRun(kernel: ApiKernel, user: { id: string; tenantId: string; role: string }, runId: string) {
  const run = await kernel.runPersistence.getRun(runId);
  if (!run || run.tenantId !== user.tenantId || (!isAdmin(user.role) && run.userId !== user.id)) throw new AppError(404, "run_not_found");
  return run;
}
