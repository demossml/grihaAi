import { Hono } from "hono";
import { z } from "zod";
import type { MemoryItem, MemoryKind } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import type { EmbeddingProvider } from "@griha/embeddings";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const KINDS = ["preference", "fact", "decision", "task_context", "contact", "summary", "lesson"] as const;
const CreateSchema = z.object({
  text: z.string().trim().min(2).max(2000),
  kind: z.enum(KINDS).optional(),
  importance: z.number().min(0).max(1).optional(),
});
const PatchSchema = z.object({
  text: z.string().trim().min(2).max(2000).optional(),
  kind: z.enum(KINDS).optional(),
  status: z.enum(["active", "candidate", "archived", "superseded"]).optional(),
  importance: z.number().min(0).max(1).optional(),
});
// R-31: broader secret filter (provider keys, API-key/TODO tokens, private keys, bearer tokens).
const SECRET_RE = /sk-[a-z0-9_-]{8,}|api[_ -]?key|password|пароль|bearer\s+[a-z0-9._-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:token|secret)\s*[:=]\s*\S{8,}/i;

export interface MemoryRoutesOptions {
  embeddings?: EmbeddingProvider;
}

export function createMemoryRoutes(store: SecretaryStore, options: MemoryRoutesOptions = {}): Hono {
  const app = new Hono();

  async function indexMemory(item: MemoryItem): Promise<boolean> {
    if (!options.embeddings) return false;
    try {
      const vector = await options.embeddings.embed(item.text);
      store.saveMemoryEmbedding({
        memoryId: item.id,
        tenantId: item.tenantId,
        userId: item.userId,
        model: options.embeddings.model,
        vector,
      });
      return true;
    } catch (error) {
      store.appendAudit({
        tenantId: item.tenantId,
        userId: item.userId,
        action: "memory.embedding_failed",
        targetType: "memory",
        targetId: item.id,
        meta: { error: error instanceof Error ? error.name : "embedding_error" },
      });
      return false;
    }
  }

  app.get("/", async (c) => {
    try {
      const user = appUser(c);
      const query = (c.req.query("query") ?? "").trim();
      const rawKind = c.req.query("kind");
      const kind = rawKind && KINDS.includes(rawKind as (typeof KINDS)[number]) ? (rawKind as MemoryKind) : undefined;
      const lexical = store.listMemory(user.tenantId, user.id, query, kind);
      // R-38: include memories shared via a `memory` grant (resourceId = owner user id).
      if (c.req.query("include") === "shared") {
        const grants = store.listGrants(user.tenantId, { resourceType: "memory", subjectId: user.id });
        for (const grant of grants) {
          for (const item of store.listMemory(user.tenantId, grant.resourceId, query, kind)) {
            if (!lexical.some((existing) => existing.id === item.id)) lexical.push(item);
          }
        }
      }
      if (!query || !options.embeddings) {
        return c.json({ ok: true, items: lexical, retrieval: "lexical" });
      }
      try {
        const queryVector = await options.embeddings.embed(query);
        const vectorHits = await store.searchMemoryByVectorAsync({
          tenantId: user.tenantId,
          userId: user.id,
          queryVector,
          model: options.embeddings.model,
          limit: 20,
          minScore: 0.15,
          ...(kind ? { kind } : {}),
        });
        if (vectorHits.length === 0) return c.json({ ok: true, items: lexical, retrieval: "lexical" });
        const merged = new Map<string, { item: MemoryItem; score: number }>();
        for (const hit of vectorHits) merged.set(hit.item.id, { item: hit.item, score: hit.score });
        for (const item of lexical) {
          const existing = merged.get(item.id);
          if (!existing || 0.5 > existing.score) merged.set(item.id, { item, score: existing?.score ?? 0.5 });
        }
        const items = [...merged.values()]
          .sort((a, b) => b.score - a.score || b.item.importance - a.item.importance)
          .slice(0, 20)
          .map((entry) => entry.item);
        return c.json({ ok: true, items, retrieval: "hybrid" });
      } catch {
        return c.json({ ok: true, items: lexical, retrieval: "lexical" });
      }
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/source", (c) => {
    try {
      const user = appUser(c);
      const existing = store.getMemory(c.req.param("id"));
      const accessible =
        existing &&
        existing.tenantId === user.tenantId &&
        (existing.userId === user.id ||
          store.grantPermission({
            tenantId: user.tenantId,
            resourceType: "memory",
            resourceId: existing.userId,
            subjectId: user.id,
          }) !== null);
      if (!existing || !accessible) throw new AppError(404, "memory_not_found");
      const message = existing.sourceMessageId ? store.getMessage(existing.sourceMessageId) : null;
      const conversationId = existing.sourceConversationId ?? message?.conversationId;
      if (!conversationId) return c.json({ ok: true, source: null });
      const conversation = store.getConversation(conversationId);
      if (
        !conversation ||
        conversation.tenantId !== user.tenantId ||
        !store.canAccessConversation(conversationId, user.tenantId, user.id)
      ) {
        return c.json({ ok: true, source: null });
      }
      return c.json({
        ok: true,
        source: {
          conversationId,
          ...(conversation.title ? { title: conversation.title } : {}),
          channel: conversation.channel,
          ...(message
            ? {
                messageId: message.id,
                role: message.role,
                excerpt: message.content.slice(0, 800),
                createdAt: message.createdAt,
              }
            : {}),
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const parsed = CreateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (SECRET_RE.test(parsed.data.text)) throw new AppError(400, "secret_not_allowed");
      const item = store.addMemory({
        tenantId: user.tenantId,
        userId: user.id,
        kind: parsed.data.kind ?? "fact",
        text: parsed.data.text,
        ...(parsed.data.importance !== undefined ? { importance: parsed.data.importance } : {}),
        sourceChannel: "pwa",
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.add", targetType: "memory", targetId: item.id });
      const indexed = await indexMemory(item);
      return c.json({ ok: true, item, indexed });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = PatchSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.text && SECRET_RE.test(parsed.data.text)) throw new AppError(400, "secret_not_allowed");
      const existing = store.getMemory(c.req.param("id"));
      if (!existing || existing.tenantId !== user.tenantId) throw new AppError(404, "memory_not_found");
      // R-38: another user's memory is writable only with a read_write grant (resourceId = owner id).
      const ownerId = existing.userId === user.id || store.grantPermission({ tenantId: user.tenantId, resourceType: "memory", resourceId: existing.userId, subjectId: user.id }) === "read_write"
        ? existing.userId
        : null;
      if (!ownerId) throw new AppError(404, "memory_not_found");
      const item = store.updateMemory(c.req.param("id"), user.tenantId, ownerId, parsed.data);
      if (!item) throw new AppError(404, "memory_not_found");
      if ((parsed.data.text || parsed.data.status === "superseded") && item.status !== "superseded") {
        await indexMemory(item);
      }
      return c.json({ ok: true, item });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const existing = store.getMemory(c.req.param("id"));
      const ownerId = existing && existing.tenantId === user.tenantId && (existing.userId === user.id || store.grantPermission({ tenantId: user.tenantId, resourceType: "memory", resourceId: existing.userId, subjectId: user.id }) === "read_write")
        ? existing.userId
        : null;
      const ok = ownerId ? store.deleteMemory(c.req.param("id"), user.tenantId, ownerId) : false;
      if (!ok) throw new AppError(404, "memory_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.delete", targetType: "memory", targetId: c.req.param("id") });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/reindex", async (c) => {
    try {
      const user = appUser(c);
      if (!options.embeddings) throw new AppError(503, "embeddings_not_configured");
      const items = store.listMemory(user.tenantId, user.id);
      let indexed = 0;
      for (const item of items) {
        if (await indexMemory(item)) indexed += 1;
      }
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "memory.reindex",
        targetType: "memory",
        meta: { total: items.length, indexed },
      });
      return c.json({ ok: true, total: items.length, indexed });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
