import { Hono } from "hono";
import { z } from "zod";
import { captureSecretsInText, type Turn } from "@griha/secretary-core";
import { AppSecretVault, captureAndStoreSecrets, createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { checkRunQueueCapacity, describeRunAdmission, getRunForUser, queueDepthForConversation } from "../../app/queue/run-queue.js";
import { appUser } from "../../app/auth/middleware.js";

const CommandSchema = z.object({
  idempotencyKey: z.string().min(1).max(160),
  type: z.enum(["send_message", "cancel_turn"]),
  conversationId: z.string().min(1).optional(),
  turnId: z.string().min(1).optional(),
  text: z.string().trim().max(20_000).optional(),
  operationMode: z.enum(["plan", "act"]).optional(),
  planId: z.string().min(1).max(120).optional(),
  agentProfileId: z.string().min(1).max(120).optional(),
  workspaceId: z.string().min(1).max(120).optional(),
});

export interface SyncRoutesOptions {
  secretVault?: AppSecretVault;
}

function activeTurn(store: SecretaryStore, conversationId: string): Turn | undefined {
  return store.listTurns(conversationId, 50).find((turn) => turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval");
}

export function createSyncRoutes(
  store: SecretaryStore,
  repositories: Repositories = createSqliteRepositories(store),
  options: SyncRoutesOptions = {},
): Hono {
  const app = new Hono();
  const { conversations, messages, turns } = repositories;
  const secretVault = options.secretVault ?? new AppSecretVault(store);

  const requireConversation = (conversationId: string, user: { id: string; tenantId: string }) => {
    const conv = conversations.get(conversationId);
    if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) {
      throw new AppError(404, "conversation_not_found");
    }
    return conv;
  };

  app.get("/snapshot/:conversationId", (c) => {
    try {
      const user = appUser(c);
      const conv = requireConversation(c.req.param("conversationId"), user);
      const limitRaw = Number(c.req.query("limit") ?? "100");
      const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.floor(limitRaw))) : 100;
      const rows = messages.list(conv.id, { limit }).map((message) => {
        const stored = typeof message.authorName === "string" ? message.authorName.trim() : "";
        let enriched: Record<string, unknown>;
        if (stored) enriched = { ...message, authorName: stored };
        else if (!message.authorId) enriched = { ...message };
        else {
          const author = store.getUser(message.authorId);
          enriched = author?.displayName ? { ...message, authorName: author.displayName } : { ...message };
        }
        if (message.metadata && Array.isArray(message.metadata.citations)) enriched.citations = message.metadata.citations;
        if (message.role === "assistant" && message.turnId) {
          const card = store.getProgressCardByTurn(user.tenantId, message.turnId);
          if (card) {
            enriched.progressCard = {
              plan: (() => { try { const parsed: unknown = JSON.parse(String(card.plan_json ?? "[]")); return Array.isArray(parsed) ? parsed : []; } catch { return []; } })(),
              ...(card.markdown ? { markdown: String(card.markdown) } : {}),
            };
          }
        }
        return enriched;
      });
      const active = activeTurn(store, conv.id);
      return c.json({
        ok: true,
        snapshot: {
          conversation: {
            id: conv.id,
            ...(conv.title ? { title: conv.title } : {}),
            channel: conv.channel,
            ...(conv.kind ? { kind: conv.kind } : {}),
            createdAt: conv.createdAt,
            updatedAt: conv.updatedAt,
          },
          messages: rows,
          ...(active ? { activeTurn: { id: active.id, status: active.status, createdAt: active.createdAt, ...(active.startedAt ? { startedAt: active.startedAt } : {}), ...(active.finishedAt ? { finishedAt: active.finishedAt } : {}) } } : {}),
          cursor: { seq: store.latestConversationEventSeq(conv.id), eventLogId: conv.id },
          serverTime: new Date().toISOString(),
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/stream/:conversationId", (c) => {
    try {
      const user = appUser(c);
      const conv = requireConversation(c.req.param("conversationId"), user);
      const querySeq = Number(c.req.query("afterSeq") ?? "0");
      const headerSeq = Number(c.req.header("Last-Event-ID") ?? "0");
      let seq = Math.max(Number.isFinite(querySeq) ? querySeq : 0, Number.isFinite(headerSeq) ? headerSeq : 0, 0);
      const encoder = new TextEncoder();
      let closed = false;
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          controller.enqueue(encoder.encode("retry: 2000\n\n"));
          try {
            while (!closed) {
              const events = store.listConversationEvents(conv.id, seq);
              for (const event of events) {
                controller.enqueue(
                  encoder.encode(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify({ ...event, eventLogId: conv.id })}\n\n`),
                );
                seq = event.seq;
              }
              if (events.length === 0) {
                await new Promise<void>((resolve) => {
                  let settled = false;
                  const finish = () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    unsubscribe();
                    resolve();
                  };
                  const timer = setTimeout(finish, 500);
                  const unsubscribe = store.onConversationEvent(conv.id, finish);
                });
              }
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
        cancel() {
          closed = true;
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/events/:conversationId", (c) => {
    try {
      const user = appUser(c);
      const conv = requireConversation(c.req.param("conversationId"), user);
      const afterRaw = Number(c.req.query("afterSeq") ?? "0");
      const afterSeq = Number.isFinite(afterRaw) ? Math.max(0, Math.trunc(afterRaw)) : 0;
      const limitRaw = Number(c.req.query("limit") ?? "200");
      const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.trunc(limitRaw))) : 200;
      const events = store.listConversationEvents(conv.id, afterSeq).slice(0, limit).map((event) => ({ ...event, eventLogId: conv.id, durable: true }));
      return c.json({
        ok: true,
        events,
        cursor: { seq: store.latestConversationEventSeq(conv.id), eventLogId: conv.id },
        contiguous: true,
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/runs/:runId", (c) => {
    try {
      const user = appUser(c);
      const run = getRunForUser(store, c.req.param("runId"), user);
      if (!run) throw new AppError(404, "run_not_found");
      if (run.conversationId) requireConversation(run.conversationId, user);
      return c.json({ ok: true, run });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/runs/:runId/cancel", (c) => {
    try {
      const user = appUser(c);
      const run = getRunForUser(store, c.req.param("runId"), user);
      if (!run) throw new AppError(404, "run_not_found");
      const cancelled = store.cancelTurn(run.runId);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.cancelled", targetType: "turn", targetId: run.runId });
      return c.json({ ok: true, turn: cancelled });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/commands", async (c) => {
    try {
      const user = appUser(c);
      const parsed = CommandSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const command = parsed.data;
      if (command.type === "cancel_turn") {
        if (!command.turnId) throw new AppError(400, "turn_id_required");
        const turn = turns.get(command.turnId);
        const conv = turn ? conversations.get(turn.conversationId) : null;
        if (!turn || !conv || turn.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) {
          throw new AppError(404, "turn_not_found");
        }
        const cancelled = store.cancelTurn(turn.id);
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.cancelled", targetType: "turn", targetId: turn.id });
        return c.json({ ok: true, turn: cancelled });
      }

      if (!command.conversationId || !command.text) throw new AppError(400, "validation_error");
      const conv = requireConversation(command.conversationId, user);
      const convRole = conversations.role(conv.id, user.id);
      if (user.role === "viewer" || convRole === "viewer") throw new AppError(403, "conversation_read_only");
      if (convRole === null && store.grantPermission({ tenantId: user.tenantId, resourceType: "chat", resourceId: conv.id, subjectId: user.id }) !== "read_write") {
        throw new AppError(403, "conversation_read_only");
      }
      let text = command.text;
      if (captureSecretsInText(text).secrets.length > 0) {
        text = captureAndStoreSecrets({
          store,
          vault: secretVault,
          tenantId: user.tenantId,
          userId: user.id,
          text,
          source: "pwa",
          persist: true,
        }).text;
      }
      const operationMode = command.operationMode ?? "act";
      const planId = command.planId;
    if (command.workspaceId) {
      const workspace = store.getHostWorkspace(command.workspaceId, user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      store.bindConversationWorkspace({ conversationId: conv.id, tenantId: user.tenantId, workspaceId: workspace.id, userId: user.id });
    }
    if (planId) {
      const plan = store.getPlanArtifact(planId, user.tenantId);
        if (!plan || String(plan.conversation_id) !== conv.id) throw new AppError(404, "plan_not_found");
        const planStatus = String(plan.status);
        if (operationMode === "act" && planStatus !== "approved" && planStatus !== "active") throw new AppError(409, "plan_not_approved");
        if (operationMode === "act" && planStatus === "approved") store.updatePlanStatus(planId, user.tenantId, "active");
      }
      if (command.agentProfileId) {
        const profile = store.getAgentProfile(command.agentProfileId, user.tenantId);
        if (!profile || Number(profile.enabled ?? 1) !== 1) throw new AppError(404, "agent_profile_not_found");
      }
      const existing = store.listTurns(conv.id, 200).find((turn) => turn.idempotencyKey === command.idempotencyKey);
      if (!existing) {
        const capacity = checkRunQueueCapacity(store, conv.id);
        if (!capacity.ok) {
          return c.json({ ok: false, error: "queue_full", pending: capacity.pending, maxPending: capacity.maxPending, retryAfterSec: capacity.retryAfterSec }, 429, { "Retry-After": String(capacity.retryAfterSec) });
        }
      }
      const created = turns.create({
        conversationId: conv.id,
        userId: user.id,
        tenantId: user.tenantId,
        channel: conv.channel,
        sessionId: c.get("appSession")?.id,
        idempotencyKey: command.idempotencyKey,
        operationMode,
        ...(planId ? { planId } : {}),
        ...(command.agentProfileId ? { agentProfileId: command.agentProfileId } : {}),
      });
      if (created.created) {
        messages.append({
          conversationId: conv.id,
          turnId: created.turn.id,
          role: "user",
          authorId: user.id,
          content: text,
          addressedToAi: true,
        });
        turns.appendEvent(created.turn.id, "turn.queued", { conversationId: conv.id, mode: "normal" });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.created", targetType: "turn", targetId: created.turn.id });
      }
      return c.json({
        ok: true,
        stored: true,
        aiTriggered: true,
        conversationId: conv.id,
        turnId: created.turn.id,
        ...describeRunAdmission(store, conv.id, created.turn.id, created.turn.createdAt),
        status: created.turn.status,
        operationMode,
        queueDepth: queueDepthForConversation(store, conv.id),
        ...(planId ? { planId } : {}),
        idempotent: !created.created,
        storedText: text,
      }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
