import { Hono } from "hono";
import { appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import type { ConnectorService } from "../../app/connectors/service.js";

function parseLimit(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? Math.min(50, n) : fallback;
}

/** R-31: returnTo must be a same-origin /app/... path; anything else falls back to /app/. */
export function sanitizeReturnTo(raw: string | undefined | null): string {
  const value = (raw ?? "").trim();
  if (!value) return "/app/";
  if (/^\/app(?:\/[A-Za-z0-9._~\-/]*)?(?:\?[A-Za-z0-9._~=&-]*)?$/.test(value) && !value.includes("//")) return value;
  return "/app/";
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch] ?? ch));
}

export function createConnectorRoutes(connectors: ConnectorService): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, connectors: connectors.list(user) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:provider/connect", (c) => {
    try {
      const user = appUser(c);
      const provider = c.req.param("provider");
      const origin = new URL(c.req.url).origin;
      const result = connectors.start(user, provider, origin);
      return c.json({ ok: true, provider, ...result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:provider/callback", async (c) => {
    try {
      const user = appUser(c);
      const provider = c.req.param("provider");
      const origin = new URL(c.req.url).origin;
      const result = await connectors.completeCallback(
        user,
        provider,
        {
          ...(c.req.query("code") ? { code: c.req.query("code") } : {}),
          ...(c.req.query("state") ? { state: c.req.query("state") } : {}),
          ...(c.req.query("error") ? { error: c.req.query("error") } : {}),
        },
        origin,
      );
      const wantsJson =
        c.req.query("format") === "json" || Boolean(c.req.header("accept")?.includes("application/json"));
      if (wantsJson) return c.json({ ok: true, connector: result });
      // R-31: only same-origin /app/... paths may be used as a redirect target (no XSS/open redirect).
      const target = sanitizeReturnTo(c.req.query("returnTo"));
      const safeProvider = escapeHtml(provider);
      const safeHref = escapeHtml(target);
      return new Response(
        `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Гриша: коннектор подключён</title><body style="font-family:system-ui;padding:24px"><h1>Коннектор подключён</h1><p>${safeProvider}</p><p><a href="${safeHref}">Вернуться в Гришу</a></p><script>setTimeout(function(){location.href=${JSON.stringify(target).replace(/</g, "\\u003c")}},800)</script></body></html>`,
        { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:provider/disconnect", (c) => {
    try {
      const user = appUser(c);
      const provider = c.req.param("provider");
      const deleted = connectors.disconnect(user, provider);
      return c.json({ ok: true, disconnected: deleted });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/calendar/events", async (c) => {
    try {
      const user = appUser(c);
      const result = await connectors.calendarEvents(user, {
        ...(c.req.query("from") ? { from: c.req.query("from") } : {}),
        ...(c.req.query("to") ? { to: c.req.query("to") } : {}),
        limit: parseLimit(c.req.query("limit"), 10),
      });
      return c.json({ ok: true, ...result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/email/summary", async (c) => {
    try {
      const user = appUser(c);
      const result = await connectors.emailSummary(user, {
        ...(c.req.query("query") ? { query: c.req.query("query") } : {}),
        limit: parseLimit(c.req.query("limit"), 5),
      });
      return c.json({ ok: true, ...result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:provider/calendar/events", async (c) => {
    try {
      const user = appUser(c);
      const result = await connectors.calendarEvents(user, {
        provider: c.req.param("provider"),
        ...(c.req.query("from") ? { from: c.req.query("from") } : {}),
        ...(c.req.query("to") ? { to: c.req.query("to") } : {}),
        limit: parseLimit(c.req.query("limit"), 10),
      });
      return c.json({ ok: true, ...result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:provider/email/summary", async (c) => {
    try {
      const user = appUser(c);
      const result = await connectors.emailSummary(user, {
        provider: c.req.param("provider"),
        ...(c.req.query("query") ? { query: c.req.query("query") } : {}),
        limit: parseLimit(c.req.query("limit"), 5),
      });
      return c.json({ ok: true, ...result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
