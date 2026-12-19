import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import { appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

export function createDigestRoutes(store: SecretaryStore, now: () => Date = () => new Date()): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const current = now();
      const horizon = new Date(current.getTime() + 24 * 60 * 60_000).toISOString();
      const currentIso = current.toISOString();
      const tasks = store.listTasks(user.tenantId, user.id).filter((task) => task.status !== "done" && task.status !== "cancelled");
      const overdue = tasks.filter((task) => task.dueAt && task.dueAt < currentIso);
      const dueSoon = tasks.filter((task) => task.dueAt && task.dueAt >= currentIso && task.dueAt <= horizon);
      const reminders = store.listReminders(user.tenantId, user.id).filter((item) => item.status === "active" && item.nextRunAt && item.nextRunAt <= horizon);
      const notifications = store.listNotifications(user.tenantId, user.id).slice(0, 5);
      const conversations = store.listConversations(user.tenantId, user.id, 5);
      const usage = store.getUsageSummary(user.tenantId, user.id);
      return c.json({
        ok: true,
        generatedAt: currentIso,
        tasks: { overdue, dueSoon, openCount: tasks.length },
        reminders,
        notifications,
        conversations,
        usage: { today: usage.today, month: usage.month, breakdown: usage.breakdown },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
