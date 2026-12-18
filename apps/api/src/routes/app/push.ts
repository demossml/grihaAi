import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

export function createPushRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/vapid-public-key", (c) => {
    const key = process.env.GRIHA_VAPID_PUBLIC_KEY?.trim();
    if (!key) return c.json({ ok: false, error: "push_not_configured" }, 404);
    return c.json({ ok: true, publicKey: key });
  });

  app.post("/subscriptions", async (c) => {
    try {
      const user = appUser(c);
      const parsed = z.object({
        endpoint: z.string().url(),
        keys: z.object({ p256dh: z.string().min(8), auth: z.string().min(4) }),
        userAgent: z.string().max(300).optional(),
      }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const sub = store.addPushSubscription({
        tenantId: user.tenantId,
        userId: user.id,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        ...(parsed.data.userAgent ? { userAgent: parsed.data.userAgent } : {}),
      });
      return c.json({ ok: true, subscription: { id: sub.id, endpoint: sub.endpoint, createdAt: sub.createdAt } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/subscriptions", (c) => {
    try {
      const user = appUser(c);
      const subs = store.listPushSubscriptions(user.id).map((s) => ({
        id: s.id,
        endpoint: s.endpoint.replace(/\/[^/]+$/, "/…"),
        createdAt: s.createdAt,
      }));
      return c.json({ ok: true, subscriptions: subs });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/subscriptions/:id", (c) => {
    try {
      const user = appUser(c);
      if (!store.deletePushSubscription(c.req.param("id"), user.id)) throw new AppError(404, "subscription_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/notifications", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, notifications: store.listNotifications(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
