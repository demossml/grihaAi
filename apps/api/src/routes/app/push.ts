import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import type { NotificationDispatcher } from "../../app/notifications/dispatcher.js";
import { publicVapidStatus, resolveVapidConfig } from "../../app/push/vapid.js";

/** R-31: only well-known Web Push endpoints are accepted (no arbitrary URLs → no SSRF via push). */
const NotificationPreferencesSchema = z.object({
  roomMessages: z.enum(["all", "mentions", "muted"]).optional(),
  personalMessages: z.boolean().optional(),
  reminders: z.boolean().optional(),
  approvals: z.boolean().optional(),
  tasks: z.boolean().optional(),
  digests: z.boolean().optional(),
  invites: z.boolean().optional(),
  system: z.boolean().optional(),
  repeatImportant: z.boolean().optional(),
});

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

export interface PushRouteDeps {
  notifications?: NotificationDispatcher;
}

export function createPushRoutes(store: SecretaryStore, deps: PushRouteDeps = {}): Hono {
  const app = new Hono();

  app.get("/vapid-public-key", (c) => {
    const vapid = resolveVapidConfig(store);
    if (!vapid.configured) {
      return c.json({ ok: false, error: vapid.error ?? "push_not_configured" }, 404);
    }
    return c.json({ ok: true, publicKey: vapid.publicKey, subject: vapid.subject });
  });

  app.get("/preferences", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, preferences: store.getNotificationPreferences(user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.put("/preferences", async (c) => {
    try {
      const user = appUser(c);
      const parsed = NotificationPreferencesSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const preferences = store.setNotificationPreferences(user.id, parsed.data);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "push.preferences.updated",
        targetType: "user",
        targetId: user.id,
        meta: { preferences },
      });
      return c.json({ ok: true, preferences });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.patch("/preferences", async (c) => {
    try {
      const user = appUser(c);
      const parsed = NotificationPreferencesSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const preferences = store.setNotificationPreferences(user.id, parsed.data);
      return c.json({ ok: true, preferences });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/status", (c) => {
    try {
      const user = appUser(c);
      const vapid = resolveVapidConfig(store);
      const subscriptions = store.listPushSubscriptions(user.id).length;
      const recent = store.listNotifications(user.tenantId, user.id, 5).map((item) => ({
        id: item.id,
        kind: item.kind,
        status: item.status,
        attempts: item.attempts,
        error: item.error ?? null,
        createdAt: item.createdAt,
      }));
      return c.json({
        ok: true,
        configured: vapid.configured,
        source: vapid.source,
        subject: vapid.subject,
        subscriptions,
        recent,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/test", async (c) => {
    try {
      const user = appUser(c);
      const vapid = resolveVapidConfig(store);
      if (!vapid.configured) {
        return c.json({ ok: false, error: vapid.error ?? "push_not_configured" }, 503);
      }
      if (store.listPushSubscriptions(user.id).length === 0) {
        return c.json({ ok: false, status: "failed", error: "no_push_subscriptions" });
      }
      if (!deps.notifications) {
        return c.json({ ok: false, error: "push_dispatcher_unavailable" }, 503);
      }
      const created = store.createNotification({
        tenantId: user.tenantId,
        userId: user.id,
        kind: "system",
        channels: ["webpush"],
        payload: {
          title: "Гриша",
          body: "Тестовое уведомление — push работает.",
          url: "/app/?tab=settings",
          tag: "griha-push-test",
        },
        idempotencyKey: `push-test:${user.id}:${Date.now()}`,
      });
      await deps.notifications.dispatchDue(20);
      const updated = store.getNotification(created.notification.id);
      const delivered = updated?.status === "delivered";
      return c.json({
        ok: delivered,
        status: updated?.status ?? "unknown",
        error: updated?.error ?? null,
        notificationId: created.notification.id,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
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

  app.get("/summary", (c) => {
    try {
      const user = appUser(c);
      const unread = store.listUnreadNotifications(user.tenantId, user.id, 1000);
      const unreadRoomMessages = store
        .listSpacesForUser(user.tenantId, user.id)
        .reduce((sum, space) => sum + space.unreadCount, 0);
      const unreadOther = unread.filter((item) => {
        const roomId = item.payload.data?.roomId;
        return !(item.kind === "chat" && typeof roomId === "string" && roomId.length > 0);
      }).length;
      const badgeCount = unreadRoomMessages + unreadOther;
      return c.json({
        ok: true,
        badgeCount,
        unread: badgeCount,
        unreadNotifications: unread.length,
        unreadRoomMessages,
        unreadOther,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/notifications/:id/read", (c) => {
    try {
      const user = appUser(c);
      const updated = store.markNotificationRead(c.req.param("id"), user.tenantId, user.id);
      return c.json({ ok: true, updated, badgeCount: store.countUnreadNotifications(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/notifications/read-all", (c) => {
    try {
      const user = appUser(c);
      const updated = store.markAllNotificationsRead(user.tenantId, user.id);
      return c.json({ ok: true, updated, badgeCount: 0 });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
