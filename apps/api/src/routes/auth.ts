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

  // OAuth-style token endpoint: supports PKCE authorization_code and the
  // one-time pairing_code exchange. Accepts JSON or form-urlencoded.
  app.post("/oauth/token", async (c) => {
    const contentType = c.req.header("Content-Type") ?? "";
    let code: string | undefined;
    let device: string | undefined;
    let grantType: string | undefined;
    let codeVerifier: string | undefined;
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const body = await c.req.parseBody();
      code = typeof body.code === "string" ? body.code : undefined;
      device = typeof body.device === "string" ? body.device : undefined;
      grantType = typeof body.grant_type === "string" ? body.grant_type : undefined;
      codeVerifier = typeof body.code_verifier === "string" ? body.code_verifier : undefined;
    } else {
      const body = (await c.req.json().catch(() => ({}))) as {
        code?: string;
        device?: string;
        grant_type?: string;
        code_verifier?: string;
      };
      code = body.code;
      device = body.device;
      grantType = body.grant_type;
      codeVerifier = body.code_verifier;
    }
    if (!code) return c.json({ error: "invalid_request", error_description: "code is required" }, 400);
    const result =
      grantType === "authorization_code" || codeVerifier !== undefined
        ? authStore.claimAuthorizationCode(code, codeVerifier ?? "", { device })
        : authStore.claimPairingCode(code, { device });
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

  protectedApp.post("/oauth/authorize", requireScope("full"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      code_challenge?: string;
      code_challenge_method?: "S256";
      scopes?: GrihaSessionScope[];
      mode?: GrihaRuntimeMode;
      redirect_uri?: string;
    };
    if (!body.code_challenge) {
      return c.json({ error: "invalid_request", error_description: "code_challenge is required" }, 400);
    }
    try {
      const record = authStore.createAuthorizationCode({
        codeChallenge: body.code_challenge,
        codeChallengeMethod: body.code_challenge_method,
        scopes: body.scopes,
        mode: body.mode,
        redirectUri: body.redirect_uri,
      });
      return c.json({
        code: record.code,
        expires_at: record.expiresAt,
        redirect_uri: record.redirectUri,
        code_challenge_method: record.codeChallengeMethod,
      });
    } catch (err) {
      return c.json(
        { error: "invalid_request", error_description: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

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
