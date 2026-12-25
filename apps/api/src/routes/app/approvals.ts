import { Hono } from "hono";
import { z } from "zod";
import type { AppApproval } from "@griha/secretary-core";
import { createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const DecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(500).optional(),
  scope: z.enum(["once", "conversation", "automation"]).optional(),
  scopeId: z.string().min(1).max(120).optional(),
});

export function createApprovalRoutes(store: SecretaryStore, repositories: Repositories = createSqliteRepositories(store)): Hono {
  // R-42: approvals + turn events go through repository interfaces.
  const { approvals, turns } = repositories;
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      approvals.expire();
      const status = c.req.query("status");
      const allowed: AppApproval["status"][] = ["pending", "approved", "rejected", "expired", "consumed"];
      const filter = allowed.includes(status as AppApproval["status"]) ? (status as AppApproval["status"]) : undefined;
      return c.json({ ok: true, approvals: approvals.list(user.tenantId, user.id, filter) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/decide", async (c) => {
    try {
      const user = appUser(c);
      const parsed = DecisionSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const current = approvals.get(c.req.param("id"));
      if (!current || current.tenantId !== user.tenantId || current.userId !== user.id) throw new AppError(404, "approval_not_found");
      if (current.status !== "pending") throw new AppError(409, "approval_not_pending");
      const approval = approvals.decide(current.id, user.tenantId, user.id, parsed.data.decision, parsed.data.reason, user.id);
      if (!approval) throw new AppError(404, "approval_not_found");
      const scope = parsed.data.scope ?? "once";
      const scopeId = parsed.data.scopeId ?? current.conversationId;
      if (parsed.data.decision === "approve" && scope !== "once" && scopeId) {
        store.createApprovalGrant({
          tenantId: user.tenantId,
          userId: user.id,
          scopeType: scope,
          scopeId,
          toolName: current.toolName,
          actionHash: current.actionHash,
        });
      }
      if (current.turnId) {
        turns.appendEvent(current.turnId, "approval.resolved", {
          approvalId: approval.id,
          status: approval.status,
          decision: parsed.data.decision,
        });
      }
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "approval.decide",
        targetType: "approval",
        targetId: approval.id,
        meta: { decision: parsed.data.decision, tool: approval.toolName, scope, ...(scopeId ? { scopeId } : {}) },
      });
      return c.json({ ok: true, approval });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
