import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { canGrantRole } from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const CreateInviteSchema = z.object({
  role: z.enum(["admin", "employee", "member", "viewer"]).optional(),
  conversationId: z.string().min(1).optional(),
  conversationRole: z.enum(["editor", "viewer"]).optional(),
  ttlHours: z.number().int().positive().max(24 * 30).optional(),
});

export function createInviteRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, invites: store.listInvites(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = CreateInviteSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const targetRole = parsed.data.role ?? "member";
      // Коды приглашения создаёт только суперадмин (owner); админ может всё остальное.
      if (user.role !== "owner") {
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "invite.create.denied",
          targetType: "invite",
          targetId: "new",
          meta: { actorRole: user.role, targetRole },
        });
        throw new AppError(403, "capability_denied", { capability: "invites.manage" });
      }
      if (!canGrantRole(user.role, targetRole)) {
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "invite.create.denied",
          targetType: "invite",
          targetId: "new",
          meta: { actorRole: user.role, targetRole },
        });
        throw new AppError(403, targetRole === "admin" ? "admin_role_requires_owner" : "role_grant_forbidden");
      }
      if (parsed.data.conversationId) {
        const conv = store.getConversation(parsed.data.conversationId);
        if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "conversation_not_found");
        const convRole = store.getConversationRole(conv.id, user.id);
        if (convRole !== "owner" && user.role !== "owner" && user.role !== "admin") throw new AppError(403, "conversation_share_forbidden");
      }
      const invite = store.createInvite({
        tenantId: user.tenantId,
        createdBy: user.id,
        role: targetRole,
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
        ...(parsed.data.conversationRole ? { conversationRole: parsed.data.conversationRole } : {}),
        ...(parsed.data.ttlHours ? { ttlMs: parsed.data.ttlHours * 3_600_000 } : {}),
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "invite.create",
        targetType: "invite",
        targetId: invite.id,
        meta: { role: targetRole, ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId, conversationRole: parsed.data.conversationRole ?? "editor" } : {}) },
      });
      return c.json({ ok: true, invite }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
