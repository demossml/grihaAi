import { Hono } from "hono";
import { z } from "zod";
import { createHttpToolClientFromEnv } from "@griha/http-client";
import { createWebFetchService, loadWebToolsConfig, type WebFetchService } from "@griha/web-tools";
import type { SecretaryStore } from "@griha/secretary-data";
import { appUser } from "../../app/auth/middleware.js";
import { appErrorResponse } from "../../app/errors.js";
import { readUrlContext } from "../../app/url-context/service.js";

const UrlSchema = z.object({
  url: z.string().min(4).max(2000),
  maxChars: z.number().int().min(500).max(30_000).optional(),
  ttlSeconds: z.number().int().min(0).max(86_400).optional(),
});

export interface UrlContextRouteOptions {
  fetchService?: WebFetchService;
}

export function createUrlContextRoutes(store: SecretaryStore, options: UrlContextRouteOptions = {}): Hono {
  const app = new Hono();
  const defaultService = (): WebFetchService => createWebFetchService({ httpClient: createHttpToolClientFromEnv(), config: loadWebToolsConfig() });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = UrlSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ ok: false, error: "validation_error" }, 400);
      const result = await readUrlContext({
        store,
        fetchService: options.fetchService ?? defaultService(),
        tenantId: user.tenantId,
        url: parsed.data.url,
        ...(parsed.data.maxChars !== undefined ? { maxChars: parsed.data.maxChars } : {}),
        ...(parsed.data.ttlSeconds !== undefined ? { ttlSeconds: parsed.data.ttlSeconds } : {}),
      });
      if (!result.ok) return c.json({ ok: false, error: result.error ?? "url_context_failed" }, 400);
      return c.json({ ok: true, context: result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
