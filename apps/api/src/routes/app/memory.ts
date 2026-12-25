import { Hono } from "hono";
import { z } from "zod";
import { looksLikeSecretText, type MemoryKind } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { hasCapability } from "@griha/secretary-core";
import { consolidateEpisodicMemories, extractEpisodicMemories } from "../../app/memory/episodic.js";
import { consolidateEpisodicMemoriesLlm, extractEpisodicMemoriesLlm } from "../../app/memory/llm.js";
import type { ProviderService } from "../../app/providers/service.js";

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

export interface MemoryRouteOptions {
  providers?: ProviderService;
}

export function createMemoryRoutes(store: SecretaryStore, options: MemoryRouteOptions = {}): Hono {
  const app = new Hono();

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
      return c.json({ ok: true, items: lexical, retrieval: "lexical" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/episodic", (c) => {
    try {
      const user = appUser(c);
      const query = (c.req.query("query") ?? "").trim();
      const rawLimit = Number(c.req.query("limit") ?? "20");
      const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.trunc(rawLimit))) : 20;
      const items = query
        ? store.searchEpisodicMemories({ tenantId: user.tenantId, userId: user.id, query, limit })
        : store.listEpisodicMemories(user.tenantId, user.id, limit);
      return c.json({ ok: true, items, retrieval: "episodic" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/episodic/extract", async (c) => {
    try {
      const user = appUser(c);
      const body = (await c.req.json().catch(() => null)) as { conversationId?: unknown; mode?: unknown } | null;
      const conversationId = typeof body?.conversationId === "string" ? body.conversationId : "";
      if (!conversationId) throw new AppError(400, "conversation_id_required");
      if (!store.canAccessConversation(conversationId, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const requestedMode = body?.mode === "llm" || body?.mode === "heuristic" ? body.mode : undefined;
      const useLlm = requestedMode ? requestedMode === "llm" : process.env.GRIHA_MEMORY_LLM === "1";
      if (useLlm && options.providers) {
        const fullUser = store.getUser(user.id) ?? user;
        try {
          const result = await extractEpisodicMemoriesLlm({ store, providers: options.providers, user: fullUser, conversationId });
          return c.json({ ok: true, ...result });
        } catch (error) {
          store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.episodic.llm_fallback", targetType: "conversation", targetId: conversationId, meta: { error: error instanceof Error ? error.message : "llm_failed" } });
        }
      }
      const result = extractEpisodicMemories({ store, tenantId: user.tenantId, userId: user.id, conversationId });
      return c.json({ ok: true, ...result, mode: "heuristic" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/episodic/consolidate", async (c) => {
    try {
      const user = appUser(c);
      if (!hasCapability(user.role, "memory.consolidate")) throw new AppError(403, "capability_denied");
      const body = (await c.req.json().catch(() => null)) as { mode?: unknown } | null;
      const requestedMode = body?.mode === "llm" || body?.mode === "heuristic" ? body.mode : undefined;
      const useLlm = requestedMode ? requestedMode === "llm" : process.env.GRIHA_MEMORY_LLM === "1";
      if (useLlm && options.providers) {
        const fullUser = store.getUser(user.id) ?? user;
        try {
          const result = await consolidateEpisodicMemoriesLlm({ store, providers: options.providers, user: fullUser });
          return c.json({ ok: true, ...result });
        } catch (error) {
          store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.consolidation.llm_fallback", targetType: "user", targetId: user.id, meta: { error: error instanceof Error ? error.message : "llm_failed" } });
        }
      }
      const result = consolidateEpisodicMemories({ store, tenantId: user.tenantId, userId: user.id });
      return c.json({ ok: true, ...result, mode: "heuristic" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/episodic/runs", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, runs: store.listMemoryConsolidationRuns(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/episodic/:id", (c) => {
    try {
      const user = appUser(c);
      const deleted = store.deleteEpisodicMemory(c.req.param("id"), user.tenantId, user.id);
      if (!deleted) throw new AppError(404, "episodic_memory_not_found");
      return c.json({ ok: true, deleted: true });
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
      if (looksLikeSecretText(parsed.data.text)) throw new AppError(400, "secret_not_allowed");
      const item = store.addMemory({
        tenantId: user.tenantId,
        userId: user.id,
        kind: parsed.data.kind ?? "fact",
        text: parsed.data.text,
        ...(parsed.data.importance !== undefined ? { importance: parsed.data.importance } : {}),
        sourceChannel: "pwa",
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.add", targetType: "memory", targetId: item.id });
      return c.json({ ok: true, item });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      const parsed = PatchSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.text && looksLikeSecretText(parsed.data.text)) throw new AppError(400, "secret_not_allowed");
      const existing = store.getMemory(c.req.param("id"));
      if (!existing || existing.tenantId !== user.tenantId) throw new AppError(404, "memory_not_found");
      // R-38: another user's memory is writable only with a read_write grant (resourceId = owner id).
      const ownerId = existing.userId === user.id || store.grantPermission({ tenantId: user.tenantId, resourceType: "memory", resourceId: existing.userId, subjectId: user.id }) === "read_write"
        ? existing.userId
        : null;
      if (!ownerId) throw new AppError(404, "memory_not_found");
      const item = store.updateMemory(c.req.param("id"), user.tenantId, ownerId, parsed.data);
      if (!item) throw new AppError(404, "memory_not_found");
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

  return app;
}
