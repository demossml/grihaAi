import { Hono } from "hono";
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
      return c.json({ ok: true, secrets: vault.list(user.tenantId, user.id) });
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
