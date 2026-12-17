import { Hono } from "hono";
import { requireAnyAuth, requireScope } from "../auth.js";
import type { AuthStore } from "../auth-store.js";
import { SettingsError, type SettingsProvider, type UpdateSettingsInput } from "../settings.js";

function failure(error: unknown) {
  if (error instanceof SettingsError) {
    return { status: error.status, body: { ok: false, error: error.code } };
  }
  return { status: 500, body: { ok: false, error: "settings_failed" } };
}

/**
 * Owner settings + diagnostics + group memory. Reads require `read`; updates
 * require `system:update` (admin key and full sessions have it).
 */
export function settingsRoutes(
  provider: SettingsProvider,
  apiKey?: string,
  authStore?: AuthStore,
): Hono {
  const app = new Hono();
  const auth = requireAnyAuth(apiKey, authStore);

  app.get("/settings", auth, requireScope("read"), async (c) => {
    try {
      return c.json({ ok: true, settings: await provider.getSettings() });
    } catch (error) {
      const f = failure(error);
      return c.json(f.body, f.status as 400);
    }
  });

  app.patch("/settings", auth, requireScope("system:update", "full"), async (c) => {
    let body: UpdateSettingsInput;
    try {
      body = (await c.req.json()) as UpdateSettingsInput;
    } catch {
      return c.json({ ok: false, error: "invalid_json" }, 400);
    }
    try {
      const actor = c.req.header("X-Griha-Actor")?.slice(0, 120) || "admin";
      return c.json(await provider.updateSettings(body ?? {}, actor));
    } catch (error) {
      const f = failure(error);
      return c.json(f.body, f.status as 400);
    }
  });

  app.get("/settings/audit", auth, requireScope("read"), async (c) => {
    try {
      return c.json({ ok: true, entries: await provider.listSettingsAudit() });
    } catch (error) {
      const f = failure(error);
      return c.json(f.body, f.status as 400);
    }
  });

  app.get("/groups", auth, requireScope("read"), async (c) => {
    try {
      return c.json({ ok: true, groups: await provider.listGroups() });
    } catch (error) {
      const f = failure(error);
      return c.json(f.body, f.status as 400);
    }
  });

  app.get("/memory", auth, requireScope("read"), async (c) => {
    try {
      return c.json({ ok: true, items: await provider.listMemory() });
    } catch (error) {
      const f = failure(error);
      return c.json(f.body, f.status as 400);
    }
  });

  app.patch("/memory/:id", auth, requireScope("system:update", "full"), async (c) => {
    let body: { status?: unknown };
    try {
      body = (await c.req.json()) as { status?: unknown };
    } catch {
      return c.json({ ok: false, error: "invalid_json" }, 400);
    }
    try {
      const item = await provider.updateMemoryStatus(c.req.param("id"), String(body?.status ?? ""));
      if (!item) return c.json({ ok: false, error: "memory_not_found" }, 404);
      return c.json({ ok: true, item });
    } catch (error) {
      const f = failure(error);
      return c.json(f.body, f.status as 400);
    }
  });

  app.get("/diagnostics", auth, requireScope("read"), async (c) => {
    try {
      return c.json({ ok: true, diagnostics: await provider.getDiagnostics() });
    } catch (error) {
      const f = failure(error);
      return c.json(f.body, f.status as 400);
    }
  });

  return app;
}
