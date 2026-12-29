import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { buildDataBoundaryReport } from "../../app/security/data-boundary.js";

export function createSecurityRoutes(store: SecretaryStore, options: { env?: NodeJS.ProcessEnv; now?: () => Date } = {}): Hono {
  const app = new Hono();

  app.get("/data-boundary", async (c) => {
    try {
      const user = appUser(c);
      if (options.env?.GRIHA_DATA_BOUNDARY === "0") throw new AppError(404, "not_found");
      const report = await buildDataBoundaryReport({
        store,
        user,
        ...(options.env ? { env: options.env } : {}),
        ...(options.now ? { now: options.now } : {}),
      });
      return c.json({ ok: true, report });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/audit/verify", (c) => {
    try {
      const user = appUser(c);
      // EVR-04: verifyAuditChain() is global, but brokenAt is only disclosed within the caller's tenant.
      return c.json(store.verifyAuditChain({ tenantId: user.tenantId }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/policy", (c) => {
    try {
      const user = appUser(c);
      const env = options.env ?? process.env;
      return c.json({
        ok: true,
        policy: {
          profile: (env.GRIHA_SECURITY_PROFILE ?? "personal").trim() || "personal",
          boundaryMode: (env.GRIHA_BOUNDARY_MODE ?? "warn").trim(),
          skillsImport: env.GRIHA_SKILLS_IMPORT !== "0",
          capabilities: store.effectiveCapabilities(user),
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
