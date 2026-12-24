import { Hono } from "hono";
import { actionHash } from "@griha/secretary-core";
import { manifestHashFor, validateManifest } from "@griha/cli-tools";
import type { AppSecretVault, SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { createCliToolService } from "../../app/tools/cli-tools.js";

const ROUTE_APPROVAL_TOOLS: Record<string, true> = {
  cli_install_apply: true,
  cli_tool_register: true,
  cli_tool_rollback: true,
  cli_tool_remove: true,
  cli_tool_enable: true,
  cli_tool_call: true,
};

export function cliRouteActionHash(tool: string, payload: Record<string, unknown>): string {
  return actionHash({ scope: "cli_route", tool, payload });
}

function requireOwner(user: { role: string }): void {
  if (user.role !== "owner") throw new AppError(403, "owner_only");
}

function consumeRouteApproval(
  store: SecretaryStore,
  user: { id: string; tenantId: string },
  approvalId: unknown,
  requiredTool: string,
  payload: Record<string, unknown>,
): void {
  const id = typeof approvalId === "string" ? approvalId.trim() : "";
  if (!id) throw new AppError(403, "approval_required");
  const approval = store.getApproval(id);
  if (!approval || approval.userId !== user.id || approval.tenantId !== user.tenantId) throw new AppError(403, "approval_invalid");
  if (approval.toolName !== requiredTool) throw new AppError(403, "approval_tool_mismatch");
  if (approval.status !== "approved") throw new AppError(403, "approval_required");
  const expected = cliRouteActionHash(requiredTool, payload);
  if (approval.actionHash !== expected) throw new AppError(403, "approval_payload_mismatch");
  if (!store.consumeApproval(id, expected)) throw new AppError(403, "approval_required");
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

  app.post("/approvals", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const tool = typeof body?.toolName === "string" ? body.toolName.trim() : "";
      const payload = body?.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? (body.payload as Record<string, unknown>) : null;
      if (!tool || !ROUTE_APPROVAL_TOOLS[tool] || !payload) throw new AppError(400, "validation_error");
      const now = options.now ? options.now() : new Date();
      const approval = store.createApproval({
        tenantId: user.tenantId,
        userId: user.id,
        toolName: tool,
        actionHash: cliRouteActionHash(tool, payload),
        argsRedacted: payload,
        risk: "high",
        expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "cli.approval.request", targetType: "approval", targetId: approval.id, meta: { tool } });
      return c.json({ ok: true, approval }, 201);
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
      const plan = store.getCliInstallPlan(c.req.param("id"), user.tenantId, user.id);
      if (!plan) throw new AppError(404, "cli_plan_not_found");
      const allowUnverified = body?.allowUnverified === true;
      const payload = { planId: plan.id, planHash: plan.planHash, ...(allowUnverified ? { allowUnverified: true } : {}) };
      consumeRouteApproval(store, user, body?.approvalId, "cli_install_apply", payload);
      const approvalId = typeof body?.approvalId === "string" ? body.approvalId.trim() : undefined;
      const result = await service().applyInstall(
        { tenantId: user.tenantId, userId: user.id },
        { planId: plan.id, planHash: plan.planHash, ...(allowUnverified ? { allowUnverified: true } : {}) },
        approvalId ? { approvalId } : {},
      );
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
      const appSlug = c.req.param("app").trim().toLowerCase();
      let manifestHash: string;
      try {
        manifestHash = manifestHashFor(validateManifest(body?.manifest, { expectedApp: appSlug }));
      } catch {
        throw new AppError(400, "cli_manifest_invalid");
      }
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_register", { app: appSlug, manifestHash });
      return c.json(await service().registerManifest({ tenantId: user.tenantId, userId: user.id }, {
        app: appSlug,
        manifest: body?.manifest,
        manifestHash,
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
      const appSlug = c.req.param("app").trim().toLowerCase();
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_rollback", { app: appSlug });
      return c.json(service().rollback({ tenantId: user.tenantId, userId: user.id }, { app: appSlug }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/apps/:app", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const appSlug = c.req.param("app").trim().toLowerCase();
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_remove", { app: appSlug });
      return c.json(service().remove({ tenantId: user.tenantId, userId: user.id }, { app: appSlug }));
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/apps/:app/enable", async (c) => {
    try {
      const user = appUser(c);
      requireOwner(user);
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const appSlug = c.req.param("app").trim().toLowerCase();
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_enable", { app: appSlug });
      return c.json(service().setEnabled({ tenantId: user.tenantId, userId: user.id }, { app: appSlug }, true));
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
      const appSlug = typeof body?.app === "string" ? body.app.trim().toLowerCase() : "";
      const action = typeof body?.action === "string" ? body.action.trim() : "";
      const args = body?.args && typeof body.args === "object" && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {};
      if (!appSlug || !action) throw new AppError(400, "validation_error");
      consumeRouteApproval(store, user, body?.approvalId, "cli_tool_call", { app: appSlug, action, args });
      const result = await service().invoke(
        { tenantId: user.tenantId, userId: user.id },
        { app: appSlug, action, args },
        c.req.raw.signal ? { signal: c.req.raw.signal } : {},
      );
      return c.json(result, result.ok ? 200 : 400);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
