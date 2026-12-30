import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import { appUser } from "../../app/auth/middleware.js";
import { AppError, appErrorResponse } from "../../app/errors.js";

export function createProgressRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/cards", (c) => {
    try {
      const user = appUser(c);
      const conversationId = (c.req.query("conversationId") ?? "").trim();
      if (!conversationId) throw new AppError(400, "validation_error");
      const conv = store.getConversation(conversationId);
      if (!conv || conv.tenantId !== user.tenantId || !store.canAccessConversation(conv.id, user.tenantId, user.id)) {
        throw new AppError(404, "conversation_not_found");
      }
      const cards = store.listProgressCards(user.tenantId, conversationId, 20).map((row) => ({
        id: String(row.id),
        conversationId: String(row.conversation_id),
        turnId: String(row.turn_id),
        plan: (() => { try { const parsed: unknown = JSON.parse(String(row.plan_json ?? "[]")); return Array.isArray(parsed) ? parsed : []; } catch { return []; } })(),
        ...(row.markdown ? { markdown: String(row.markdown) } : {}),
        updatedAt: String(row.updated_at),
        ...(row.updated_by ? { updatedBy: String(row.updated_by) } : {}),
      }));
      return c.json({ ok: true, cards });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const tasks = store.listTasks(user.tenantId, user.id);
      const openTasks = tasks.filter((task) => task.status !== "done" && task.status !== "cancelled");
      const goals = store.listGoals(user.tenantId, user.id);
      const automations = store.listAutomations(user.tenantId);
      const usage = store.getTokenEfficiencyReport({ tenantId: user.tenantId, userId: user.id });
      const activeGoals = goals.filter((goal) => ["active", "paused", "waiting"].includes(String(goal.status)));
      const dueAutomations = automations.filter((automation) => Number(automation.enabled ?? 0) === 1);
      return c.json({
        ok: true,
        progress: {
          tasks: { total: tasks.length, open: openTasks.length, recent: openTasks.slice(0, 20).map((task) => ({ id: task.id, title: task.title, status: task.status, dueAt: task.dueAt ?? null })) },
          goals: { total: goals.length, active: activeGoals.length, items: activeGoals.slice(0, 20) },
          automations: { total: automations.length, enabled: dueAutomations.length },
          usage: {
            calls: usage.calls,
            inputTokens: usage.inputTokens,
            cacheHitRate: usage.cacheHitRate,
            totalCostUsd: usage.costUsd,
            retries: usage.retries,
          },
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
