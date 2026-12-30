import { createHash, randomInt } from "node:crypto";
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

const PairConfirmSchema = z.object({
  code: z.string().trim().min(1).max(16),
  deviceId: z.string().trim().min(1).max(120).optional(),
  deviceName: z.string().trim().min(1).max(120).optional(),
  platform: z.enum(["ios", "android", "web", "desktop", "other"]).optional(),
  decision: z.enum(["approve", "deny"]),
});

const pairFailures = new Map<string, { count: number; resetAt: number }>();

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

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

  app.post("/pair/start", (c) => {
    try {
      const user = appUser(c);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      if (store.countActiveDevicePairCodes(user.tenantId, user.id, nowIso) >= 3) {
        throw new AppError(429, "pair_rate_limited");
      }
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const expiresAt = new Date(nowMs + 10 * 60_000).toISOString();
      store.createDevicePairCode({ tenantId: user.tenantId, userId: user.id, codeHash: sha256(code), expiresAt });
      return c.json({ ok: true, code, expiresAt });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/pair/pending", (c) => {
    try {
      const user = appUser(c);
      const rows = store.listPendingDevicePairCodes(user.tenantId, user.id, new Date().toISOString());
      return c.json({
        ok: true,
        codes: rows.map((row) => ({
          id: row.id,
          ...(row.device_id ? { deviceId: String(row.device_id) } : {}),
          expiresAt: row.expires_at,
          createdAt: row.created_at,
        })),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/pair/confirm", async (c) => {
    try {
      const user = appUser(c);
      const nowMs = Date.now();
      const key = `${user.tenantId}:${user.id}`;
      const bucket = pairFailures.get(key);
      if (bucket && bucket.resetAt > nowMs && bucket.count >= 5) {
        throw new AppError(429, "pair_rate_limited");
      }
      const fail = (): void => {
        const current = pairFailures.get(key);
        if (!current || current.resetAt <= nowMs) pairFailures.set(key, { count: 1, resetAt: nowMs + 60_000 });
        else current.count += 1;
      };
      const parsed = PairConfirmSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        fail();
        throw new AppError(400, "pair_code_invalid");
      }
      const codeHash = sha256(parsed.data.code);
      const record = store.findDevicePairCodeByHash(codeHash, user.tenantId);
      if (!record) {
        fail();
        throw new AppError(404, "pair_code_invalid");
      }
      const codeUserId = String(record.user_id ?? "");
      if (codeUserId !== user.id && user.role !== "owner" && user.role !== "admin") {
        fail();
        throw new AppError(404, "pair_code_invalid");
      }
      const nowIso = new Date(nowMs).toISOString();
      if (String(record.expires_at) <= nowIso) {
        fail();
        store.markDevicePairCode(String(record.id), user.tenantId, { status: "expired" });
        throw new AppError(400, "pair_code_invalid");
      }
      if (String(record.status) !== "pending") {
        fail();
        throw new AppError(400, "pair_code_invalid");
      }
      if (parsed.data.decision === "deny") {
        store.markDevicePairCode(String(record.id), user.tenantId, { status: "denied" });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "device.pair.denied", targetType: "device_pair_code", targetId: String(record.id) });
        return c.json({ ok: true, status: "denied" });
      }
      const device = store.createClientDevice({
        tenantId: user.tenantId,
        userId: codeUserId || user.id,
        name: parsed.data.deviceName ?? "Подключённое устройство",
        ...(parsed.data.platform ? { platform: parsed.data.platform } : {}),
      });
      store.markDevicePairCode(String(record.id), user.tenantId, { status: "used", deviceId: device.id });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "device.paired", targetType: "device", targetId: device.id, meta: { codeId: String(record.id) } });
      pairFailures.delete(key);
      return c.json({ ok: true, status: "approved", device });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
