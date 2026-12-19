import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import type { PeerLinkStore } from "../../peer-links.js";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const LinkSchema = z.object({
  name: z.string().trim().min(1).max(80),
  baseUrl: z.string().url().max(500),
  token: z.string().min(1).max(4000),
  modeCeiling: z.enum(["read", "standard", "supervised", "full"]).optional(),
});

export function createEnvironmentRoutes(store: PeerLinkStore, secretaryStore: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      appUser(c);
      return c.json({ ok: true, environments: store.list() });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = LinkSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      let link;
      try {
        link = store.add(parsed.data);
      } catch (error) {
        throw new AppError(400, "environment_invalid", { message: error instanceof Error ? error.message : "invalid" });
      }
      secretaryStore.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "environment.add",
        targetType: "environment",
        targetId: link.id,
        meta: { modeCeiling: link.modeCeiling, scopes: link.scopes },
      });
      return c.json({ ok: true, environment: link });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const id = c.req.param("id");
      const revoked = store.revoke(id);
      if (!revoked) throw new AppError(404, "environment_not_found");
      secretaryStore.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "environment.revoke",
        targetType: "environment",
        targetId: id,
      });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
