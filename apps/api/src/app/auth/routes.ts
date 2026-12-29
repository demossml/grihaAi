import { Hono } from "hono";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ROLE_CAPABILITIES } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { User } from "@griha/secretary-core";
import type { SecretaryAppConfig } from "../config.js";
import { AppError, appErrorResponse } from "../errors.js";
import { APP_SESSION_COOKIE, clearSessionCookie, setSessionCookie } from "./middleware.js";
import { sessionScopesAllowGrant } from "./permissions.js";

function ensureOwner(store: SecretaryStore, config: SecretaryAppConfig): User {
  if (!config.ownerTelegramId) {
    throw new AppError(503, "owner_not_configured", { message: "GRIHA_MINI_OWNER_IDS or config.ownerUserId is required" });
  }
  return store.ensureOwner(config.ownerTelegramId);
}

function devTokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isLoopbackAddress(address: string): boolean {
  const addr = address.trim().toLowerCase();
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1" || addr.startsWith("127.");
}

export function assertDevAccess(
  c: { req: { url: string; header: (name: string) => string | undefined } },
  config: SecretaryAppConfig,
): void {
  if (!config.devMode) throw new AppError(404, "not_found");
  const token = c.req.header("x-griha-dev-token")?.trim() ?? "";
  // Если dev-токен задан, он обязателен всегда — loopback больше не «пропуск».
  if (config.devToken) {
    if (!token || !devTokenMatches(token, config.devToken)) throw new AppError(403, "dev_access_denied");
    return;
  }
  // R-29: за локальным reverse-proxy у любого внешнего клиента socket-адрес равен
  // 127.0.0.1. Поэтому любой признак проксирования отменяет доверие к loopback.
  const forwarded = (c.req.header("x-forwarded-for") ?? c.req.header("x-real-ip") ?? c.req.header("forwarded") ?? "").trim();
  if (forwarded) throw new AppError(403, "dev_access_denied");
  const remote = (c as unknown as { env?: { incoming?: { socket?: { remoteAddress?: string } } } }).env?.incoming?.socket?.remoteAddress;
  if (remote) {
    if (isLoopbackAddress(remote)) return;
    throw new AppError(403, "dev_access_denied");
  }
  // Embedded/test callers without a socket (app.request): keep the Host check.
  try {
    const host = new URL(c.req.url).hostname;
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") return;
  } catch {
    // fall through to deny
  }
  throw new AppError(403, "dev_access_denied");
}

/** V4-06: scope-ограниченная сессия может менять только при наличии write (или без ограничений). */
function sessionHasWriteScope(scopes: readonly string[] | undefined): boolean {
  if (!scopes || scopes.length === 0 || scopes.includes("*")) return true;
  return scopes.includes("write");
}

function scopeDenied(
  c: Context,
  store: SecretaryStore,
  found: { user: { tenantId: string; id: string }; session: { scopes?: readonly string[] } },
  targetId: string,
): Response {
  store.appendAudit({
    tenantId: found.user.tenantId,
    userId: found.user.id,
    action: "device.scope_denied",
    targetType: "route",
    targetId,
    meta: { method: "POST", scopes: found.session.scopes ?? [] },
  });
  return c.json({ ok: false, error: "scope_denied", details: { scopes: found.session.scopes ?? [] } }, 403);
}

export function createAuthRoutes(store: SecretaryStore, config: SecretaryAppConfig): Hono {
  const app = new Hono();

  app.post("/pair/claim", async (c) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const parsed = z.object({ code: z.string().min(4).max(32) }).safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      const claim = store.claimPairCodeRecord(parsed.data.code);
      if (!claim) throw new AppError(400, "pairing_invalid");
      const user = claim.user;
      const session = store.createSession(user.id, undefined, {
        ...(claim.deviceId ? { deviceId: claim.deviceId } : {}),
        ...(claim.scopes ? { scopes: claim.scopes } : {}),
      });
      setSessionCookie(c, session.token, session.expiresAt);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "auth.pair.claim",
        ...(claim.deviceId ? { targetType: "device", targetId: claim.deviceId } : {}),
      });
      return c.json({
        ok: true,
        user,
        expiresAt: session.expiresAt,
        ...(claim.deviceId ? { deviceId: claim.deviceId } : {}),
        ...(claim.scopes ? { scopes: claim.scopes } : {}),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/invite/claim", async (c) => {
    try {
      const parsed = z.object({ code: z.string().trim().min(4).max(64), displayName: z.string().trim().min(1).max(80) }).safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      // R-45: per-tenant user quota (GRIHA_TENANT_MAX_USERS, default 100; 0 = unlimited).
      const invite = store.peekInvite(parsed.data.code);
      const maxUsersRaw = Number(process.env.GRIHA_TENANT_MAX_USERS ?? "");
      const maxUsers = Number.isFinite(maxUsersRaw) && maxUsersRaw >= 0 ? Math.floor(maxUsersRaw) : 100;
      if (invite?.valid && maxUsers > 0 && store.tenantUserCount(invite.tenantId) >= maxUsers) {
        throw new AppError(429, "tenant_user_quota_exceeded", { limit: maxUsers });
      }
      const user = store.redeemInvite(parsed.data.code, null, parsed.data.displayName, { maxUsers });
      if (!user) {
        // AUTH-04: the quota check also runs inside redeemInvite's transaction; distinguish the
        // race-loser (quota reached) from an invalid invite.
        const raced = store.peekInvite(parsed.data.code);
        if (raced?.valid && maxUsers > 0 && store.tenantUserCount(raced.tenantId) >= maxUsers) {
          throw new AppError(429, "tenant_user_quota_exceeded", { limit: maxUsers });
        }
        throw new AppError(400, "invite_invalid");
      }
      const session = store.createSession(user.id);
      setSessionCookie(c, session.token, session.expiresAt);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "auth.invite.claim" });
      try {
        store.notifyInviteClaimed({
          tenantId: user.tenantId,
          userId: user.id,
          ...(user.displayName ? { displayName: user.displayName } : {}),
          ...(invite?.id ? { inviteId: invite.id } : {}),
          ...(invite?.spaceId ? { spaceId: invite.spaceId } : {}),
          appBaseUrl: config.appBaseUrl,
        });
      } catch {
        // Notification is best effort: registration already succeeded.
      }
      return c.json({ ok: true, user, expiresAt: session.expiresAt });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/reentry/claim", async (c) => {
    try {
      const parsed = z.object({ code: z.string().trim().min(8).max(128) }).safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const claim = store.claimReentryCode(parsed.data.code);
      if (!claim) throw new AppError(400, "reentry_invalid");
      const user = claim.user;
      const session = store.createSession(user.id);
      setSessionCookie(c, session.token, session.expiresAt);
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "auth.reentry.claim",
        targetType: "user",
        targetId: user.id,
        meta: { usedCount: claim.usedCount, maxUses: claim.maxUses },
      });
      return c.json({ ok: true, user, expiresAt: session.expiresAt });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/pair/create", async (c) => {
    const token = getCookie(c, APP_SESSION_COOKIE);
    const found = token ? store.getSession(token) : null;
    if (!found) return c.json({ ok: false, error: "app_auth_required" }, 401);
    if (found.user.role !== "owner" && found.user.role !== "admin") {
      return c.json({ ok: false, error: "forbidden" }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const parsed = z
      .object({
        deviceId: z.string().min(1).max(120).optional(),
        deviceName: z.string().trim().min(1).max(120).optional(),
        platform: z.enum(["ios", "android", "web", "desktop", "other"]).optional(),
        scopes: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
      })
      .safeParse(body);
    if (!parsed.success) return c.json({ ok: false, error: "validation_error" }, 400);
    let deviceId = parsed.data.deviceId;
    let scopes = parsed.data.scopes;
    const creatingDevice = !deviceId && Boolean(parsed.data.scopes || parsed.data.deviceName || parsed.data.platform);
    if (deviceId) {
      const existing = store.listClientDevices(found.user.tenantId, found.user.id).find((device) => device.id === deviceId && !device.revokedAt);
      if (!existing) return c.json({ ok: false, error: "device_not_found" }, 404);
      scopes = existing.scopes;
    } else if (creatingDevice) {
      // createClientDevice defaults to ["read"]; validate the effective grant below.
      scopes = parsed.data.scopes ?? ["read"];
    }
    // AUTH-01 / V4-06: a scope-limited session may only re-grant a subset of its own scopes —
    // и проверка идёт ДО INSERT в client_devices, при 403 устройство не остаётся в списке.
    if (!sessionScopesAllowGrant(found.session.scopes, scopes)) {
      store.appendAudit({
        tenantId: found.user.tenantId,
        userId: found.user.id,
        action: "device.scope_denied",
        targetType: "route",
        targetId: "/auth/pair/create",
        meta: { method: "POST", scopes: found.session.scopes },
      });
      return c.json({ ok: false, error: "scope_denied", details: { scopes: found.session.scopes } }, 403);
    }
    if (creatingDevice) {
      const device = store.createClientDevice({
        tenantId: found.user.tenantId,
        userId: found.user.id,
        name: parsed.data.deviceName ?? `Paired ${parsed.data.platform ?? "device"}`,
        ...(parsed.data.platform ? { platform: parsed.data.platform } : {}),
        ...(parsed.data.scopes ? { scopes: parsed.data.scopes } : {}),
      });
      deviceId = device.id;
      scopes = device.scopes;
    }
    const pair = store.createPairCode(found.user.id, undefined, {
      ...(deviceId ? { deviceId } : {}),
      ...(scopes ? { scopes } : {}),
      ...(parsed.data.deviceName ? { deviceName: parsed.data.deviceName } : {}),
      ...(parsed.data.platform ? { platform: parsed.data.platform } : {}),
    });
    store.appendAudit({
      tenantId: found.user.tenantId,
      userId: found.user.id,
      action: "auth.pair.create",
      ...(deviceId ? { targetType: "device", targetId: deviceId } : {}),
    });
    return c.json({
      ok: true,
      code: pair.code,
      expiresAt: pair.expiresAt,
      ...(deviceId ? { deviceId } : {}),
      ...(scopes ? { scopes } : {}),
    });
  });

  app.post("/pair/request", async (c) => {
    try {
      assertDevAccess(c, config);
      const user = ensureOwner(store, config);
      const pair = store.createPairCode(user.id);
      return c.json({ ok: true, code: pair.code, expiresAt: pair.expiresAt, user });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/dev-login", async (c) => {
    try {
      assertDevAccess(c, config);
      const user = ensureOwner(store, config);
      const session = store.createSession(user.id);
      setSessionCookie(c, session.token, session.expiresAt);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "auth.dev_login" });
      return c.json({ ok: true, user, expiresAt: session.expiresAt });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/claims", async (c) => {
    try {
      assertDevAccess(c, config);
      const user = ensureOwner(store, config);
      const pair = store.createPairCode(user.id);
      return c.json({ ok: true, code: pair.code, expiresAt: pair.expiresAt });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/sessions", (c) => {
    const token = getCookie(c, APP_SESSION_COOKIE);
    const found = token ? store.getSession(token) : null;
    if (!found) return c.json({ ok: false, error: "app_auth_required" }, 401);
    return c.json({ ok: true, sessions: store.listSessions(found.user.id).map((s) => ({ ...s })) });
  });

  app.post("/sessions/:id/revoke", (c) => {
    const token = getCookie(c, APP_SESSION_COOKIE);
    const found = token ? store.getSession(token) : null;
    if (!found) return c.json({ ok: false, error: "app_auth_required" }, 401);
    if (!sessionHasWriteScope(found.session.scopes)) return scopeDenied(c, store, found, "/auth/sessions/:id/revoke");
    const sessionId = c.req.param("id");
    const revoked = store.revokeSessionById(sessionId, found.user.id);
    if (!revoked) return c.json({ ok: false, error: "session_not_found" }, 404);
    store.appendAudit({ tenantId: found.user.tenantId, userId: found.user.id, action: "auth.session.revoke", targetType: "session", targetId: sessionId });
    return c.json({ ok: true, revoked: sessionId });
  });

  app.post("/logout", (c) => {
    const token = getCookie(c, APP_SESSION_COOKIE);
    const found = token ? store.getSession(token) : null;
    // V4-06: read-only device-сессия не должна разлогинивать весь аккаунт владельца.
    if (found && !sessionHasWriteScope(found.session.scopes)) return scopeDenied(c, store, found, "/auth/logout");
    if (found) {
      store.revokeAllSessions(found.user.id);
      store.appendAudit({ tenantId: found.user.tenantId, userId: found.user.id, action: "auth.logout" });
    }
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  return app;
}

export { ensureOwner };
