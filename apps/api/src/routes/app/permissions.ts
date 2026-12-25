import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { parseGuardianMode, reviewApprovalWithGuardian, type GuardianReviewer } from "../../app/guardian/service.js";
import { createLlmGuardianReviewer } from "../../app/guardian/llm.js";
import type { ProviderService } from "../../app/providers/service.js";

const ProfileSchema = z.object({
  name: z.string().min(1).max(120),
  mode: z.enum(["auto", "manual", "smart"]).default("smart"),
  rules: z.record(z.string(), z.unknown()).default({}),
  maxRiskAuto: z.enum(["low", "medium"]).default("low"),
});

const GuardianSchema = z.object({ mode: z.enum(["off", "shadow", "enforce"]).optional() });

export interface PermissionRouteOptions {
  reviewer?: GuardianReviewer;
  providers?: ProviderService;
}

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "permissions.manage")) throw new AppError(403, "capability_denied");
}

export function createPermissionRoutes(store: SecretaryStore, options: PermissionRouteOptions = {}): Hono {
  const app = new Hono();

  app.get("/profiles", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      return c.json({ ok: true, profiles: store.listPermissionProfiles(user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/profiles", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = ProfileSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const profile = store.upsertPermissionProfile({ tenantId: user.tenantId, userId: user.id, name: parsed.data.name, mode: parsed.data.mode, rules: parsed.data.rules, maxRiskAuto: parsed.data.maxRiskAuto });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "permission_profile.upsert", targetType: "permission_profile", targetId: String(profile.id), meta: { name: parsed.data.name, mode: parsed.data.mode } });
      return c.json({ ok: true, profile }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/profiles/:id/bind", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = z.object({ userId: z.string().min(1).max(120).optional(), roomId: z.string().min(1).max(120).optional() }).safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const binding = store.bindPermissionProfile({
        tenantId: user.tenantId,
        profileId: c.req.param("id"),
        createdBy: user.id,
        ...(parsed.data.userId ? { userId: parsed.data.userId } : {}),
        ...(parsed.data.roomId ? { roomId: parsed.data.roomId } : {}),
      });
      if (!binding.id) throw new AppError(404, "permission_profile_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "permission_profile.bind", targetType: "permission_profile", targetId: String(binding.id), meta: { profileId: c.req.param("id"), ...(parsed.data.userId ? { userId: parsed.data.userId } : {}), ...(parsed.data.roomId ? { roomId: parsed.data.roomId } : {}) } });
      return c.json({ ok: true, binding }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/guardian/reviews", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const approvalId = c.req.query("approvalId");
      return c.json({ ok: true, reviews: store.listGuardianReviews(user.tenantId, approvalId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/approvals/:id/guardian", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const approval = store.getApproval(c.req.param("id"));
      if (!approval || approval.tenantId !== user.tenantId) throw new AppError(404, "approval_not_found");
      const parsed = GuardianSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const mode = parsed.data.mode ?? parseGuardianMode(process.env.GRIHA_GUARDIAN_MODE);
      let reviewer = options.reviewer;
      if (!reviewer && options.providers && process.env.GRIHA_GUARDIAN_LLM === "1") {
        const fullUser = store.getUser(user.id) ?? user;
        reviewer = createLlmGuardianReviewer({ providers: options.providers, store, user: fullUser });
      }
      const result = await reviewApprovalWithGuardian({
        store,
        tenantId: user.tenantId,
        approval: {
          id: approval.id,
          risk: approval.risk,
          ...(approval.actionHash ? { actionHash: approval.actionHash } : {}),
          ...(approval.toolName ? { toolName: approval.toolName } : {}),
          ...(approval.argsRedacted ? { argsRedacted: JSON.stringify(approval.argsRedacted) } : {}),
        },
        mode,
        ...(reviewer ? { reviewer } : {}),
      });
      return c.json({ ok: true, guardian: result });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
