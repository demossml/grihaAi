import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { installLocalPlugin, invokePluginHook } from "../../app/plugins/service.js";
import { planPluginApply } from "../../app/plugins/contracts.js";

const InstallSchema = z.object({ sourcePath: z.string().min(1).max(1000) });
const InvokeSchema = z.object({ hook: z.string().min(1).max(100), payload: z.record(z.string(), z.unknown()).default({}), scopeType: z.string().max(40).optional(), scopeId: z.string().max(120).optional() });
const SettingSchema = z.object({ scopeType: z.string().min(1).max(40), scopeId: z.string().min(1).max(120), enabled: z.boolean() });

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "plugins.manage")) throw new AppError(403, "capability_denied");
}

export function createPluginRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, plugins: store.listPlugins(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/install", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = InstallSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const installed = installLocalPlugin(store, { tenantId: user.tenantId, userId: user.id, sourcePath: parsed.data.sourcePath });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "plugin.installed", targetType: "plugin", targetId: installed.manifest.name, meta: { version: installed.manifest.version, source: parsed.data.sourcePath } });
      return c.json({ ok: true, plugin: installed.plugin }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  for (const action of ["enable", "disable"] as const) {
    app.post(`/:name/${action}`, (c) => {
      try {
        const user = appUser(c);
        requireManage(user);
        const changed = store.setPluginStatus(c.req.param("name"), user.tenantId, action === "enable" ? "enabled" : "disabled");
        if (!changed) throw new AppError(404, "plugin_not_found");
        return c.json({ ok: true, status: action === "enable" ? "enabled" : "disabled" });
      } catch (error) {
        return appErrorResponse(error);
      }
    });
  }

  app.post("/:name/settings", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      if (!store.getPlugin(c.req.param("name"), user.tenantId)) throw new AppError(404, "plugin_not_found");
      const parsed = SettingSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      store.setPluginSetting({ tenantId: user.tenantId, scopeType: parsed.data.scopeType, scopeId: parsed.data.scopeId, pluginName: c.req.param("name"), enabled: parsed.data.enabled });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:name/apply", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      if (!store.getPlugin(c.req.param("name"), user.tenantId)) throw new AppError(404, "plugin_not_found");
      const body = await c.req.json().catch(() => ({})) as { changedPaths?: unknown };
      const changedPaths = Array.isArray(body.changedPaths) ? body.changedPaths.map(String) : [];
      const plan = planPluginApply(changedPaths);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "plugin.apply", targetType: "plugin", targetId: c.req.param("name"), meta: { action: plan.action, facets: plan.facets } });
      return c.json({ ok: true, plan });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:name/invoke", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = InvokeSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const result = await invokePluginHook({
        store,
        tenantId: user.tenantId,
        name: c.req.param("name"),
        hook: parsed.data.hook,
        payload: parsed.data.payload,
        ...(parsed.data.scopeType ? { scopeType: parsed.data.scopeType } : {}),
        ...(parsed.data.scopeId ? { scopeId: parsed.data.scopeId } : {}),
      });
      if (!result.ok) throw new AppError(400, result.error ?? "plugin_error");
      return c.json({ ok: true, result: result.result, durationMs: result.durationMs });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
