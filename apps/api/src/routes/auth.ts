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
