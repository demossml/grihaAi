import { Hono } from "hono";
import { z } from "zod";
import { APP_SECRET_NAME_PATTERN } from "@griha/secretary-core";
import { AppSecretVault, type SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

export interface SecretRoutesOptions {
  secretVault?: AppSecretVault;
}

export function createSecretRoutes(store: SecretaryStore, options: SecretRoutesOptions = {}): Hono {
  const app = new Hono();
  const vault = options.secretVault ?? new AppSecretVault(store);

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, secrets: vault.list(user.tenantId, user.id).filter((secret) => !secret.name.startsWith("TGCLI_")) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => ({}));
      const parsed = z.object({
        name: z.string().regex(APP_SECRET_NAME_PATTERN),
        value: z.string().min(8).max(10_000),
        host: z.string().max(200).optional(),
        hint: z.string().max(120).optional(),
        usageMode: z.enum(["reusable", "single_use"]).default("reusable"),
      }).safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      const meta = vault.save({
        tenantId: user.tenantId,
        userId: user.id,
        name: parsed.data.name,
        value: parsed.data.value,
        ...(parsed.data.host ? { host: parsed.data.host } : {}),
        ...(parsed.data.hint ? { hint: parsed.data.hint } : {}),
        usageMode: parsed.data.usageMode,
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "secret.saved",
        targetType: "secret",
        targetId: meta.name,
        meta: { name: meta.name, usageMode: meta.usageMode ?? "reusable" },
      });
      return c.json({ ok: true, secret: meta });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:name", (c) => {
    try {
      const user = appUser(c);
      const name = c.req.param("name").trim().toUpperCase();
      if (!APP_SECRET_NAME_PATTERN.test(name)) throw new AppError(400, "invalid_secret_name");
      const deleted = vault.delete(user.tenantId, user.id, name);
      if (!deleted) throw new AppError(404, "secret_not_found");
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "secret.deleted",
        targetType: "secret",
        targetId: name,
        meta: { name },
      });
      return c.json({ ok: true, deleted: name });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
