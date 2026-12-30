import { Hono } from "hono";
import { z } from "zod";
import type { AppApproval } from "@griha/secretary-core";
import type { ApiKernel } from "../../app/kernel.js";
import { createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { assertPushApprovalToken } from "../../app/notifications/approval-action.js";

const DecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(500).optional(),
  scope: z.enum(["once", "conversation", "automation"]).optional(),
  scopeId: z.string().min(1).max(120).optional(),
});

export function createApprovalRoutes(store: SecretaryStore, repositories: Repositories = createSqliteRepositories(store), kernel?: ApiKernel, approvalActionSecret?: Buffer, nowMs: () => number = Date.now): Hono {
  // R-42: approvals + turn events go through repository interfaces.
  const { approvals, turns } = repositories;
  const app = new Hono();

  app.get("/", async (c) => {
    try {
      const user = appUser(c);
      approvals.expire();
      const status = c.req.query("status");
      const allowed: AppApproval["status"][] = ["pending", "approved", "rejected", "expired", "consumed"];
      const filter = allowed.includes(status as AppApproval["status"]) ? (status as AppApproval["status"]) : undefined;
      const legacy = approvals.list(user.tenantId, user.id, filter);
      const kernelFilter = filter && filter !== "cancelled" ? filter : undefined;
      const kernelApprovals = kernel
        ? (await kernel.approvals.list(user.tenantId, kernelFilter)).filter((item) => item.actorId === user.id || user.role === "owner" || user.role === "admin").map((item) => ({
            id: item.approvalId,
            tenantId: item.tenantId,
            userId: item.actorId,
            ...(item.runId ? { conversationId: undefined } : {}),
            turnId: item.runId,
            toolName: item.action,
            actionHash: item.actionHash,
            argsRedacted: { runId: item.runId, nodeId: item.nodeId, planHash: item.planHash },
            risk: "high" as const,
            status: item.status,
            reason: item.reason,
            createdAt: item.createdAt,
            expiresAt: item.expiresAt,
            ...(item.decidedBy ? { decidedBy: item.decidedBy, decidedAt: item.createdAt } : {}),
          }))
        : [];
      return c.json({ ok: true, approvals: [...kernelApprovals, ...legacy] });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/decide", async (c) => {
    try {
      const user = appUser(c);
      const parsed = DecisionSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      let pushToken: { nonce: string; expiresAtMs: number } | null = null;
      if (c.req.header("x-griha-push-action") === "1") {
        if (!approvalActionSecret) throw new AppError(401, "approval_token_invalid");
        pushToken = assertPushApprovalToken({
          token: c.req.header("x-griha-approval-token"),
          secret: approvalActionSecret,
          approvalId: c.req.param("id"),
          userId: user.id,
          tenantId: user.tenantId,
          nowMs: nowMs(),
        });
        if (!store.consumePushActionNonce(pushToken.nonce, pushToken.expiresAtMs)) throw new AppError(409, "approval_token_reused");
      }
      const current = approvals.get(c.req.param("id"));
      if (!current || current.tenantId !== user.tenantId) {
        if (kernel) {
          const kernelApproval = await kernel.approvals.get(c.req.param("id"));
          if (kernelApproval && kernelApproval.tenantId === user.tenantId) {
            if (kernelApproval.actorId !== user.id && user.role !== "owner" && user.role !== "admin" && !store.hasUserCapability(user, "approval.resolve.any")) throw new AppError(403, "capability_denied");
            const decided = await kernel.approvals.decide(kernelApproval.approvalId, {
              tenantId: user.tenantId,
              actorId: user.id,
              allowAdmin: user.role === "owner" || user.role === "admin",
              decision: parsed.data.decision === "approve" ? "approve" : "reject",
            });
            if (!decided.ok) throw new AppError(409, decided.code);
            store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "approval.decide", targetType: "kernel_approval", targetId: kernelApproval.approvalId, meta: { decision: parsed.data.decision, action: kernelApproval.action, runId: kernelApproval.runId } });
            if (pushToken) store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "approval.push_decide", targetType: "approval", targetId: kernelApproval.approvalId, meta: { decision: parsed.data.decision, nonce: pushToken.nonce } });
            return c.json({ ok: true, approval: { id: decided.approval.approvalId, status: decided.approval.status, runId: decided.approval.runId, nodeId: decided.approval.nodeId } });
          }
        }
        throw new AppError(404, "approval_not_found");
      }
      const source = current.turnId ? "agent" : "manual";
      const isAdmin = user.role === "owner" || user.role === "admin";
      const canResolveAny = store.hasUserCapability(user, "approval.resolve.any");
      if (current.userId === user.id) {
        if (source === "agent" && !isAdmin) throw new AppError(403, "self_approval_denied");
      } else if (!isAdmin && !canResolveAny) {
        throw new AppError(403, "capability_denied");
      }
      if (current.status !== "pending") throw new AppError(409, "approval_not_pending");
      const approval = store.decideApproval(current.id, user.tenantId, user.id, parsed.data.decision, parsed.data.reason, user.id, { allowAnyUser: true });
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
        meta: { decision: parsed.data.decision, tool: approval.toolName, scope, ...(scopeId ? { scopeId } : {}), resolverRole: user.role },
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "approval.resolved",
        targetType: "approval",
        targetId: approval.id,
        meta: { decision: parsed.data.decision, resolverRole: user.role },
      });
      if (pushToken) {
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "approval.push_decide",
          targetType: "approval",
          targetId: approval.id,
          meta: { decision: parsed.data.decision, nonce: pushToken.nonce },
        });
      }
      return c.json({ ok: true, approval });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
