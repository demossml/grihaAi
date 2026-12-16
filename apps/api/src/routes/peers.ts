import { Hono } from "hono";
import type { GrihaRuntimeMode, GrihaSessionScope } from "@griha/shared-types";
import { requireAnyAuth, requireScope } from "../auth.js";
import type { AuthStore } from "../auth-store.js";
import { PeerLinkStore, PeerRelay } from "../peer-links.js";

/**
 * Linked-environment management + relay endpoints. Only full/admin callers can
 * add links; event/MCP relay uses the link's own scoped token and mode ceiling.
 */
export function peerRoutes(options: {
  apiKey?: string;
  authStore?: AuthStore;
  store?: PeerLinkStore;
  relay?: PeerRelay;
}): Hono {
  const app = new Hono();
  const store = options.store ?? new PeerLinkStore();
  const relay = options.relay ?? new PeerRelay(store);
  app.use("*", requireAnyAuth(options.apiKey, options.authStore));

  app.get("/", requireScope("full"), async (c) => c.json({ links: store.list() }));

  app.post("/", requireScope("full"), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      baseUrl?: string;
      token?: string;
      modeCeiling?: GrihaRuntimeMode;
      scopes?: GrihaSessionScope[];
    };
    if (!body.name || !body.baseUrl || !body.token) {
      return c.json({ ok: false, error: "name, baseUrl and token are required" }, 400);
    }
    try {
      const link = store.add({
        name: body.name,
        baseUrl: body.baseUrl,
        token: body.token,
        modeCeiling: body.modeCeiling,
        scopes: body.scopes,
      });
      return c.json({ ok: true, link });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.delete("/:id", requireScope("full"), async (c) => {
    const revoked = store.revoke(c.req.param("id"));
    return c.json(revoked ? { ok: true } : { ok: false, error: "not found" }, revoked ? 200 : 404);
  });

  app.get("/:id/events", requireScope("full"), async (c) => {
    try {
      const since = Number(c.req.query("since") ?? "0") || 0;
      const events = await relay.fetchEvents(c.req.param("id"), since);
      return c.json({ events });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        502,
      );
    }
  });

  app.post("/:id/mcp", requireScope("full"), async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await relay.callMcp(c.req.param("id"), body);
      return c.json({ ok: true, result });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        502,
      );
    }
  });

  return app;
}
