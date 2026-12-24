import { Hono } from "hono";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { createCliToolService } from "../../app/tools/cli-tools.js";

function requireOwner(user: { role: string }): void {
  if (user.role !== "owner") throw new AppError(403, "owner_only");
}

function consumeRouteApproval(store: SecretaryStore, user: { id: string; tenantId: string }, approvalId: unknown, requiredTool: string): void {
  const id = typeof approvalId === "string" ? approvalId.trim() : "";
  if (!id) throw new AppError(403, "approval_required");
  const approval = store.getApproval(id);
  if (!approval || approval.userId !== user.id || approval.tenantId !== user.tenantId) throw new AppError(403, "approval_invalid");
  if (approval.toolName !== requiredTool) throw new AppError(403, "approval_tool_mismatch");
  if (approval.status !== "approved" || !store.consumeApproval(id)) throw new AppError(403, "approval_required");
}

export function createCliToolRoutes(
  store: SecretaryStore,
  options: { secretVault?: AppSecretVault; fetchImpl?: typeof fetch; now?: () => Date } = {},
): Hono {
  const app = new Hono();
  const service = () =>
    createCliToolService(store, options.secretVault, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.now ? { now: options.now } : {}),
    });

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      return c.json(service().list({ tenantId: user.tenantId, userId: user.id }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/plans", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body.url !== "string") throw new AppError(400, "validation_error");
      const result = await service().prepareInstall({ tenantId: user.tenantId, userId: user.id }, body);
      if (!result.ok) throw new AppError(400, result.error);
      return c.json(result, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/plans/:id", (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const plan = store.getCliInstallPlan(c.req.param("id"), user.tenantId, user.id);
      if (!plan) throw new AppError(404, "cli_plan_not_found");
      return c.json({
        ok: true,
        plan: {
          planId: plan.id,
          planHash: plan.planHash,
          kind: plan.kind,
          app: plan.slug,
          displayName: plan.displayName,
          version: plan.version,
          status: plan.status,
          sourceUrl: plan.sourceUrl,
          assetName: plan.assetName,
          checksumType: plan.checksumType,
          warnings: plan.warnings,
          expiresAt: plan.expiresAt,
          ...(plan.manifestHash ? { manifestHash: plan.manifestHash } : {}),
          ...(plan.error ? { error: plan.error } : {}),
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/plans/:id/apply", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      consumeRouteApproval(store, user, body?.approvalId, "cli_install_apply");
      const plan = store.getCliInstallPlan(c.req.param("id"), user.tenantId, user.id);
      if (!plan) throw new AppError(404, "cli_plan_not_found");
      const result = await service().applyInstall({ tenantId: user.tenantId, userId: user.id }, {
        planId: plan.id,
        planHash: plan.planHash,
        ...(body?.allowUnverified === true ? { allowUnverified: true } : {}),
      });
      return c.json(result, result.ok ? 200 : 400);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/apps/:app", (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      return c.json(service().describe({ tenantId: user.tenantId, userId: user.id }, { app: c.req.param("app") }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/apps/:app/register", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_register");
      return c.json(await service().registerManifest({ tenantId: user.tenantId, userId: user.id }, {
        app: c.req.param("app"),
        manifest: body?.manifest,
        ...(typeof body?.manifestHash === "string" ? { manifestHash: body.manifestHash } : {}),
      }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.put("/apps/:app/config", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      return c.json(service().configure({ tenantId: user.tenantId, userId: user.id }, {
        app: c.req.param("app"),
        config: body?.config,
      }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/apps/:app/update", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      return c.json(await service().update({ tenantId: user.tenantId, userId: user.id }, { app: c.req.param("app") }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/apps/:app/rollback", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_rollback");
      return c.json(service().rollback({ tenantId: user.tenantId, userId: user.id }, { app: c.req.param("app") }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/apps/:app", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_remove");
      return c.json(service().remove({ tenantId: user.tenantId, userId: user.id }, { app: c.req.param("app") }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/apps/:app/enable", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_enable");
      return c.json(service().setEnabled({ tenantId: user.tenantId, userId: user.id }, { app: c.req.param("app") }, true));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/apps/:app/disable", (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      return c.json(service().setEnabled({ tenantId: user.tenantId, userId: user.id }, { app: c.req.param("app") }, false));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/invoke", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_call");
      const result = await service().invoke({ tenantId: user.tenantId, userId: user.id }, {
        app: body?.app,
        action: body?.action,
        args: body?.args,
      });
      return c.json(result, result.ok ? 200 : 400);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
