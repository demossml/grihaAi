import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const PlanStatusSchema = z.object({ reason: z.string().max(500).optional() });

const AgentProfileSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
  instructions: z.string().trim().min(1).max(3000),
  spaceId: z.string().max(120).optional(),
  roomId: z.string().max(120).optional(),
  modelRole: z.enum(["main", "fast", "weak", "architect", "editor", "vision"]).optional(),
  allowedTools: z.array(z.string().max(120)).max(80).optional(),
  maxTurns: z.number().int().min(1).max(500).optional(),
  maxBudgetUsd: z.number().nonnegative().max(1000).optional(),
  enabled: z.boolean().optional(),
});

function requirePlanApprove(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "plan.approve")) throw new AppError(403, "capability_denied", { capability: "plan.approve" });
}

function requireProfileManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "workspace.manage")) throw new AppError(403, "capability_denied", { capability: "workspace.manage" });
}

export function createPlanRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const conversationId = c.req.query("conversationId")?.trim() || undefined;
      const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? "50") || 50));
      return c.json({ ok: true, plans: store.listPlanArtifacts(user.tenantId, conversationId, limit) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const plan = store.getPlanArtifact(c.req.param("id"), user.tenantId);
      if (!plan) throw new AppError(404, "plan_not_found");
      return c.json({ ok: true, plan });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/approve", async (c) => {
    try {
      const user = appUser(c);
      requirePlanApprove(user);
      const plan = store.getPlanArtifact(c.req.param("id"), user.tenantId);
      if (!plan) throw new AppError(404, "plan_not_found");
      if (String(plan.status) !== "pending_approval") throw new AppError(409, "plan_not_pending");
      const updated = store.updatePlanStatus(String(plan.id), user.tenantId, "approved", { approvedBy: user.id });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "plan.approved", targetType: "plan", targetId: String(plan.id) });
      return c.json({ ok: true, plan: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/reject", async (c) => {
    try {
      const user = appUser(c);
      requirePlanApprove(user);
      const parsed = PlanStatusSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const plan = store.getPlanArtifact(c.req.param("id"), user.tenantId);
      if (!plan) throw new AppError(404, "plan_not_found");
      if (String(plan.status) !== "pending_approval") throw new AppError(409, "plan_not_pending");
      const updated = store.updatePlanStatus(String(plan.id), user.tenantId, "rejected", { approvedBy: user.id });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "plan.rejected", targetType: "plan", targetId: String(plan.id), meta: { reason: parsed.data.reason ?? null } });
      return c.json({ ok: true, plan: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}

export function createAgentProfileRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const roomId = c.req.query("roomId")?.trim() || undefined;
      const spaceId = c.req.query("spaceId")?.trim() || undefined;
      return c.json({ ok: true, profiles: store.listAgentProfiles(user.tenantId, { ...(roomId ? { roomId } : {}), ...(spaceId ? { spaceId } : {}) }) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      requireProfileManage(user);
      const parsed = AgentProfileSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const profile = store.createAgentProfile({
        tenantId: user.tenantId,
        createdBy: user.id,
        name: parsed.data.name,
        instructions: parsed.data.instructions,
        ...(parsed.data.description ? { description: parsed.data.description } : {}),
        ...(parsed.data.spaceId ? { spaceId: parsed.data.spaceId } : {}),
        ...(parsed.data.roomId ? { roomId: parsed.data.roomId } : {}),
        ...(parsed.data.modelRole ? { modelRole: parsed.data.modelRole } : {}),
        ...(parsed.data.allowedTools ? { allowedTools: parsed.data.allowedTools } : {}),
        ...(parsed.data.maxTurns !== undefined ? { maxTurns: parsed.data.maxTurns } : {}),
        ...(parsed.data.maxBudgetUsd !== undefined ? { maxBudgetUsd: parsed.data.maxBudgetUsd } : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "agent_profile.created", targetType: "agent_profile", targetId: String(profile.id), meta: { name: parsed.data.name } });
      return c.json({ ok: true, profile }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
