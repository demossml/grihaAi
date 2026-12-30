import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const SaveKnowledgeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  content: z.string().min(1).max(500_000),
  source: z.string().trim().max(200).optional(),
});

export interface KnowledgeFilterQuery {
  text: string;
  filters: {
    tags?: string[];
    folders?: string[];
    source?: string;
    excludeSource?: string[];
  };
}

export function parseFilterQuery(q: string): KnowledgeFilterQuery {
  const textParts: string[] = [];
  const tags: string[] = [];
  const folders: string[] = [];
  let source: string | undefined;
  const excludeSource: string[] = [];
  for (const token of q.trim().split(/\s+/).filter(Boolean)) {
    if (/^https?:\/\//i.test(token)) {
      textParts.push(token);
      continue;
    }
    const colon = token.indexOf(":");
    if (colon <= 0) {
      textParts.push(token);
      continue;
    }
    const prefix = token.slice(0, colon).toLowerCase();
    const value = token.slice(colon + 1).trim();
    if (prefix === "tag" && value) tags.push(value);
    else if (prefix === "folder" && value) folders.push(value);
    else if (prefix === "source" && value) source = value;
    else if (prefix === "-source" && value) excludeSource.push(value);
    else throw new Error("unknown_filter");
  }
  return {
    text: textParts.join(" ").trim(),
    filters: {
      ...(tags.length ? { tags } : {}),
      ...(folders.length ? { folders } : {}),
      ...(source ? { source } : {}),
      ...(excludeSource.length ? { excludeSource } : {}),
    },
  };
}

function filterKnowledgeDocuments<T extends { name: string; source?: string; tags?: string[] }>(documents: T[], filters: KnowledgeFilterQuery["filters"]): T[] {
  return documents.filter((doc) => {
    if (filters.tags && !filters.tags.every((tag) => (doc.tags ?? []).includes(tag))) return false;
    if (filters.folders && !filters.folders.every((folder) => `${doc.source ?? ""}`.toLowerCase().includes(folder.toLowerCase()) || doc.name.toLowerCase().includes(folder.toLowerCase()))) return false;
    if (filters.source && (doc.source ?? "").toLowerCase() !== filters.source.toLowerCase()) return false;
    if (filters.excludeSource && filters.excludeSource.some((source) => source.toLowerCase() === (doc.source ?? "").toLowerCase())) return false;
    return true;
  });
}

export function filterKnowledgeQuery(store: SecretaryStore, input: { tenantId: string; userId: string; q: string; limit: number }): { items: Array<Record<string, unknown>>; filters: KnowledgeFilterQuery["filters"]; text: string } {
  let parsed: KnowledgeFilterQuery;
  try {
    parsed = parseFilterQuery(input.q);
  } catch {
    throw new AppError(400, "validation_error");
  }
  const hasFilters = Object.keys(parsed.filters).length > 0;
  const pool = parsed.text
    ? store.searchKnowledge(input.tenantId, input.userId, parsed.text, 200)
    : store.listKnowledge(input.tenantId, input.userId);
  const filtered = hasFilters ? filterKnowledgeDocuments(pool, parsed.filters) : pool;
  return { items: filtered.slice(0, input.limit) as unknown as Array<Record<string, unknown>>, filters: parsed.filters, text: parsed.text };
}

export function createKnowledgeRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const query = c.req.query("q")?.trim() ?? "";
      const limitRaw = Number(c.req.query("limit") ?? "20");
      const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 20;
      const filtered = filterKnowledgeQuery(store, { tenantId: user.tenantId, userId: user.id, q: query, limit });
      return c.json({ ok: true, documents: filtered.items, items: filtered.items, filters: filtered.filters });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = SaveKnowledgeSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const document = store.saveKnowledge({
        tenantId: user.tenantId,
        userId: user.id,
        name: parsed.data.name,
        ...(parsed.data.description ? { description: parsed.data.description } : {}),
        ...(parsed.data.tags ? { tags: parsed.data.tags } : {}),
        content: parsed.data.content,
        ...(parsed.data.source ? { source: parsed.data.source } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "knowledge.save", targetType: "knowledge", targetId: document.id, meta: { name: document.name } });
      return c.json({ ok: true, document }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const document = store.getKnowledge(c.req.param("id"), user.tenantId, user.id);
      if (!document) throw new AppError(404, "knowledge_not_found");
      return c.json({ ok: true, document });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const deleted = store.deleteKnowledge(c.req.param("id"), user.tenantId, user.id);
      if (!deleted) throw new AppError(404, "knowledge_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "knowledge.delete", targetType: "knowledge", targetId: c.req.param("id") });
      return c.json({ ok: true, deleted: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
