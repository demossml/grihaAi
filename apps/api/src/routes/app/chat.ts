import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { addStreamPayload, createStreamBudget } from "../../app/turns/stream-budget.js";

const MessageSchema = z.object({
  text: z.string().trim().max(20_000).optional(),
  attachments: z.array(z.object({ id: z.string().min(1) })).max(5).optional(),
  clientMessageId: z.string().max(120).optional(),
  mode: z.enum(["normal", "queue", "steer", "interrupt", "chat", "agent", "auto"]).optional(),
  dialogueMode: z.enum(["chat", "agent", "auto"]).optional(),
});
const SteerSchema = z.object({ text: z.string().trim().min(1).max(8_000) });

export function createChatRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  const activeStreams = new Map<string, number>();
  const maxStreamsPerUser = Math.max(1, Number(process.env.GRIHA_APP_MAX_SSE_PER_USER ?? 5) || 5);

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

  function activeTurn(conversationId: string): import("@griha/secretary-core").Turn | undefined {
    return store
      .listTurns(conversationId, 50)
      .find((turn) => turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval");
  }

  app.get("/:id/queue", (c) => {
    try {
      const user = appUser(c);
      const conv = store.getConversation(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || conv.userId !== user.id) throw new AppError(404, "conversation_not_found");
      const queue = store
        .listTurns(conv.id, 50)
        .filter((turn) => turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval");
      return c.json({ ok: true, queue });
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
      const text = parsed.data.text ?? "";
      if (!text && !(parsed.data.attachments?.length)) throw new AppError(400, "validation_error");
      const attachmentRecords = (parsed.data.attachments ?? []).map((item) => {
        const record = store.getAttachment(item.id);
        if (!record || record.tenantId !== user.tenantId || record.userId !== user.id) throw new AppError(404, "attachment_not_found");
        return record;
      });
      const messageAttachments = attachmentRecords.map((record) => ({
        id: record.id,
        kind: record.kind,
        mime: record.mime,
        url: `/api/app/attachments/${record.id}`,
        name: record.name,
        sizeBytes: record.sizeBytes,
      }));
      const rawMode = parsed.data.mode ?? "normal";
      const mode = rawMode === "queue" || rawMode === "steer" || rawMode === "interrupt" ? rawMode : "normal";
      const dialogueMode = parsed.data.dialogueMode ?? (rawMode === "chat" || rawMode === "agent" || rawMode === "auto" ? rawMode : undefined);
      const active = activeTurn(conv.id);
      if (mode === "steer" && active) {
        const steer = store.addSteering(active.id, user.id, text);
        store.appendEvent(active.id, "steer.queued", { id: steer.id, text });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.steered", targetType: "turn", targetId: active.id });
        return c.json({ ok: true, steered: true, turnId: active.id, conversationId: conv.id, status: active.status }, 202);
      }
      if (mode === "interrupt") {
        for (const turn of store.listTurns(conv.id, 50)) {
          if (turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval") {
            store.cancelTurn(turn.id);
          }
        }
      }
      const idempotencyKey = c.req.header("Idempotency-Key")?.trim() || parsed.data.clientMessageId || crypto.randomUUID();
      const created = store.createTurn({
        conversationId: conv.id,
        userId: user.id,
        tenantId: user.tenantId,
        channel: conv.channel,
        idempotencyKey,
        ...(dialogueMode ? { mode: dialogueMode } : {}),
      });
      if (created.created) {
        store.appendMessage({ conversationId: conv.id, turnId: created.turn.id, role: "user", content: text, ...(messageAttachments.length ? { attachments: messageAttachments } : {}) });
        store.appendEvent(created.turn.id, "turn.queued", { conversationId: conv.id, mode, ...(dialogueMode ? { dialogueMode } : {}) });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.created", targetType: "turn", targetId: created.turn.id });
      }
      return c.json({
        ok: true,
        turnId: created.turn.id,
        conversationId: conv.id,
        status: created.turn.status,
        idempotent: !created.created,
        queued: Boolean(active && mode !== "interrupt"),
      }, 202);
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

  app.post("/turns/:turnId/steer", async (c) => {
    try {
      const user = appUser(c);
      const turn = store.getTurn(c.req.param("turnId"));
      if (!turn || turn.tenantId !== user.tenantId || turn.userId !== user.id) throw new AppError(404, "turn_not_found");
      if (turn.status !== "queued" && turn.status !== "running" && turn.status !== "waiting_approval") {
        throw new AppError(409, "turn_not_active");
      }
      const parsed = SteerSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const steer = store.addSteering(turn.id, user.id, parsed.data.text);
      store.appendEvent(turn.id, "steer.queued", { id: steer.id, text: parsed.data.text });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.steered", targetType: "turn", targetId: turn.id });
      return c.json({ ok: true, steer }, 202);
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
      const active = activeStreams.get(user.id) ?? 0;
      if (active >= maxStreamsPerUser) {
        return c.json({ ok: false, error: "too_many_streams" }, 429);
      }
      activeStreams.set(user.id, active + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        const left = (activeStreams.get(user.id) ?? 1) - 1;
        if (left <= 0) activeStreams.delete(user.id);
        else activeStreams.set(user.id, left);
      };
      const afterHeader = c.req.header("Last-Event-ID");
      const fromQuery = c.req.query("afterSeq");
      const initialSeq = Math.max(0, Number(fromQuery ?? afterHeader ?? "0") || 0);
      const encoder = new TextEncoder();
      const budget = createStreamBudget();
      let closed = false;
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          let seq = initialSeq;
          let lastPing = Date.now();
          controller.enqueue(encoder.encode("retry: 2000\n\n"));
          try {
            while (!closed) {
              const events = store.listEvents(turn.id, seq);
              let sawDone = false;
              let exhausted = false;
              for (const event of events) {
                let data: string;
                try {
                  data = JSON.stringify(event.payload);
                } catch {
                  data = JSON.stringify({ error: "event_encode_failed" });
                }
                if (!addStreamPayload(budget, event.payload)) {
                  exhausted = true;
                  break;
                }
                const payload = `id: ${event.seq}\nevent: ${event.type}\ndata: ${data}\n\n`;
                controller.enqueue(encoder.encode(payload));
                seq = event.seq;
                if (event.type === "done") sawDone = true;
              }
              if (exhausted) break;
              if (sawDone) break;
              const current = store.getTurn(turn.id);
              if (current && (current.status === "completed" || current.status === "failed" || current.status === "cancelled")) {
                if (events.length === 0) break;
              }
              if (Date.now() - lastPing > 20_000) {
                controller.enqueue(encoder.encode(": ping\n\n"));
                lastPing = Date.now();
              }
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            controller.close();
          } catch (err) {
            controller.error(err);
          } finally {
            release();
          }
        },
        cancel() {
          closed = true;
          release();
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

  return app;
}
