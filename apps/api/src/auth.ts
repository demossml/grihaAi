import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type { GrihaSessionScope } from "@griha/shared-types";
import type { AuthStore, ValidatedToken } from "./auth-store.js";

export interface AuthPrincipal {
  kind: "admin" | "session";
  scopes: GrihaSessionScope[];
  sessionId?: string;
  mode?: string;
}

const MODE_SCOPES: Readonly<Record<string, readonly GrihaSessionScope[]>> = {
  untrusted: ["read", "chat:read", "tools:read"],
  read: ["read", "chat:read", "tools:read"],
  standard: [
    "read",
    "chat:read",
    "chat:send",
    "docs:ingest",
    "report:render",
    "mcp:call",
    "tools:read",
    "tools:write",
  ],
  supervised: [
    "read",
    "supervised",
    "chat:read",
    "chat:send",
    "docs:ingest",
    "report:render",
    "learning:approve",
    "mcp:call",
    "tools:read",
    "tools:write",
  ],
  full: [
    "read",
    "supervised",
    "full",
    "chat:read",
    "chat:send",
    "docs:ingest",
    "report:render",
    "learning:approve",
    "system:update",
    "fleet:operate",
    "mcp:call",
    "tools:read",
    "tools:write",
    "tools:exec",
  ],
};

/** A peer forward can only narrow session scopes via X-Griha-Mode-Limit. */
export function clampScopesForModeHeader(
  scopes: GrihaSessionScope[],
  headerMode: string | undefined,
): GrihaSessionScope[] {
  if (!headerMode) return scopes;
  const allowed = MODE_SCOPES[headerMode.trim().toLowerCase()];
  if (!allowed) return scopes;
  const expanded: GrihaSessionScope[] = scopes.includes("full") ? [...allowed] : scopes;
  return expanded.filter((scope) => allowed.includes(scope));
}

declare module "hono" {
  interface ContextVariableMap {
    authPrincipal?: AuthPrincipal;
  }
}

/**
 * API-key guard (legacy routes). Accepts `Authorization: Bearer <key>` or
 * `X-API-Key: <key>`. Fail-closed when no key is configured.
 */
/** Constant-time comparison of API keys/tokens (R-29). */
export function keysEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function requireAuth(apiKey?: string): MiddlewareHandler {
  return async (c, next) => {
    if (!apiKey) {
      return c.json({ ok: false, error: "API key is not configured" }, 401);
    }
    const auth = c.req.header("Authorization") ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined;
    const provided = bearer ?? c.req.header("X-API-Key");
    if (!provided || !keysEqual(provided, apiKey)) {
      return c.json({ ok: false, error: "Unauthorized" }, 401);
    }
    await next();
  };
}

/**
 * Auth for control-plane routes: admin API key OR a scoped bearer session
 * token. The caller is stored in `c.var.authPrincipal` for scope checks.
 */
export function requireAnyAuth(apiKey: string | undefined, authStore?: AuthStore): MiddlewareHandler {
  return async (c, next) => {
    const auth = c.req.header("Authorization") ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined;
    if (apiKey && bearer && keysEqual(bearer, apiKey)) {
      c.set("authPrincipal", { kind: "admin", scopes: ["full"] });
      await next();
      return;
    }
    const headerKey = c.req.header("X-API-Key");
    if (apiKey && headerKey && keysEqual(headerKey, apiKey)) {
      c.set("authPrincipal", { kind: "admin", scopes: ["full"] });
      await next();
      return;
    }
    if (authStore && bearer) {
      const validated: ValidatedToken | null = authStore.validateToken(bearer);
      if (validated) {
        c.set("authPrincipal", {
          kind: "session",
          scopes: clampScopesForModeHeader(
            validated.scopes,
            c.req.header("X-Griha-Mode-Limit"),
          ),
          sessionId: validated.sessionId,
          mode: validated.mode,
        });
        await next();
        return;
      }
    }
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  };
}

/**
 * Per-RPC scope guard. Admin key bypasses; a session token must hold at least
 * one of the accepted scopes. `full` is a wildcard, `read` covers GET reads.
 */
export function requireScope(...accepted: GrihaSessionScope[]): MiddlewareHandler {
  return async (c, next) => {
    const principal = c.get("authPrincipal") as AuthPrincipal | undefined;
    if (!principal) {
      return c.json({ ok: false, error: "Unauthorized" }, 401);
    }
    if (principal.kind === "admin" || principal.scopes.includes("full")) {
      await next();
      return;
    }
    const ok = principal.scopes.some((scope) => accepted.includes(scope));
    if (!ok) {
      return c.json(
        { ok: false, error: "Forbidden", requiredScope: accepted.join("|") },
        403,
      );
    }
    await next();
  };
}

