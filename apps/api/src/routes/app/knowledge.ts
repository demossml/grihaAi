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

export function createKnowledgeRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const query = c.req.query("q")?.trim();
      const limitRaw = Number(c.req.query("limit") ?? "20");
      const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 20;
      const documents = query
        ? store.searchKnowledge(user.tenantId, user.id, query, limit)
        : store.listKnowledge(user.tenantId, user.id).slice(0, limit);
      return c.json({ ok: true, documents });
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
