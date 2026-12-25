import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { evaluateHooks, type HookEvent } from "../../app/hooks/service.js";

const HookCreateSchema = z.object({
  name: z.string().min(1).max(120),
  event: z.string().min(1).max(64),
  matcher: z.string().max(300).optional(),
  timeoutMs: z.number().int().min(100).max(30_000).optional(),
  onFailure: z.enum(["allow", "block"]).optional(),
  scopeType: z.enum(["tenant", "user", "workspace"]).optional(),
  scopeId: z.string().max(120).optional(),
  handler: z.object({
    type: z.literal("builtin").default("builtin"),
    action: z.enum(["allow", "deny", "require_approval", "audit"]),
    reason: z.string().max(500).optional(),
  }),
});

const EvaluateSchema = z.object({
  event: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export function createHookRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  const requireManage = (user: { role: string }): void => {
    if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "hooks.manage")) throw new AppError(403, "capability_denied");
  };

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, hooks: store.listHooks(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = HookCreateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const hook = store.createHook({
        tenantId: user.tenantId,
        userId: user.id,
        name: parsed.data.name,
        event: parsed.data.event,
        handler: parsed.data.handler,
        handlerType: "builtin",
        ...(parsed.data.matcher ? { matcher: parsed.data.matcher } : {}),
        ...(parsed.data.timeoutMs !== undefined ? { timeoutMs: parsed.data.timeoutMs } : {}),
        ...(parsed.data.onFailure ? { onFailure: parsed.data.onFailure } : {}),
        ...(parsed.data.scopeType ? { scopeType: parsed.data.scopeType } : {}),
        ...(parsed.data.scopeId ? { scopeId: parsed.data.scopeId } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "hook.created", targetType: "hook", targetId: String(hook.id), meta: { event: parsed.data.event } });
      return c.json({ ok: true, hook }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      if (!store.deleteHook(c.req.param("id"), user.tenantId)) throw new AppError(404, "hook_not_found");
      return c.json({ ok: true, deleted: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/evaluate", async (c) => {
    try {
      const user = appUser(c);
      const parsed = EvaluateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const evaluation = evaluateHooks(store, { tenantId: user.tenantId, event: parsed.data.event as HookEvent, payload: parsed.data.payload });
      return c.json({ ok: true, evaluation });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
