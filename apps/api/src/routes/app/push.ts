import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

/** R-31: only well-known Web Push endpoints are accepted (no arbitrary URLs → no SSRF via push). */
const DEFAULT_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "web.push.apple.com",
  "push.apple.com",
  ".notify.windows.com",
];

export function isAllowedPushEndpoint(endpoint: string, env: NodeJS.ProcessEnv = process.env): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (DEFAULT_PUSH_HOSTS.some((allowed) => (allowed.startsWith(".") ? host.endsWith(allowed) : host === allowed || host.endsWith(`.${allowed}`)))) return true;
  const extra = (env.GRIHA_PUSH_ALLOWED_HOSTS ?? "").split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  return extra.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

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
      if (!isAllowedPushEndpoint(parsed.data.endpoint)) throw new AppError(400, "push_endpoint_forbidden");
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
