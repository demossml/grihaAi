import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

export function createMemberRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, members: store.listUsers(user.tenantId).map((m) => ({ id: m.id, displayName: m.displayName, telegramId: m.telegramId, role: m.role, timezone: m.timezone, createdAt: m.createdAt })) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "member_manage_forbidden");
      const parsed = z.object({ role: z.enum(["admin", "member", "viewer"]) }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const target = store.getUser(c.req.param("id"));
      if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      if (target.role === "owner") throw new AppError(403, "owner_role_immutable");
      if (user.role !== "owner" && parsed.data.role === "admin") throw new AppError(403, "admin_role_requires_owner");
      const updated = store.updateUser(target.id, { role: parsed.data.role });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "member.role.update", targetType: "user", targetId: target.id, meta: { role: parsed.data.role } });
      return c.json({ ok: true, member: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
