import { Hono } from "hono";
import { z } from "zod";
import { looksLikeSecretText, type MemoryKind } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { hasCapability } from "@griha/secretary-core";
import { consolidateEpisodicMemories, extractEpisodicMemories } from "../../app/memory/episodic.js";
import { consolidateEpisodicMemoriesLlm, extractEpisodicMemoriesLlm } from "../../app/memory/llm.js";
import { applyDream, previewDream, type DreamChange } from "../../app/memory/dream.js";
import type { ProviderService } from "../../app/providers/service.js";

const KINDS = ["preference", "fact", "decision", "task_context", "contact", "summary", "lesson", "directive"] as const;
const CreateSchema = z.object({
  text: z.string().trim().min(2).max(2000),
  kind: z.enum(KINDS).optional(),
  importance: z.number().min(0).max(1).optional(),
  key: z.string().trim().min(1).max(120).optional(),
  conversationId: z.string().min(1).max(120).optional(),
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
      const rawTrust = c.req.query("trust");
      const trust = rawTrust === "trusted" || rawTrust === "verified" || rawTrust === "unverified" ? rawTrust : undefined;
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
      const filtered = trust ? lexical.filter((item) => item.trust === trust) : lexical;
      return c.json({ ok: true, items: filtered, retrieval: "lexical" });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/revisions/export", (c) => {
    try {
      const user = appUser(c);
      const rawLimit = c.req.query("limit");
      let limit = 5000;
      if (rawLimit !== undefined) {
        const parsed = Number(rawLimit);
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 5000) throw new AppError(400, "validation_error");
        limit = Math.floor(parsed);
      }
      const items = store.listAllMemory(user.tenantId, user.id);
      const revisions = items.flatMap((item) => store.listMemoryItemRevisions(item.id, user.tenantId));
      if (items.length > 5000 || revisions.length > 5000) throw new AppError(400, "validation_error");
      return c.json({ ok: true, items: items.slice(0, limit), revisions: revisions.slice(0, limit) });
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

  app.get("/:id/revisions", (c) => {
    try {
      const user = appUser(c);
      const existing = store.getMemory(c.req.param("id"));
      const shared = existing ? store.grantPermission({ tenantId: user.tenantId, resourceType: "memory", resourceId: existing.userId, subjectId: user.id }) : null;
      const allowed = existing && existing.tenantId === user.tenantId && (existing.userId === user.id || shared !== null || hasCapability(user.role, "memory.promote"));
      if (!allowed) throw new AppError(404, "memory_not_found");
      const revisions = store.listMemoryItemRevisions(existing.id, user.tenantId).map((rev) => ({
        version: rev.version,
        text: rev.text,
        kind: rev.kind,
        status: rev.status,
        trust: rev.trust ?? "trusted",
        ...(rev.key ? { key: rev.key } : {}),
        createdAt: rev.createdAt,
        ...(rev.createdBy ? { createdBy: rev.createdBy } : {}),
      }));
      return c.json({ ok: true, revisions });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/revisions/:version/restore", (c) => {
    try {
      const user = appUser(c);
      const existing = store.getMemory(c.req.param("id"));
      const shared = existing ? store.grantPermission({ tenantId: user.tenantId, resourceType: "memory", resourceId: existing.userId, subjectId: user.id }) : null;
      const allowed = existing && existing.tenantId === user.tenantId && (existing.userId === user.id || shared === "read_write" || hasCapability(user.role, "memory.promote"));
      if (!allowed) throw new AppError(404, "memory_not_found");
      const version = Number(c.req.param("version"));
      if (!Number.isInteger(version) || version < 1) throw new AppError(404, "memory_revision_not_found");
      const item = store.restoreMemoryItemRevision(existing.id, version, user.tenantId, existing.userId, user.id);
      if (!item) throw new AppError(404, "memory_revision_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.restored", targetType: "memory", targetId: existing.id, meta: { version } });
      return c.json({ ok: true, item });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/promote", (c) => {
    try {
      const user = appUser(c);
      const existing = store.getMemory(c.req.param("id"));
      if (!existing || existing.tenantId !== user.tenantId) throw new AppError(404, "memory_not_found");
      if (existing.userId !== user.id && !hasCapability(user.role, "memory.promote")) throw new AppError(403, "capability_denied");
      if (existing.userId !== user.id && user.role !== "owner" && user.role !== "admin") throw new AppError(403, "capability_denied");
      const item = store.updateMemory(existing.id, user.tenantId, existing.userId, {
        trust: "verified",
        status: "active",
        trustReason: "promoted_by_user",
      });
      if (!item) throw new AppError(404, "memory_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.promoted", targetType: "memory", targetId: item.id, meta: { targetId: item.id } });
      return c.json({ ok: true, item });
    } catch (error) {
      if (error instanceof Error && error.message === "memory_superseded_conflict") return appErrorResponse(new AppError(409, "memory_superseded_conflict"));
      return appErrorResponse(error);
    }
  });

  app.post("/dream/preview", async (c) => {
    try {
      const user = appUser(c);
      const body = (await c.req.json().catch(() => null)) as { windowHours?: unknown } | null;
      const windowHours = typeof body?.windowHours === "number" && Number.isFinite(body.windowHours) ? body.windowHours : undefined;
      const { plan } = await previewDream(store, {
        tenantId: user.tenantId,
        userId: user.id,
        ...(windowHours !== undefined ? { windowHours } : {}),
      });
      const run = store.createMemoryDreamRun({ tenantId: user.tenantId, userId: user.id, status: "preview", plan });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.dream.previewed", targetType: "memory_dream", targetId: String(run.id), meta: { planned: plan.length } });
      return c.json({ ok: true, plan, runId: String(run.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/dream/apply", async (c) => {
    try {
      const user = appUser(c);
      const body = (await c.req.json().catch(() => null)) as { runId?: unknown; approvalId?: unknown } | null;
      const requestedRunId = typeof body?.runId === "string" && body.runId ? body.runId : undefined;
      const run = requestedRunId
        ? store.getMemoryDreamRun(requestedRunId, user.tenantId, user.id)
        : store.listMemoryDreamRuns(user.tenantId, user.id, 20).find((row) => String(row.status) === "preview") ?? null;
      if (!run) throw new AppError(404, "memory_dream_not_found");
      if (String(run.status) === "applied") throw new AppError(409, "memory_dream_conflict");
      const runId = String(run.id);
      if (process.env.GRIHA_DREAM_REQUIRE_APPROVAL === "1") {
        const approvalId = typeof body?.approvalId === "string" && body.approvalId ? body.approvalId : undefined;
        const candidate = approvalId ? store.getApproval(approvalId) : null;
        const matches = (approval: { tenantId: string; userId: string; status: string; toolName: string; scopeId?: string; argsRedacted?: Record<string, unknown> }) =>
          approval.tenantId === user.tenantId &&
          approval.userId === user.id &&
          approval.status === "approved" &&
          approval.toolName === "memory_dream" &&
          (approval.scopeId === runId || approval.argsRedacted?.runId === runId);
        const approved = candidate ? matches({ ...candidate, scopeId: candidate.scopeId }) : store.listApprovals(user.tenantId, user.id, "approved").some(matches);
        if (!approved) throw new AppError(403, "approval_required");
      }
      let plan: DreamChange[] = [];
      try {
        const parsedPlan: unknown = JSON.parse(String(run.plan_json ?? "[]"));
        if (Array.isArray(parsedPlan)) plan = parsedPlan as DreamChange[];
      } catch {
        plan = [];
      }
      const { applied } = await applyDream(store, { tenantId: user.tenantId, userId: user.id, plan, runId });
      store.completeMemoryDreamRun(runId, user.tenantId, { status: "applied", applied });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "memory.dream.applied", targetType: "memory_dream", targetId: runId, meta: { applied: applied.length } });
      return c.json({ ok: true, applied, runId });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/dream/runs", (c) => {
    try {
      const user = appUser(c);
      const runs = store.listMemoryDreamRuns(user.tenantId, user.id, 20).map((row) => ({
        id: row.id,
        status: row.status,
        plan: (() => { try { return JSON.parse(String(row.plan_json ?? "[]")); } catch { return []; } })(),
        applied: row.applied_json ? (() => { try { return JSON.parse(String(row.applied_json)); } catch { return []; } })() : [],
        ...(row.error ? { error: row.error } : {}),
        createdAt: row.created_at,
        ...(row.finished_at ? { finishedAt: row.finished_at } : {}),
      }));
      return c.json({ ok: true, runs });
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
      if (parsed.data.conversationId) {
        const sourceConversation = store.getConversation(parsed.data.conversationId);
        if (sourceConversation?.ephemeral) throw new AppError(400, "ephemeral_conversation_forbidden");
      }
      const item = store.addMemory({
        tenantId: user.tenantId,
        userId: user.id,
        kind: parsed.data.kind ?? "fact",
        text: parsed.data.text,
        ...(parsed.data.importance !== undefined ? { importance: parsed.data.importance } : {}),
        ...(parsed.data.key ? { key: parsed.data.key } : {}),
        ...(parsed.data.conversationId ? { sourceConversationId: parsed.data.conversationId } : {}),
        sourceChannel: "pwa",
        trust: "trusted",
        trustReason: "direct",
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
      if (error instanceof Error && error.message === "memory_superseded_conflict") return appErrorResponse(new AppError(409, "memory_superseded_conflict"));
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
