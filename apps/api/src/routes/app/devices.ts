import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { sessionScopesAllowGrant } from "../../app/auth/permissions.js";

const DeviceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  platform: z.enum(["ios", "android", "web", "desktop", "other"]).optional(),
  scopes: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
});

export function createDeviceRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, devices: store.listClientDevices(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = DeviceSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      // AUTH-01: a scope-limited session cannot create a device with wider/unscoped access.
      const session = c.get("appSession");
      if (!sessionScopesAllowGrant(session?.scopes, parsed.data.scopes)) {
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "device.scope_denied",
          targetType: "route",
          targetId: "/devices",
          meta: { method: "POST", scopes: session?.scopes },
        });
        return c.json({ ok: false, error: "scope_denied", details: { scopes: session?.scopes } }, 403);
      }
      const device = store.createClientDevice({
        tenantId: user.tenantId,
        userId: user.id,
        name: parsed.data.name,
        ...(parsed.data.platform ? { platform: parsed.data.platform } : {}),
        ...(parsed.data.scopes ? { scopes: parsed.data.scopes } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "device.create", targetType: "device", targetId: device.id });
      return c.json({ ok: true, device }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const revoked = store.revokeClientDevice(c.req.param("id"), user.tenantId, user.id);
      if (!revoked) throw new AppError(404, "device_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "device.revoke", targetType: "device", targetId: c.req.param("id") });
      return c.json({ ok: true, revoked: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
