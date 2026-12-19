import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const CreateInviteSchema = z.object({
  role: z.enum(["admin", "member", "viewer"]).optional(),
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
      const invite = store.createInvite({
        tenantId: user.tenantId,
        createdBy: user.id,
        ...(parsed.data.role ? { role: parsed.data.role } : {}),
        ...(parsed.data.ttlHours ? { ttlMs: parsed.data.ttlHours * 3_600_000 } : {}),
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "invite.create",
        targetType: "invite",
        targetId: invite.id,
        meta: { role: parsed.data.role ?? "member" },
      });
      return c.json({ ok: true, invite }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
