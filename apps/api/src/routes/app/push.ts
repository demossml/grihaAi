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

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
  return promise;
}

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
      const summary = store.getNotificationSummary(user.tenantId, user.id);
      return c.json({
        ok: true,
        badgeCount: summary.badgeCount,
        unread: summary.badgeCount,
        unreadNotifications: summary.unreadOtherNotifications,
        unreadRoomMessages: summary.unreadMessages,
        unreadOther: summary.unreadOtherNotifications,
        rooms: summary.rooms,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/events", (c) => {
    try {
      const user = appUser(c);
      const encoder = new TextEncoder();
      let closed = false;
      c.req.raw.signal.addEventListener("abort", () => {
        closed = true;
      }, { once: true });
      let last = "";
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("retry: 2000\n\n"));
          let lastPing = Date.now();
          const tick = async (): Promise<void> => {
            while (!closed && !c.req.raw.signal.aborted) {
              const summary = store.getNotificationSummary(user.tenantId, user.id);
              const signature = JSON.stringify(summary);
              if (signature !== last) {
                last = signature;
                controller.enqueue(encoder.encode(`event: summary.updated\ndata: ${JSON.stringify(summary)}\n\n`));
                lastPing = Date.now();
              } else if (Date.now() - lastPing >= 20_000) {
                controller.enqueue(encoder.encode(": ping\n\n"));
                lastPing = Date.now();
              }
              await delay(1000);
            }
            try {
              controller.close();
            } catch {
              // stream already closed by the client
            }
          };
          void tick().catch(() => {
            try { controller.close(); } catch { /* ignore */ }
          });
        },
        cancel() {
          closed = true;
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          Connection: "keep-alive",
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/notifications/:id/read", (c) => {
    try {
      const user = appUser(c);
      const updated = store.markNotificationRead(c.req.param("id"), user.tenantId, user.id);
      const summary = store.getNotificationSummary(user.tenantId, user.id);
      return c.json({ ok: true, updated, badgeCount: summary.badgeCount, summary });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/notifications/read-all", (c) => {
    try {
      const user = appUser(c);
      const read = store.markAllIncomingRead(user.tenantId, user.id);
      const after = store.getNotificationSummary(user.tenantId, user.id);
      return c.json({ ok: true, updated: read.notifications, rooms: read.rooms, messages: read.messages, badgeCount: after.badgeCount, summary: after });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/events", async (c) => {
    try {
      const user = appUser(c);
      const parsed = z.object({
        event: z.enum(["notification_click", "badge_error", "subscription_change"]),
        notificationId: z.string().max(120).optional(),
        action: z.string().max(40).optional(),
        reason: z.string().max(120).optional(),
        badgeCount: z.number().int().min(0).max(100_000).optional(),
        roomId: z.string().max(120).optional(),
        ok: z.boolean().optional(),
      }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const data = parsed.data;
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: `push.client.${data.event}`,
        targetType: "push",
        targetId: data.notificationId ?? "client",
        meta: {
          ...(data.notificationId ? { notificationId: data.notificationId } : {}),
          ...(data.action ? { action: data.action } : {}),
          ...(data.reason ? { reason: data.reason } : {}),
          ...(data.badgeCount !== undefined ? { badgeCount: data.badgeCount } : {}),
          ...(data.roomId ? { roomId: data.roomId } : {}),
          ...(data.ok !== undefined ? { ok: data.ok } : {}),
        },
      });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
