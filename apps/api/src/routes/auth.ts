import { Hono } from "hono";
import type { GrihaRuntimeMode, GrihaSessionScope } from "@griha/shared-types";
import { requireAnyAuth, requireScope } from "../auth.js";
import type { AuthStore } from "../auth-store.js";

/**
 * Pairing + session lifecycle. Admin/full auth creates pairing codes and
 * revokes sessions; claiming a pairing code is public (the code is the secret).
 */
export function authRoutes(apiKey: string | undefined, authStore: AuthStore): Hono {
  const app = new Hono();

  // OAuth-style token endpoint for MCP clients: exchange a one-time pairing
  // code for a bearer token. Accepts JSON or form-urlencoded.
  app.post("/oauth/token", async (c) => {
    const contentType = c.req.header("Content-Type") ?? "";
    let code: string | undefined;
    let device: string | undefined;
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const body = await c.req.parseBody();
      code = typeof body.code === "string" ? body.code : undefined;
      device = typeof body.device === "string" ? body.device : undefined;
    } else {
      const body = (await c.req.json().catch(() => ({}))) as { code?: string; device?: string };
      code = body.code;
      device = body.device;
    }
    if (!code) return c.json({ error: "invalid_request", error_description: "code is required" }, 400);
    const result = authStore.claimPairingCode(code, { device });
    if (!result.ok) {
      return c.json({ error: "invalid_grant", error_description: result.error ?? "invalid code" }, 400);
    }
    return c.json({
      access_token: result.token,
      token_type: "Bearer",
      expires_in: 30 * 24 * 60 * 60,
      scope: result.scopes?.join(" "),
      session_id: result.sessionId,
    });
  });

  // Public: claim a one-time pairing code.
  app.post("/pairing/claim", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { code?: string; device?: string };
    if (!body.code || typeof body.code !== "string") {
      return c.json({ ok: false, error: "code is required" }, 400);
    }
    const result = authStore.claimPairingCode(body.code, { device: body.device });
    if (!result.ok) return c.json(result, 401);
    return c.json(result);
  });

  const protectedApp = new Hono();
  protectedApp.use("*", requireAnyAuth(apiKey, authStore));

  protectedApp.post("/pairing-code", requireScope("full"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      scopes?: GrihaSessionScope[];
      mode?: GrihaRuntimeMode;
      ttlMs?: number;
      device?: string;
    };
    const pairing = authStore.createPairingCode({
      scopes: body.scopes,
      mode: body.mode,
      ttlMs: body.ttlMs,
    });
    return c.json({ ok: true, ...pairing });
  });

  protectedApp.get("/sessions", requireScope("full"), async (c) =>
    c.json({ sessions: authStore.listSessions() }),
  );

  protectedApp.post("/revoke/:id", requireScope("full"), async (c) => {
    const revoked = authStore.revoke(c.req.param("id"));
    return c.json(revoked ? { ok: true } : { ok: false, error: "not found" }, revoked ? 200 : 404);
  });

  protectedApp.post("/revoke-all", requireScope("full"), async (c) =>
    c.json({ ok: true, revoked: authStore.revokeAll() }),
  );

  app.route("/", protectedApp);
  return app;
}
