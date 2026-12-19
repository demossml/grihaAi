import { Hono } from "hono";
import { z } from "zod";
import type { AppApproval } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const DecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(500).optional(),
});

export function createApprovalRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      store.expireApprovals();
      const status = c.req.query("status");
      const allowed: AppApproval["status"][] = ["pending", "approved", "rejected", "expired", "consumed"];
      const filter = allowed.includes(status as AppApproval["status"]) ? (status as AppApproval["status"]) : undefined;
      return c.json({ ok: true, approvals: store.listApprovals(user.tenantId, user.id, filter) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/decide", async (c) => {
    try {
      const user = appUser(c);
      const parsed = DecisionSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const current = store.getApproval(c.req.param("id"));
      if (!current || current.tenantId !== user.tenantId || current.userId !== user.id) throw new AppError(404, "approval_not_found");
      if (current.status !== "pending") throw new AppError(409, "approval_not_pending");
      const approval = store.decideApproval(current.id, user.tenantId, user.id, parsed.data.decision, parsed.data.reason, user.id);
      if (!approval) throw new AppError(404, "approval_not_found");
      if (current.turnId) {
        store.appendEvent(current.turnId, "approval.resolved", {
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
        meta: { decision: parsed.data.decision, tool: approval.toolName },
      });
      return c.json({ ok: true, approval });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
