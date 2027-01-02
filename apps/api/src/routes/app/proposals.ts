import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { executeCalendarTaskTool } from "../../app/turns/calendar-tools.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const ProposalCreate = z.object({
  conversationId: z.string().min(1),
  roomId: z.string().min(1).optional(),
  kind: z.enum(["task", "event", "reminder", "assignment"]).optional(),
  payload: z.object({
    name: z.string().min(1).max(80),
    args: z.record(z.string(), z.unknown()),
  }),
});

const ALLOWED_PROPOSAL_TOOLS = new Set([
  "task_create", "task_update", "task_complete", "task_accept", "task_decline",
  "event_create", "event_update", "reminder_create", "reminder_update",
]);

function proposalErrorStatus(code: string): number {
  if (code === "task_not_found" || code === "event_not_found" || code === "reminder_not_found" || code === "room_not_found" || code === "conversation_not_found") return 404;
  if (code === "conversation_read_only" || code === "forbidden" || code === "capability_denied") return 403;
  return 400;
}

export function createProposalRoutes(store: SecretaryStore, now: () => Date = () => new Date()): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    if (process.env.GRIHA_CALENDAR_TASKS_DISABLED === "1") {
      return c.json({ ok: false, error: "feature_disabled" }, 404);
    }
    await next();
  });

  app.get("/proposals", (c) => {
    try {
      const user = appUser(c);
      store.expirePendingProposals(now().toISOString());
      const status = c.req.query("status") === "all" ? undefined : c.req.query("status") ?? "pending";
      const proposals = store.listPendingProposals(user.tenantId, user.id, {
        ...(status ? { status } : {}),
        ...(c.req.query("conversationId") ? { conversationId: c.req.query("conversationId") } : {}),
      });
      return c.json({ ok: true, proposals });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/proposals", async (c) => {
    try {
      const user = appUser(c);
      const parsed = ProposalCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const conv = store.getConversation(parsed.data.conversationId);
      if (!conv || conv.tenantId !== user.tenantId || !store.canAccessConversation(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      if (!ALLOWED_PROPOSAL_TOOLS.has(parsed.data.payload.name)) throw new AppError(400, "validation_error");
      const roomId = parsed.data.roomId ?? (conv.kind === "group" ? conv.id : undefined);
      if (roomId) {
        const role = store.getConversationRole(roomId, user.id);
        if (!role) throw new AppError(404, "room_not_found");
        if (role === "viewer") throw new AppError(403, "conversation_read_only");
      }
      const id = store.createPendingProposal({
        tenantId: user.tenantId,
        userId: user.id,
        conversationId: conv.id,
        ...(roomId ? { roomId } : {}),
        ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
        payload: parsed.data.payload,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "proposal.created", targetType: "proposal", targetId: id, meta: { kind: parsed.data.kind ?? "task", tool: parsed.data.payload.name } });
      return c.json({ ok: true, proposal: store.getPendingProposal(id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/proposals/:id/accept", (c) => {
    try {
      const user = appUser(c);
      const nowIso = now().toISOString();
      const proposal = store.getPendingProposal(c.req.param("id"));
      if (!proposal || proposal.tenantId !== user.tenantId || proposal.userId !== user.id) throw new AppError(404, "proposal_not_found");
      if (proposal.status === "pending" && proposal.expiresAt <= nowIso) {
        store.expirePendingProposals(nowIso);
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "proposal.expired", targetType: "proposal", targetId: proposal.id });
        throw new AppError(404, "proposal_not_found");
      }
      if (!store.consumePendingProposal(proposal.id, user.id, nowIso)) throw new AppError(404, "proposal_not_found");
      const payload = proposal.payload;
      const name = typeof payload.name === "string" ? payload.name : "";
      const args = payload.args && typeof payload.args === "object" && !Array.isArray(payload.args) ? payload.args as Record<string, unknown> : {};
      if (!ALLOWED_PROPOSAL_TOOLS.has(name)) {
        store.resetPendingProposal(proposal.id, user.id);
        throw new AppError(400, "validation_error");
      }
      const result = executeCalendarTaskTool(store, now, { tenantId: user.tenantId, userId: user.id, conversationId: proposal.conversationId }, name, args);
      if (!result || result.ok !== true) {
        const code = result && typeof result.error === "string" ? result.error : "validation_error";
        store.resetPendingProposal(proposal.id, user.id);
        throw new AppError(proposalErrorStatus(code), code);
      }
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "proposal.accepted", targetType: "proposal", targetId: proposal.id, meta: { tool: name } });
      return c.json({ ok: true, proposal: store.getPendingProposal(proposal.id), result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/proposals/:id/decline", (c) => {
    try {
      const user = appUser(c);
      const nowIso = now().toISOString();
      const proposal = store.getPendingProposal(c.req.param("id"));
      if (!proposal || proposal.tenantId !== user.tenantId || proposal.userId !== user.id) throw new AppError(404, "proposal_not_found");
      if (!store.declinePendingProposal(proposal.id, user.id, nowIso)) throw new AppError(404, "proposal_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "proposal.declined", targetType: "proposal", targetId: proposal.id });
      return c.json({ ok: true, proposal: store.getPendingProposal(proposal.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
