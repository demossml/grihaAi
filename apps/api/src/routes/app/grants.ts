import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const GrantSchema = z.object({
  resourceType: z.enum(["memory", "file", "chat", "task"]),
  resourceId: z.string().min(1).max(120),
  subjectUserId: z.string().min(1).max(80),
  permission: z.enum(["read", "read_write"]),
  expiresAt: z.string().datetime().optional(),
});

/** R-38: resource grants (owner/admin) — explicit read / read_write access to files, memory, chats, tasks. */
export function createGrantRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const resourceType = c.req.query("resourceType") ?? undefined;
      const resourceId = c.req.query("resourceId") ?? undefined;
      const subjectId = c.req.query("subjectId") ?? undefined;
      return c.json({
        ok: true,
        grants: store.listGrants(user.tenantId, {
          ...(resourceType ? { resourceType } : {}),
          ...(resourceId ? { resourceId } : {}),
          ...(subjectId ? { subjectId } : {}),
        }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "capability_denied", { capability: "grants.manage" });
      const parsed = GrantSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const subject = store.getUser(parsed.data.subjectUserId);
      if (!subject || subject.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      if (subject.id === user.id) throw new AppError(400, "grant_to_self_forbidden");
      if (parsed.data.resourceType === "chat") {
        const conv = store.getConversation(parsed.data.resourceId);
        if (!conv || conv.tenantId !== user.tenantId) throw new AppError(404, "conversation_not_found");
      } else if (parsed.data.resourceType === "memory") {
        // resourceId of a memory grant is the owner user id whose memory is shared.
        const owner = store.getUser(parsed.data.resourceId);
        if (!owner || owner.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      }
      const grant = store.createGrant({
        tenantId: user.tenantId,
        resourceType: parsed.data.resourceType,
        resourceId: parsed.data.resourceId,
        subjectId: subject.id,
        permission: parsed.data.permission,
        createdBy: user.id,
        ...(parsed.data.expiresAt ? { expiresAt: parsed.data.expiresAt } : {}),
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "grant.create",
        targetType: parsed.data.resourceType,
        targetId: parsed.data.resourceId,
        meta: { subjectId: subject.id, permission: grant.permission },
      });
      return c.json({ ok: true, grant }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "capability_denied", { capability: "grants.manage" });
      const ok = store.deleteGrant(c.req.param("id"), user.tenantId);
      if (!ok) throw new AppError(404, "grant_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "grant.delete", targetType: "grant", targetId: c.req.param("id") });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
