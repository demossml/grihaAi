import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const RerankSettingsSchema = z.object({
  endpoint: z.string().trim().max(500).url().nullable().optional(),
  model: z.string().trim().max(120).nullable().optional(),
});

export function createAppSettingsRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/reranker", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, settings: store.getUserRerankSettings(user.id), enabled: process.env.GRIHA_RERANK_PROVIDER === "1" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.patch("/reranker", async (c) => {
    try {
      const user = appUser(c);
      const parsed = RerankSettingsSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const settings = store.setUserRerankSettings(user.id, parsed.data);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "settings.reranker.update", targetType: "user", targetId: user.id, meta: { hasEndpoint: Boolean(settings.endpoint), model: settings.model ?? null } });
      return c.json({ ok: true, settings });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
