import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const ChannelEnum = z.enum(["telegram", "slack", "discord", "google_chat", "whatsapp", "linear"]);
const ThreadSchema = z.object({ channel: ChannelEnum, externalThreadId: z.string().min(1).max(300), conversationId: z.string().min(1).max(120) });
const SenderSchema = z.object({ channel: ChannelEnum, externalUserId: z.string().min(1).max(200), action: z.enum(["allow", "deny"]) });
const IngressSchema = z.object({ tenantId: z.string().min(1).max(80), threadId: z.string().min(1).max(300), senderId: z.string().min(1).max(200), text: z.string().min(1).max(20_000), eventId: z.string().min(1).max(200) });

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "connectors.manage")) throw new AppError(403, "capability_denied");
}

export function createChannelRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.post("/threads", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = ThreadSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const conversation = store.getConversation(parsed.data.conversationId);
      if (!conversation || conversation.tenantId !== user.tenantId) throw new AppError(404, "conversation_not_found");
      const thread = store.upsertConnectorThread({ tenantId: user.tenantId, channel: parsed.data.channel, externalThreadId: parsed.data.externalThreadId, conversationId: conversation.id });
      return c.json({ ok: true, thread }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/senders", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = SenderSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const rule = store.upsertConnectorSenderRule({ tenantId: user.tenantId, ...parsed.data });
      return c.json({ ok: true, rule }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/ingress/:channel", async (c) => {
    try {
      const channel = ChannelEnum.safeParse(c.req.param("channel"));
      if (!channel.success) throw new AppError(404, "channel_unknown");
      const rawBody = await c.req.text();
      const secret = process.env[`GRIHA_CHANNEL_${channel.data.toUpperCase()}_SECRET`]?.trim();
      if (!secret) throw new AppError(503, "channel_secret_not_configured");
      const signature = c.req.header("x-griha-signature") ?? "";
      const timestamp = c.req.header("x-griha-timestamp") ?? "";
      const tsMs = Number(timestamp) * 1000;
      if (!signature || !Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 300_000) throw new AppError(401, "signature_invalid");
      const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
      const actual = signature.startsWith("sha256=") ? signature.slice(7) : signature;
      const a = Buffer.from(actual, "utf8");
      const b = Buffer.from(expected, "utf8");
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(401, "signature_invalid");
      const parsed = IngressSchema.safeParse(JSON.parse(rawBody) as unknown);
      if (!parsed.success) throw new AppError(400, "validation_error");
      const thread = store.getConnectorThread(parsed.data.tenantId, channel.data, parsed.data.threadId);
      if (!thread) throw new AppError(404, "thread_not_bound");
      if (!store.isConnectorSenderAllowed(parsed.data.tenantId, channel.data, parsed.data.senderId)) throw new AppError(403, "sender_not_allowed");
      if (!store.recordConnectorWebhookEvent(channel.data, parsed.data.tenantId, parsed.data.eventId)) throw new AppError(409, "webhook_replay");
      const conversationId = String(thread.conversation_id);
      const conversation = store.getConversation(conversationId);
      if (!conversation || conversation.tenantId !== parsed.data.tenantId) throw new AppError(404, "thread_not_bound");
      const message = store.appendMessage({ conversationId, role: "user", content: parsed.data.text, authorId: parsed.data.senderId });
      let turnId: string | undefined;
      try {
        const idempotencyKey = `channel:${channel.data}:${parsed.data.tenantId}:${parsed.data.eventId}`;
        const turn = store.createTurn({ conversationId, userId: conversation.userId, tenantId: parsed.data.tenantId, channel: "pwa", idempotencyKey, operationMode: "act" }).turn;
        if (turn.status === "queued") {
          store.appendEvent(turn.id, "turn.queued", { source: "channel", channel: channel.data, eventId: parsed.data.eventId, messageId: message.id });
        }
        turnId = turn.id;
      } catch {
        // message is durable; inbound provider retry can still be processed manually
      }
      store.appendAudit({ tenantId: parsed.data.tenantId, userId: parsed.data.senderId, action: "channel.ingress", targetType: "conversation", targetId: conversationId, meta: { channel: channel.data, eventId: parsed.data.eventId, turnId: turnId ?? null } });
      return c.json({ ok: true, messageId: message.id, conversationId, ...(turnId ? { turnId } : {}) }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
