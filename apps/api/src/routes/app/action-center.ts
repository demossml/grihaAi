import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import type { ApiKernel } from "../../app/kernel.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

function isAdmin(role: string): boolean {
  return role === "owner" || role === "admin";
}

export function createActionCenterRoutes(kernel: ApiKernel, store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    try {
      const user = appUser(c);
      if (!kernel.config.actionCenter) throw new AppError(404, "action_center_disabled");
      const status = c.req.query("status") ?? undefined;
      const allRuns = await kernel.runPersistence.listRuns(user.tenantId, { limit: 200 });
      const visibleRuns = isAdmin(user.role) ? allRuns : allRuns.filter((run) => run.userId === user.id);
      const kernelApprovals = (await kernel.approvals.list(user.tenantId)).filter((approval) => isAdmin(user.role) || approval.actorId === user.id);
      const legacyApprovals = store.listApprovals(user.tenantId, user.id, undefined);
      const allArtifacts = await kernel.artifacts.list(user.tenantId, 50);
      const artifacts = isAdmin(user.role) ? allArtifacts : allArtifacts.filter((artifact) => artifact.ownerUserId === user.id);
      const normalizedApprovals = [
        ...kernelApprovals.map((approval) => ({
          id: approval.approvalId,
          source: "kernel" as const,
          runId: approval.runId,
          nodeId: approval.nodeId,
          action: approval.action,
          status: approval.status,
          reason: approval.reason,
          planHash: approval.planHash,
          actionHash: approval.actionHash,
          createdAt: approval.createdAt,
          expiresAt: approval.expiresAt,
          ...(approval.decidedBy ? { decidedBy: approval.decidedBy } : {}),
        })),
        ...legacyApprovals.map((approval) => ({
          id: approval.id,
          source: "legacy" as const,
          ...(approval.turnId ? { runId: approval.turnId } : {}),
          action: approval.toolName,
          status: approval.status,
          reason: approval.reason ?? "Требуется подтверждение",
          createdAt: approval.createdAt,
          expiresAt: approval.expiresAt,
        })),
      ].filter((item) => !status || item.status === status);
      const items = [
        ...visibleRuns
          .map((run) => ({
            id: run.runId,
            type: "run" as const,
            status: run.status,
            title: run.workflowName ?? `Run ${run.runId.slice(0, 12)}`,
            subtitle: `План ${run.planId} · узлов: ${run.graph.nodes.length}`,
            createdAt: run.createdAt,
            updatedAt: run.updatedAt,
            ...(run.error ? { error: run.error } : {}),
          }))
          .filter((item) => !status || item.status === status),
        ...normalizedApprovals.map((approval) => ({
          id: approval.id,
          type: "approval" as const,
          status: approval.status,
          title: `Подтверждение: ${approval.action}`,
          subtitle: approval.reason,
          createdAt: approval.createdAt,
          updatedAt: approval.createdAt,
          ...(approval.runId ? { runId: approval.runId } : {}),
          ...("nodeId" in approval && approval.nodeId ? { nodeId: approval.nodeId } : {}),
          source: approval.source,
        })),
        ...artifacts
          .map((artifact) => ({
            id: artifact.id,
            type: "artifact" as const,
            status: "ready",
            title: `${artifact.kind} (${artifact.sizeBytes} Б)`,
            subtitle: artifact.summary ?? artifact.mime,
            createdAt: artifact.createdAt,
            updatedAt: artifact.createdAt,
          }))
          .filter((item) => !status || item.status === status),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return c.json({
        ok: true,
        runs: visibleRuns.map((run) => ({ ...run, graph: undefined, nodeCount: run.graph.nodes.length })),
        approvals: normalizedApprovals,
        artifacts,
        items,
        counts: {
          active: visibleRuns.filter((run) => run.status === "running" || run.status === "queued").length,
          waiting: visibleRuns.filter((run) => run.status === "waiting").length,
          failed: visibleRuns.filter((run) => run.status === "failed" || run.status === "dead_letter").length,
          completed: visibleRuns.filter((run) => run.status === "succeeded").length,
          pendingApprovals: normalizedApprovals.filter((item) => item.status === "pending").length,
          artifacts: artifacts.length,
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/stream", async (c) => {
    try {
      const user = appUser(c);
      if (!kernel.config.actionCenter) throw new AppError(404, "action_center_disabled");
      const encoder = new TextEncoder();
      let closed = false;
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          controller.enqueue(encoder.encode("retry: 3000\n\n"));
          try {
            let last = "";
            while (!closed) {
              const runs = await kernel.runPersistence.listRuns(user.tenantId, { limit: 50 });
          const approvals = (await kernel.approvals.list(user.tenantId)).filter((approval) => isAdmin(user.role) || approval.actorId === user.id);
          const snapshot = JSON.stringify({
            at: new Date().toISOString(),
            runs: runs.filter((run) => isAdmin(user.role) || run.userId === user.id).map((run) => ({ runId: run.runId, status: run.status, updatedAt: run.updatedAt })),
            approvals: approvals.map((approval) => ({ approvalId: approval.approvalId, status: approval.status })),
              });
              if (snapshot !== last) {
                last = snapshot;
                controller.enqueue(encoder.encode(`event: action-center\ndata: ${snapshot}\n\n`));
              }
              const { promise, resolve } = Promise.withResolvers<void>();
              const timer = setTimeout(resolve, 1500);
              await promise;
              clearTimeout(timer);
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
        cancel() {
          closed = true;
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
