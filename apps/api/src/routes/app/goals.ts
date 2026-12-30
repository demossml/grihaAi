import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const CreateGoalSchema = z.object({
  title: z.string().min(1).max(300),
  objective: z.string().min(1).max(5000),
  definitionOfDone: z.string().max(3000).optional(),
  conversationId: z.string().max(120).optional(),
  workspaceId: z.string().max(120).optional(),
  maxTokens: z.number().int().min(100).max(10_000_000).optional(),
  maxCostUsd: z.number().min(0).max(1000).optional(),
  maxSteps: z.number().int().min(1).max(100).optional(),
  noProgressLimit: z.number().int().min(1).max(20).optional(),
  steps: z.array(z.object({ title: z.string().min(1).max(500), status: z.enum(["pending", "in_progress", "done", "blocked"]).optional() })).max(50).optional(),
});

const StepUpdateSchema = z.object({
  status: z.enum(["pending", "in_progress", "done", "blocked"]),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "goal.manage")) throw new AppError(403, "capability_denied");
}

export function createGoalRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, goals: store.listGoals(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = CreateGoalSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.conversationId && !store.canAccessConversation(parsed.data.conversationId, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      if (parsed.data.workspaceId) {
        const workspace = store.getHostWorkspace(parsed.data.workspaceId, user.tenantId);
        if (!workspace || workspace.userId !== user.id) throw new AppError(404, "workspace_not_found");
      }
      const goal = store.createGoal({ tenantId: user.tenantId, userId: user.id, ...parsed.data });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "goal.created", targetType: "goal", targetId: String(goal.id), meta: { title: parsed.data.title } });
      return c.json({ ok: true, goal }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/run", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const goal = store.getGoal(c.req.param("id"), user.tenantId);
      if (!goal || String(goal.user_id) !== user.id) throw new AppError(404, "goal_not_found");
      if (!["active", "paused", "waiting"].includes(String(goal.status))) throw new AppError(409, "goal_not_runnable");
      let conversationId = typeof goal.conversation_id === "string" && goal.conversation_id ? goal.conversation_id : "";
      if (!conversationId) {
        const conversation = store.createConversation({ tenantId: user.tenantId, userId: user.id, channel: "pwa", title: `Goal: ${String(goal.title ?? goal.id)}` });
        conversationId = conversation.id;
        store.db.prepare(`UPDATE goals SET conversation_id = ?, status = 'active', updated_at = ? WHERE id = ? AND tenant_id = ?`).run(conversationId, new Date().toISOString(), String(goal.id), user.tenantId);
      }
      const steps = store.listGoalSteps(String(goal.id));
      const pendingSteps = steps.filter((step) => String(step.status) !== "done").map((step) => `- ${String(step.title)} (${String(step.status)})`).join("\n");
      const prompt = `Цель: ${String(goal.objective ?? "")}\nКритерий готовности: ${String(goal.definition_of_done ?? "не задан")}\nТекущие шаги:\n${pendingSteps || "- шагов нет"}\nПродолжи выполнение цели и кратко зафиксируй результат/следующий шаг.`;
      const turn = store.createTurn({
        conversationId,
        userId: user.id,
        tenantId: user.tenantId,
        channel: "pwa",
        idempotencyKey: `goal:${String(goal.id)}:rev:${String(goal.revision ?? 1)}`,
        operationMode: "act",
      }).turn;
      if (turn.status === "queued") {
        store.appendMessage({ conversationId, role: "user", content: prompt, authorId: user.id });
        store.appendEvent(turn.id, "turn.queued", { source: "goal", goalId: goal.id });
        store.updateGoalStatus(String(goal.id), user.tenantId, "active");
      }
      return c.json({ ok: true, goalId: goal.id, conversationId, turnId: turn.id, status: turn.status }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const goal = store.getGoal(c.req.param("id"), user.tenantId);
      if (!goal || String(goal.user_id) !== user.id) throw new AppError(404, "goal_not_found");
      return c.json({ ok: true, goal });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  for (const action of ["pause", "resume", "cancel", "complete"] as const) {
    app.post(`/:id/${action}`, (c) => {
      try {
        const user = appUser(c);
        requireManage(user);
        const goal = store.getGoal(c.req.param("id"), user.tenantId);
        if (!goal) throw new AppError(404, "goal_not_found");
        if (action === "resume" && !["paused", "failed"].includes(String(goal.status))) throw new AppError(409, "goal_not_resumable");
        const nextStatus = action === "pause" ? "paused" : action === "resume" ? "active" : action === "cancel" ? "cancelled" : "completed";
        store.updateGoalStatus(String(goal.id), user.tenantId, nextStatus);
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: `goal.${action}`, targetType: "goal", targetId: String(goal.id) });
        return c.json({ ok: true, goal: store.getGoal(String(goal.id), user.tenantId) });
      } catch (error) {
        return appErrorResponse(error);
      }
    });
  }

  app.post("/:id/steps/:stepId", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const goal = store.getGoal(c.req.param("id"), user.tenantId);
      if (!goal) throw new AppError(404, "goal_not_found");
      const parsed = StepUpdateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const steps = store.listGoalSteps(String(goal.id));
      const step = steps.find((item) => String(item.id) === c.req.param("stepId"));
      if (!step) throw new AppError(404, "goal_step_not_found");
      store.updateGoalStep(String(step.id), parsed.data.status, parsed.data.evidence);
      const updatedSteps = store.listGoalSteps(String(goal.id));
      if (updatedSteps.length > 0 && updatedSteps.every((item) => String(item.status) === "done")) {
        store.updateGoalStatus(String(goal.id), user.tenantId, "completed");
      }
      const latest = store.getGoal(String(goal.id), user.tenantId);
      if (latest && typeof latest.last_error === "string" && latest.last_error) throw new AppError(409, "goal_budget_or_progress_error");
      return c.json({ ok: true, goal: latest });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}

const StandingOrderSchema = z.object({
  name: z.string().trim().min(1).max(200),
  scope: z.string().trim().min(1).max(2000),
  triggers: z.array(z.unknown()).max(50).optional(),
  approvalGates: z.array(z.unknown()).max(50).optional(),
  escalationRules: z.string().max(2000).optional(),
  enabled: z.boolean().optional(),
});

const StandingOrderPatchSchema = StandingOrderSchema.partial();

function standingOrderChars(order: Record<string, unknown>): number {
  return JSON.stringify({
    name: order.name,
    scope: order.scope,
    triggers: order.triggers ?? [],
    approvalGates: order.approvalGates ?? [],
    escalationRules: order.escalationRules ?? "",
  }).length;
}

export function createStandingOrderRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  const requireManageStanding = (user: { role: string }): void => {
    if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "automation.manage")) throw new AppError(403, "capability_denied");
  };
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, orders: store.listStandingOrders(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      requireManageStanding(user);
      const parsed = StandingOrderSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const existing = store.listStandingOrders(user.tenantId, user.id);
      if (existing.length >= 5) throw new AppError(400, "validation_error");
      const prospective = { name: parsed.data.name, scope: parsed.data.scope, triggers: parsed.data.triggers ?? [], approvalGates: parsed.data.approvalGates ?? [], escalationRules: parsed.data.escalationRules };
      const totalChars = existing.reduce((sum, order) => sum + standingOrderChars(order), 0) + standingOrderChars(prospective);
      if (totalChars > 8000) throw new AppError(400, "validation_error");
      const order = store.createStandingOrder({ tenantId: user.tenantId, userId: user.id, ...parsed.data });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "standing_order.created", targetType: "standing_order", targetId: String(order.id), meta: { name: parsed.data.name } });
      return c.json({ ok: true, order }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      requireManageStanding(user);
      const parsed = StandingOrderPatchSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const current = store.getStandingOrder(c.req.param("id"), user.tenantId, user.id);
      if (!current) throw new AppError(404, "standing_order_not_found");
      const others = store.listStandingOrders(user.tenantId, user.id).filter((order) => String(order.id) !== c.req.param("id"));
      const prospective = { ...current, ...parsed.data };
      const totalChars = others.reduce((sum, order) => sum + standingOrderChars(order), 0) + standingOrderChars(prospective);
      if (totalChars > 8000) throw new AppError(400, "validation_error");
      const order = store.updateStandingOrder(c.req.param("id"), user.tenantId, user.id, parsed.data);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "standing_order.updated", targetType: "standing_order", targetId: c.req.param("id") });
      return c.json({ ok: true, order });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      requireManageStanding(user);
      const deleted = store.deleteStandingOrder(c.req.param("id"), user.tenantId, user.id);
      if (!deleted) throw new AppError(404, "standing_order_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "standing_order.deleted", targetType: "standing_order", targetId: c.req.param("id") });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
