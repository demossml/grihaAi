import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const CreateRequestSchema = z.object({
  kind: z.enum(["question", "approval", "role", "object", "input"]),
  title: z.string().trim().min(1).max(200),
  body: z.record(z.string(), z.unknown()).optional(),
  conversationId: z.string().min(1).max(120).optional(),
  turnId: z.string().min(1).max(120).optional(),
  priority: z.enum(["P0", "P1", "P2", "P3", "P4"]).optional(),
});

const AnswerSchema = z.object({
  status: z.enum(["answered", "approved", "rejected", "declined", "cancelled"]),
  response: z.record(z.string(), z.unknown()).optional(),
});

export function createInboxRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const status = c.req.query("status");
      const limitRaw = Number(c.req.query("limit") ?? "50");
      const limit = Number.isFinite(limitRaw) ? limitRaw : 50;
      const requests = store.listAgentRequests({
        tenantId: user.tenantId,
        userId: user.id,
        ...(status ? { status } : {}),
        limit,
      });
      const allApprovals = store.listApprovals(user.tenantId, user.id);
      const pendingApprovals = allApprovals.filter((item) => item.status === "pending");
      return c.json({
        ok: true,
        items: requests,
        approvals: allApprovals,
        counts: {
          pendingRequests: store.countPendingAgentRequests(user.tenantId, user.id),
          pendingApprovals: pendingApprovals.length,
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = CreateRequestSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const request = store.createAgentRequest({
        tenantId: user.tenantId,
        userId: user.id,
        kind: parsed.data.kind,
        title: parsed.data.title,
        ...(parsed.data.body ? { body: parsed.data.body } : {}),
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
        ...(parsed.data.turnId ? { turnId: parsed.data.turnId } : {}),
        ...(parsed.data.priority ? { priority: parsed.data.priority } : {}),
        source: "agent",
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "inbox.request_created", targetType: "request", targetId: String(request.id), meta: { kind: parsed.data.kind } });
      return c.json({ ok: true, item: request }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/answer", async (c) => {
    try {
      const user = appUser(c);
      const parsed = AnswerSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const updated = store.answerAgentRequest({
        id: c.req.param("id"),
        tenantId: user.tenantId,
        userId: user.id,
        status: parsed.data.status,
        ...(parsed.data.response ? { response: parsed.data.response } : {}),
      });
      if (!updated) throw new AppError(404, "request_not_found");
      if (String(updated.status) !== parsed.data.status) throw new AppError(409, "request_not_pending");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "inbox.request_answered", targetType: "request", targetId: String(updated.id), meta: { status: parsed.data.status } });
      return c.json({ ok: true, item: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
