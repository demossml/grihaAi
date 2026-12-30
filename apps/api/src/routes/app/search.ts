import { Hono } from "hono";
import type { SecretaryStore } from "@griha/secretary-data";
import type { WidgetRepository } from "@griha/widgets";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { filterKnowledgeQuery, parseFilterQuery } from "./knowledge.js";

export function createSearchRoutes(store: SecretaryStore, widgetRepo?: WidgetRepository): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const rawQuery = (c.req.query("q") ?? "").trim();
      let parsedQuery: ReturnType<typeof parseFilterQuery>;
      try {
        parsedQuery = parseFilterQuery(rawQuery);
      } catch {
        throw new AppError(400, "validation_error");
      }
      const query = parsedQuery.text;
      const limitRaw = Number(c.req.query("limit") ?? "10");
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 25) : 10;
      const hasFilters = Object.keys(parsedQuery.filters).length > 0;
      if (query.length < 2 && !hasFilters) {
        return c.json({ ok: true, query: rawQuery, filters: {}, groups: { conversations: [], messages: [], tasks: [], memory: [], widgets: [], knowledge: [] }, total: 0 });
      }
      const lower = query.toLowerCase();
      const conversations = store.listConversations(user.tenantId, user.id, 100).filter((item) => `${item.title ?? ""}`.toLowerCase().includes(lower)).slice(0, limit);
      const messages = store.searchMessages(user.tenantId, user.id, query, limit);
      const tasks = store.listTasks(user.tenantId, user.id).filter((item) => `${item.title ?? ""} ${item.details ?? ""}`.toLowerCase().includes(lower)).slice(0, limit);
      const memory = store.listMemory(user.tenantId, user.id, query).slice(0, limit);
      const widgets = widgetRepo ? widgetRepo.list(user.id).filter((item) => `${item.title ?? ""} ${item.description ?? ""}`.toLowerCase().includes(lower)).slice(0, limit) : [];
      const knowledge = filterKnowledgeQuery(store, { tenantId: user.tenantId, userId: user.id, q: rawQuery, limit }).items;
      const total = conversations.length + messages.length + tasks.length + memory.length + widgets.length + knowledge.length;
      return c.json({ ok: true, query, filters: parsedQuery.filters, items: knowledge, groups: { conversations, messages, tasks, memory, widgets, knowledge }, total });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
