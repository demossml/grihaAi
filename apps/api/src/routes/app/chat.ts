import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const MessageSchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  clientMessageId: z.string().max(120).optional(),
});

export function createChatRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const user = appUser(c);
    return c.json({ ok: true, conversations: store.listConversations(user.tenantId, user.id) });
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      const body = await c.req.json().catch(() => ({}));
      const parsed = z.object({ title: z.string().max(120).optional(), channel: z.enum(["pwa", "telegram", "voice"]).optional() }).safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      const conv = store.createConversation({
        tenantId: user.tenantId,
        userId: user.id,
        channel: parsed.data.channel ?? "pwa",
        ...(parsed.data.title ? { title: parsed.data.title } : {}),
      });
      return c.json({ ok: true, conversation: conv });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/messages", (c) => {
    try {
      const user = appUser(c);
      const conv = store.getConversation(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || conv.userId !== user.id) throw new AppError(404, "conversation_not_found");
      const limit = Number(c.req.query("limit") ?? "50");
      const before = c.req.query("before");
      return c.json({ ok: true, conversation: conv, messages: store.listMessages(conv.id, { limit: Number.isFinite(limit) ? limit : 50, ...(before ? { before } : {}) }) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/messages", async (c) => {
    try {
      const user = appUser(c);
      const conv = store.getConversation(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || conv.userId !== user.id) throw new AppError(404, "conversation_not_found");
      const body = await c.req.json().catch(() => null);
      const parsed = MessageSchema.safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      const idempotencyKey = c.req.header("Idempotency-Key")?.trim() || parsed.data.clientMessageId || crypto.randomUUID();
      const created = store.createTurn({
        conversationId: conv.id,
        userId: user.id,
        tenantId: user.tenantId,
        channel: conv.channel,
        idempotencyKey,
      });
      if (created.created) {
        store.appendMessage({ conversationId: conv.id, turnId: created.turn.id, role: "user", content: parsed.data.text });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.created", targetType: "turn", targetId: created.turn.id });
      }
      return c.json({ ok: true, turnId: created.turn.id, conversationId: conv.id, status: created.turn.status, idempotent: !created.created }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/turns/:turnId", (c) => {
    try {
      const user = appUser(c);
      const turn = store.getTurn(c.req.param("turnId"));
      if (!turn || turn.tenantId !== user.tenantId || turn.userId !== user.id) throw new AppError(404, "turn_not_found");
      return c.json({ ok: true, turn });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/turns/:turnId/cancel", (c) => {
    try {
      const user = appUser(c);
      const turn = store.getTurn(c.req.param("turnId"));
      if (!turn || turn.tenantId !== user.tenantId || turn.userId !== user.id) throw new AppError(404, "turn_not_found");
      const cancelled = store.cancelTurn(turn.id);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.cancelled", targetType: "turn", targetId: turn.id });
      return c.json({ ok: true, turn: cancelled });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/turns/:turnId/stream", (c) => {
    try {
      const user = appUser(c);
      const turn = store.getTurn(c.req.param("turnId"));
      if (!turn || turn.tenantId !== user.tenantId || turn.userId !== user.id) throw new AppError(404, "turn_not_found");
      const afterHeader = c.req.header("Last-Event-ID");
      const fromQuery = c.req.query("afterSeq");
      const initialSeq = Math.max(0, Number(fromQuery ?? afterHeader ?? "0") || 0);
      const encoder = new TextEncoder();
      let closed = false;
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          let seq = initialSeq;
          let lastPing = Date.now();
          try {
            while (!closed) {
              const events = store.listEvents(turn.id, seq);
              let sawDone = false;
              for (const event of events) {
                const payload = `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`;
                controller.enqueue(encoder.encode(payload));
                seq = event.seq;
                if (event.type === "done") sawDone = true;
              }
              if (sawDone) break;
              const current = store.getTurn(turn.id);
              if (current && (current.status === "completed" || current.status === "failed" || current.status === "cancelled")) {
                if (events.length === 0) break;
              }
              if (Date.now() - lastPing > 15_000) {
                controller.enqueue(encoder.encode(": ping\n\n"));
                lastPing = Date.now();
              }
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
        cancel() {
          closed = true;
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
