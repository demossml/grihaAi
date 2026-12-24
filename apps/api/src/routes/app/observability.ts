import { Hono, type Context } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import type { User } from "@griha/secretary-core";
import { TraceReader, type WorkingTraceSummary } from "../../app/observability/trace-reader.js";

const FeedbackSchema = z.object({
  rating: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
  note: z.string().trim().max(1000).optional(),
});

export function createFeedbackRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.post("/turns/:id/feedback", async (c) => {
    try {
      const user = appUser(c);
      const parsed = FeedbackSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const turn = store.getTurn(c.req.param("id"));
      if (
        !turn ||
        turn.tenantId !== user.tenantId ||
        !store.canAccessConversation(turn.conversationId, user.tenantId, user.id)
      ) {
        throw new AppError(404, "turn_not_found");
      }
      const feedback = store.recordTurnFeedback({
        tenantId: user.tenantId,
        userId: user.id,
        turnId: turn.id,
        rating: parsed.data.rating,
        ...(parsed.data.note ? { note: parsed.data.note } : {}),
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "turn.feedback",
        targetType: "turn",
        targetId: turn.id,
        meta: { rating: parsed.data.rating },
      });
      return c.json({ ok: true, feedback });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.get("/feedback", (c) => {
    try {
      const user = appUser(c);
      const requested = (c.req.query("turnIds") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      if (requested.length > 100) throw new AppError(400, "validation_error");
      const allowed = requested.filter((turnId) => {
        const turn = store.getTurn(turnId);
        if (!turn || turn.tenantId !== user.tenantId) return false;
        return store.canAccessConversation(turn.conversationId, user.tenantId, user.id);
      });
      const records = store.listTurnFeedbackForTurns({
        tenantId: user.tenantId,
        userId: user.id,
        turnIds: allowed,
      });
      const feedback: Record<string, { rating: -1 | 0 | 1; note?: string }> = {};
      for (const record of records) {
        feedback[record.turnId] = {
          rating: record.rating,
          ...(record.note ? { note: record.note } : {}),
        };
      }
      return c.json({ ok: true, feedback });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}

export function createObservabilityRoutes(
  store: SecretaryStore,
  traceReader: TraceReader = new TraceReader(),
): Hono {
  const app = new Hono();
  const resolveTraceScope = (c: Context, actor: User): { userIds: string[] } => {
    const requested = c.req.query("userId")?.trim();
    if (requested) {
      const target = store.getUser(requested);
      if (!target) throw new AppError(404, "user_not_found");
      if (target.id !== actor.id) {
        if (actor.role !== "owner" && actor.role !== "admin") throw new AppError(403, "forbidden");
        if (target.tenantId !== actor.tenantId) throw new AppError(403, "forbidden");
      }
      return { userIds: [target.id] };
    }
    if (actor.role === "owner" || actor.role === "admin") {
      const tenantUsers = store.listUsers(actor.tenantId).map((user) => user.id);
      return { userIds: tenantUsers.length > 0 ? tenantUsers : [actor.id] };
    }
    return { userIds: [actor.id] };
  };
  const parseLimit = (raw: string | undefined, fallback = 50): number | undefined => {
    if (raw === undefined) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) throw new AppError(400, "validation_error");
    return Math.min(parsed, 200);
  };
  const summary = (c: Context) => {
    try {
      const user = appUser(c);
      const since = c.req.query("since")?.trim() || undefined;
      const until = c.req.query("until")?.trim() || undefined;
      return c.json({
        ok: true,
        summary: store.getObservabilitySummary(user.tenantId, user.id, {
          ...(since ? { since } : {}),
          ...(until ? { until } : {}),
        }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  };
  app.get("/summary", summary);
  app.get("/feedback/export", (c) => {
    try {
      const actor = appUser(c);
      const requestedUser = c.req.query("userId")?.trim();
      let targetId = actor.id;
      if (requestedUser) {
        const target = store.getUser(requestedUser);
        if (!target) throw new AppError(404, "user_not_found");
        if (target.id !== actor.id) {
          if (actor.role !== "owner" && actor.role !== "admin") throw new AppError(403, "forbidden");
          if (target.tenantId !== actor.tenantId) throw new AppError(403, "forbidden");
        }
        targetId = target.id;
      }
      const ratingRaw = c.req.query("rating");
      let rating: -1 | 0 | 1 | undefined;
      if (ratingRaw !== undefined) {
        const parsed = Number(ratingRaw);
        if (parsed !== -1 && parsed !== 0 && parsed !== 1) throw new AppError(400, "validation_error");
        rating = parsed;
      }
      const limit = parseLimit(c.req.query("limit"), 100) ?? 100;
      const items = store.listTurnFeedbackCandidates({
        tenantId: actor.tenantId,
        userId: targetId,
        ...(rating !== undefined ? { rating } : {}),
        limit,
      });
      return c.json({
        ok: true,
        dataset: {
          version: 1,
          generatedAt: new Date().toISOString(),
          tenantId: actor.tenantId,
          userId: targetId,
          items,
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.get("/traces", (c) => {
    try {
      const actor = appUser(c);
      const scope = resolveTraceScope(c, actor);
      const traces = traceReader.list({
        userIds: scope.userIds,
        ...(c.req.query("chatId")?.trim() ? { chatId: c.req.query("chatId")!.trim() } : {}),
        ...(c.req.query("sessionId")?.trim() ? { sessionId: c.req.query("sessionId")!.trim() } : {}),
        ...(c.req.query("since")?.trim() ? { since: c.req.query("since")!.trim() } : {}),
        ...(c.req.query("until")?.trim() ? { until: c.req.query("until")!.trim() } : {}),
        limit: parseLimit(c.req.query("limit")),
      });
      return c.json({ ok: true, traces });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.get("/traces/:traceId", (c) => {
    try {
      const actor = appUser(c);
      const trace = traceReader.get(c.req.param("traceId"));
      if (!trace) throw new AppError(404, "trace_not_found");
      if (trace.userId) {
        if (trace.userId !== actor.id) {
          const owner = store.getUser(trace.userId);
          if (!owner || owner.tenantId !== actor.tenantId || (actor.role !== "owner" && actor.role !== "admin")) {
            throw new AppError(403, "forbidden");
          }
        }
      } else if (actor.role !== "owner" && actor.role !== "admin") {
        throw new AppError(403, "forbidden");
      }
      return c.json({ ok: true, trace });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.get("/chats", (c) => {
    try {
      const actor = appUser(c);
      const scope = resolveTraceScope(c, actor);
      const traces = traceReader.list({ userIds: scope.userIds, limit: 500 });
      const conversations = scope.userIds.flatMap((userId) =>
        store.listConversations(actor.tenantId, userId, 200),
      );
      const byChatId = new Map<string, (typeof conversations)[number]>();
      const byConversationId = new Map<string, (typeof conversations)[number]>();
      for (const conversation of conversations) {
        byConversationId.set(conversation.id, conversation);
        if (conversation.chatId) byChatId.set(conversation.chatId, conversation);
      }
      const groups = new Map<string, WorkingChat>();
      for (const trace of traces) {
        const key = trace.chatId ? `chat:${trace.chatId}` : `session:${trace.sessionId}`;
        const existing = groups.get(key);
        if (existing) {
          existing.traceCount += 1;
          continue;
        }
        const conversation = trace.chatId
          ? byChatId.get(trace.chatId) ?? byConversationId.get(trace.chatId)
          : byConversationId.get(trace.sessionId);
        groups.set(key, {
          key,
          ...(trace.chatId ? { chatId: trace.chatId } : {}),
          sessionId: trace.sessionId,
          ...(conversation?.title ? { title: conversation.title } : {}),
          ...(conversation ? { conversationId: conversation.id } : {}),
          channel: conversation?.channel ?? (trace.sessionId.startsWith("tg:") ? "telegram" : "unknown"),
          traceCount: 1,
          lastTraceId: trace.traceId,
          lastStartedAt: trace.startedAt,
          lastStatus: trace.status,
          ...(trace.errorCode ? { lastErrorCode: trace.errorCode } : {}),
        });
      }
      const chats = [...groups.values()].sort((a, b) => (a.lastStartedAt < b.lastStartedAt ? 1 : -1));
      return c.json({ ok: true, chats });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}

interface WorkingChat {
  key: string;
  chatId?: string;
  sessionId: string;
  title?: string;
  conversationId?: string;
  channel: string;
  traceCount: number;
  lastTraceId: string;
  lastStartedAt: string;
  lastStatus: WorkingTraceSummary["status"];
  lastErrorCode?: string;
}
