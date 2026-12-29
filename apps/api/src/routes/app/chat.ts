import { Hono } from "hono";
import { z } from "zod";
import { AppSecretVault, captureAndStoreSecrets, createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import { captureSecretsInText, detectGrishaAddress, redactSecretTokens, type Message, type Turn } from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { addStreamPayload, createStreamBudget } from "../../app/turns/stream-budget.js";
import { assertRoomAccess, getRoomAccess } from "../../app/room-access.js";
import { notifyRoomMessage as notifyRoom } from "../../app/rooms/notifications.js";
import { messageAttachment } from "../../app/media/attachment-meta.js";
import type { NoteMediaService } from "../../app/media/note-media.js";

const MessageSchema = z.object({
  text: z.string().trim().max(20_000).optional(),
  attachments: z.array(z.object({ id: z.string().min(1) })).max(5).optional(),
  clientMessageId: z.string().max(120).optional(),
  mode: z.enum(["normal", "queue", "steer", "interrupt", "chat", "agent", "auto"]).optional(),
  dialogueMode: z.enum(["chat", "agent", "auto"]).optional(),
  replyToMessageId: z.string().min(1).optional(),
  mentionedUserIds: z.array(z.string().min(1)).max(50).optional(),
});
const SteerSchema = z.object({ text: z.string().trim().min(1).max(8_000) });

function waitForTurnEvent(store: SecretaryStore, turnId: string, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    const unsubscribe = store.onTurnEvent(turnId, finish);
  });
}

/**
 * R-11: reconnect position. The browser's Last-Event-ID header takes priority over
 * `?afterSeq=0` (which the PWA used to send on every subscribe and which replayed
 * the whole stream). An explicit positive `afterSeq` still wins via max().
 */
export function resolveInitialEventSeq(queryAfterSeq: string | undefined, lastEventId: string | undefined): number {
  const querySeq = Number(queryAfterSeq ?? "0");
  const headerSeq = Number(lastEventId ?? "0");
  const validQuery = Number.isFinite(querySeq) && querySeq > 0 ? Math.floor(querySeq) : 0;
  const validHeader = Number.isFinite(headerSeq) && headerSeq > 0 ? Math.floor(headerSeq) : 0;
  return Math.max(validQuery, validHeader);
}

export interface ChatRoutesOptions {
  secretVault?: AppSecretVault;
  noteMedia?: NoteMediaService;
}

export function createChatRoutes(
  store: SecretaryStore,
  repositories: Repositories = createSqliteRepositories(store),
  options: ChatRoutesOptions = {},
): Hono {
  // R-42: chat routes read/write through repository interfaces (SQLite adapter by default).
  const { conversations, messages, turns, attachments } = repositories;
  const app = new Hono();
  const secretVault = options.secretVault ?? new AppSecretVault(store);
  const prepareIncomingText = (
    raw: string,
    user: { tenantId: string; id: string },
  ): string => {
    if (!raw || captureSecretsInText(raw).secrets.length === 0) return raw;
    return captureAndStoreSecrets({
      store,
      vault: secretVault,
      tenantId: user.tenantId,
      userId: user.id,
      text: raw,
      source: "pwa",
      persist: true,
    }).text;
  };
  const activeStreams = new Map<string, number>();
  const maxStreamsPerUser = Math.max(1, Number(process.env.GRIHA_APP_MAX_SSE_PER_USER ?? 5) || 5);

  const notifyRoomMessage = (conv: { id: string; tenantId: string; roomKey?: string; title?: string; roomIcon?: string; spaceId?: string; visibility?: string; postingMode?: string; aiMode?: string; converted?: boolean }, authorId: string, content: string, messageId: string, threadRootId?: string, mentionedUserIds: string[] = []): void => {
    const author = store.getUser(authorId);
    const room = store.getRoom(conv.id, conv.tenantId);
    if (!room) return;
    const message = store.getMessage(messageId);
    if (!message) return;
    notifyRoom(store, {
      tenantId: conv.tenantId,
      room,
      message: { ...message, authorType: message.authorType ?? "user" },
      actorUserId: authorId,
      ...(author?.displayName ? { actorDisplayName: author.displayName } : {}),
      ...(threadRootId ? { threadRootId } : {}),
      mentionedUserIds,
    });
  };

  app.get("/", (c) => {
    const user = appUser(c);
    return c.json({ ok: true, conversations: conversations.list(user.tenantId, user.id, 200) });
  });

  app.post("/rooms", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "conversation_manage_forbidden");
      const parsed = z.object({
        title: z.string().trim().min(1).max(80),
        icon: z.string().trim().max(8).optional(),
        description: z.string().trim().max(240).optional(),
        announcementsOnly: z.boolean().optional(),
      }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const room = conversations.create({
        tenantId: user.tenantId,
        userId: user.id,
        channel: "pwa",
        title: redactSecretTokens(parsed.data.title).text,
        kind: "group",
        roomKey: `custom-${crypto.randomUUID().slice(0, 8)}`,
        roomIcon: parsed.data.icon || "💬",
        ...(parsed.data.description ? { roomDescription: redactSecretTokens(parsed.data.description).text } : {}),
        announcementsOnly: parsed.data.announcementsOnly === true,
        aiMode: "mention_only",
        proactiveReminders: true,
        createdBy: user.id,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "room.created", targetType: "conversation", targetId: room.id });
      return c.json({ ok: true, conversation: room }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      if (user.role === "viewer") throw new AppError(403, "conversation_read_only");
      const body = await c.req.json().catch(() => ({}));
      const parsed = z
        .object({
          title: z.string().max(120).optional(),
          channel: z.enum(["pwa", "telegram", "voice"]).optional(),
          visibility: z.enum(["private", "shared"]).optional(),
          kind: z.enum(["personal", "group"]).optional(),
          aiMode: z.enum(["always", "mention_only", "silent"]).optional(),
          passiveContext: z.boolean().optional(),
          proactiveReminders: z.boolean().optional(),
          tokenBudgetDaily: z.number().int().nonnegative().optional(),
        })
        .safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      const safeTitle = parsed.data.title ? redactSecretTokens(parsed.data.title).text : undefined;
      const conv = conversations.create({
        tenantId: user.tenantId,
        userId: user.id,
        channel: parsed.data.channel ?? "pwa",
        ...(safeTitle ? { title: safeTitle } : {}),
        ...(parsed.data.visibility ? { visibility: parsed.data.visibility } : {}),
        ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
        ...(parsed.data.aiMode ? { aiMode: parsed.data.aiMode } : {}),
        ...(parsed.data.passiveContext !== undefined ? { passiveContext: parsed.data.passiveContext } : {}),
        ...(parsed.data.proactiveReminders !== undefined ? { proactiveReminders: parsed.data.proactiveReminders } : {}),
        ...(parsed.data.tokenBudgetDaily !== undefined ? { tokenBudgetDaily: parsed.data.tokenBudgetDaily } : {}),
        createdBy: user.id,
      });
      return c.json({ ok: true, conversation: conv });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/decision", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const turn = store.listTurns(conv.id, 1)[0];
      if (!turn) return c.json({ ok: true, turnId: null, decision: null });
      const started = store.listEvents(turn.id, 0).find((event) => event.type === "turn.started");
      return c.json({ ok: true, turnId: turn.id, decision: started?.payload ?? null });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  const withAuthor = (message: Message) => {
    const stored = typeof message.authorName === "string" ? message.authorName.trim() : "";
    if (stored) return { ...message, authorName: stored };
    if (!message.authorId) return message;
    const author = store.getUser(message.authorId);
    return author?.displayName ? { ...message, authorName: author.displayName } : message;
  };

  app.get("/:id/messages", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const limit = Number(c.req.query("limit") ?? "50");
      const before = c.req.query("before");
      const rootOnly = c.req.query("rootOnly") === "1";
      const rows = messages
        .list(conv.id, { limit: Number.isFinite(limit) ? limit : 50, ...(before ? { before } : {}), ...(rootOnly ? { rootOnly: true } : {}) })
        .map((message) => {
          const enriched = withAuthor(message);
          return rootOnly && !message.threadRootId ? { ...enriched, replyCount: messages.countThreadReplies(message.id) } : enriched;
        });
      const role = conversations.role(conv.id, user.id);
      const active = activeTurn(conv.id);
      return c.json({
        ok: true,
        conversation: conv,
        conversationRole: role,
        messages: rows,
        ...(active ? { activeTurn: { id: active.id, status: active.status } } : {}),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/messages/:messageId/thread", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const target = messages.get(c.req.param("messageId"));
      if (!target || target.conversationId !== conv.id) throw new AppError(404, "message_not_found");
      const rootId = target.threadRootId ?? target.id;
      const root = messages.get(rootId);
      if (!root || root.conversationId !== conv.id) throw new AppError(404, "message_not_found");
      const replies = messages.listThreadReplies(rootId).map(withAuthor);
      return c.json({ ok: true, root: withAuthor(root), replies, replyCount: replies.length });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  function activeTurn(conversationId: string): Turn | undefined {
    return store
      .listTurns(conversationId, 50)
      .find((turn) => turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval");
  }

  app.get("/:id/queue", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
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
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const isGroup = conv.kind === "group";
      const convRole = conversations.role(conv.id, user.id);
      if (!isGroup) {
        if (user.role === "viewer" || convRole === "viewer") throw new AppError(403, "conversation_read_only");
        // R-38: access via a chat grant is read-only unless the grant is read_write.
        if (convRole === null && store.grantPermission({ tenantId: user.tenantId, resourceType: "chat", resourceId: conv.id, subjectId: user.id }) !== "read_write") {
          throw new AppError(403, "conversation_read_only");
        }
      }
      const body = await c.req.json().catch(() => null);
      const parsed = MessageSchema.safeParse(body);
      if (!parsed.success) throw new AppError(400, "validation_error");
      let text = parsed.data.text ?? "";
      if (!text && !(parsed.data.attachments?.length)) throw new AppError(400, "validation_error");
      text = prepareIncomingText(text, user);
      let attachmentRecords = (parsed.data.attachments ?? []).map((item) => {
        const record = attachments.get(item.id);
        if (!record || record.tenantId !== user.tenantId || record.userId !== user.id || record.status === "deleted") throw new AppError(404, "attachment_not_found");
        if (record.status === "attached" && record.conversationId && record.conversationId !== conv.id) throw new AppError(409, "attachment_already_bound");
        return record;
      });
      const noteRecords = attachmentRecords.filter((record) => record.noteType);
      if (noteRecords.length > 0 && attachmentRecords.length > noteRecords.length) throw new AppError(400, "note_must_be_exclusive");
      if (noteRecords.length > 0 && text) throw new AppError(400, "note_must_be_exclusive");
      const rawMode = parsed.data.mode ?? "normal";
      const mode = rawMode === "queue" || rawMode === "steer" || rawMode === "interrupt" ? rawMode : "normal";
      const replyToMessageId = parsed.data.replyToMessageId;
      const parentMessage = replyToMessageId ? messages.get(replyToMessageId) : undefined;
      if (replyToMessageId && (!parentMessage || parentMessage.conversationId !== conv.id)) throw new AppError(404, "reply_message_not_found");
      const mentionedUserIds = isGroup ? [...new Set(parsed.data.mentionedUserIds ?? [])] : [];
      if (isGroup) {
        assertRoomAccess(store, user, conv.id, replyToMessageId ? "reply" : "post_root");
        if (user.role === "viewer") throw new AppError(403, "conversation_read_only");
        for (const id of mentionedUserIds) {
          const target = store.getUser(id);
          if (!target || target.tenantId !== user.tenantId || !getRoomAccess(store, target, conv.id)) {
            throw new AppError(400, "mentioned_user_not_found");
          }
        }
      }
      const idempotencyKey = c.req.header("Idempotency-Key")?.trim() || parsed.data.clientMessageId || crypto.randomUUID();
      const replyToGrisha = Boolean(parentMessage && parentMessage.role === "assistant");
      let effectiveText = text;
      let noteAiReady = true;
      const shouldTranscribeNote = noteRecords.length > 0 && (
        !isGroup ||
        conv.aiMode === "always" ||
        (conv.aiMode !== "silent" && replyToGrisha) ||
        (conv.aiMode === "mention_only" && (options.noteMedia?.shouldTranscribeRoomRoot() ?? false))
      );
      if (shouldTranscribeNote) {
        if (!options.noteMedia) {
          noteAiReady = false;
        } else {
          for (const note of noteRecords) {
            const result = await options.noteMedia.prepareForAi(note.id);
            if (result.status === "ready" && result.transcript) {
              effectiveText = effectiveText ? `${effectiveText}\n${result.transcript}` : result.transcript;
            } else {
              noteAiReady = false;
            }
          }
          attachmentRecords = attachmentRecords.map((record) => store.getAttachment(record.id) ?? record);
        }
      }
      const messageAttachments = attachmentRecords.map(messageAttachment);
      const address = detectGrishaAddress(effectiveText);
      const addressed =
        noteRecords.length > 0 && !noteAiReady
          ? false
          : !isGroup || conv.aiMode === "always" || (conv.aiMode !== "silent" && (address.addressed || replyToGrisha));
      if (!addressed) {
        const message = store.runInTransaction(() => {
          const saved = messages.append({
            conversationId: conv.id,
            role: "user",
            authorId: user.id,
            content: text,
            addressedToAi: false,
            idempotencyKey,
            ...(replyToMessageId ? { replyToMessageId } : {}),
            ...(messageAttachments.length ? { attachments: messageAttachments } : {}),
            ...(mentionedUserIds.length ? { mentionedUserIds } : {}),
          });
          if (isGroup && messageAttachments.length) {
            store.bindRoomAttachments({ tenantId: user.tenantId, roomId: conv.id, messageId: saved.id, uploaderId: user.id, attachmentIds: messageAttachments.map((item) => item.id) });
          }
          return saved;
        });
        notifyRoomMessage(conv, user.id, text, message.id, message.threadRootId, mentionedUserIds);
        return c.json({ ok: true, stored: true, aiTriggered: false, conversationId: conv.id, message }, 202);
      }
      const dialogueMode = parsed.data.dialogueMode ?? (rawMode === "chat" || rawMode === "agent" || rawMode === "auto" ? rawMode : undefined);
      const active = activeTurn(conv.id);
      if (mode === "steer" && active) {
        const steer = store.addSteering(active.id, user.id, text);
        turns.appendEvent(active.id, "steer.queued", { id: steer.id, text });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.steered", targetType: "turn", targetId: active.id });
        return c.json({ ok: true, steered: true, turnId: active.id, conversationId: conv.id, status: active.status }, 202);
      }
      if (mode === "interrupt") {
        for (const turn of turns.list(conv.id, 50)) {
          if (turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval") {
            store.cancelTurn(turn.id);
          }
        }
      }
      const threadRootId = isGroup && parentMessage ? (parentMessage.threadRootId ?? parentMessage.id) : undefined;
      const result = store.runInTransaction(() => {
        const created = turns.create({
          conversationId: conv.id,
          userId: user.id,
          tenantId: user.tenantId,
          channel: conv.channel,
          sessionId: c.get("appSession")?.id,
          idempotencyKey,
          ...(dialogueMode ? { mode: dialogueMode } : {}),
          ...(threadRootId ? { threadRootId } : {}),
        });
        let stored: Message | undefined;
        if (created.created) {
          stored = messages.append({ conversationId: conv.id, turnId: created.turn.id, role: "user", authorId: user.id, content: text, addressedToAi: true, ...(replyToMessageId ? { replyToMessageId } : {}), ...(messageAttachments.length ? { attachments: messageAttachments } : {}), ...(mentionedUserIds.length ? { mentionedUserIds } : {}) });
          if (isGroup && messageAttachments.length) {
            store.bindRoomAttachments({ tenantId: user.tenantId, roomId: conv.id, messageId: stored.id, uploaderId: user.id, attachmentIds: messageAttachments.map((item) => item.id) });
          }
          turns.appendEvent(created.turn.id, "turn.queued", { conversationId: conv.id, mode, ...(dialogueMode ? { dialogueMode } : {}) });
          store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.created", targetType: "turn", targetId: created.turn.id });
        }
        return { created, stored };
      });
      const { created, stored } = result;
      if (created.created && stored) notifyRoomMessage(conv, user.id, text, stored.id, stored.threadRootId, mentionedUserIds);
      return c.json({
        ok: true,
        stored: true,
        aiTriggered: true,
        turnId: created.turn.id,
        conversationId: conv.id,
        status: created.turn.status,
        idempotent: !created.created,
        queued: Boolean(active && mode !== "interrupt"),
        storedText: text,
      }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/members", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      // R-31: only owner/admin see other members' Telegram IDs.
      const canSeeTelegramIds = user.role === "owner" || user.role === "admin";
      const members = conversations.members(conv.id).map((member) => {
        if (canSeeTelegramIds || member.userId === user.id) return member;
        const { telegramId: _telegramId, ...rest } = member;
        return rest;
      });
      return c.json({ ok: true, members, role: conversations.role(conv.id, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/members", async (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const convRole = conversations.role(conv.id, user.id);
      if (convRole !== "owner" && user.role !== "owner" && user.role !== "admin") throw new AppError(403, "conversation_manage_forbidden");
      const parsed = z.object({ userId: z.string().min(1), role: z.enum(["editor", "viewer"]).optional() }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const target = store.getUser(parsed.data.userId);
      if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      store.addConversationMember({ conversationId: conv.id, tenantId: user.tenantId, userId: target.id, role: parsed.data.role ?? "editor" });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "conversation.member.add", targetType: "conversation", targetId: conv.id, meta: { userId: target.id, role: parsed.data.role ?? "editor" } });
      return c.json({ ok: true, members: conversations.members(conv.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id/members/:userId", async (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const convRole = conversations.role(conv.id, user.id);
      if (convRole !== "owner" && user.role !== "owner" && user.role !== "admin") throw new AppError(403, "conversation_manage_forbidden");
      const parsed = z.object({ role: z.enum(["editor", "viewer"]) }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const updated = store.updateConversationMemberRole(conv.id, user.tenantId, c.req.param("userId"), parsed.data.role);
      if (!updated) throw new AppError(404, "member_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "conversation.member.role", targetType: "conversation", targetId: conv.id, meta: { userId: c.req.param("userId"), role: parsed.data.role } });
      return c.json({ ok: true, members: conversations.members(conv.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id/members/:userId", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const convRole = conversations.role(conv.id, user.id);
      if (convRole !== "owner" && user.role !== "owner" && user.role !== "admin") throw new AppError(403, "conversation_manage_forbidden");
      const removed = store.removeConversationMember(conv.id, user.tenantId, c.req.param("userId"));
      if (!removed) throw new AppError(404, "member_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "conversation.member.remove", targetType: "conversation", targetId: conv.id, meta: { userId: c.req.param("userId") } });
      return c.json({ ok: true, members: conversations.members(conv.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/turns/:turnId", (c) => {
    try {
      const user = appUser(c);
      const turn = turns.get(c.req.param("turnId"));
      const conv = turn ? conversations.get(turn.conversationId) : null;
      if (!turn || !conv || turn.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "turn_not_found");
      return c.json({ ok: true, turn });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/turns/:turnId/steer", async (c) => {
    try {
      const user = appUser(c);
      const turn = turns.get(c.req.param("turnId"));
      const conv = turn ? conversations.get(turn.conversationId) : null;
      if (!turn || !conv || turn.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "turn_not_found");
      if (user.role === "viewer" || conversations.role(conv.id, user.id) === "viewer") throw new AppError(403, "conversation_read_only");
      if (turn.status !== "queued" && turn.status !== "running" && turn.status !== "waiting_approval") {
        throw new AppError(409, "turn_not_active");
      }
      const parsed = SteerSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const steeredText = prepareIncomingText(parsed.data.text, user);
      const steer = store.addSteering(turn.id, user.id, steeredText);
      turns.appendEvent(turn.id, "steer.queued", { id: steer.id, text: steeredText });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.steered", targetType: "turn", targetId: turn.id });
      return c.json({ ok: true, steer }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/turns/:turnId/cancel", (c) => {
    try {
      const user = appUser(c);
      const turn = turns.get(c.req.param("turnId"));
      const conv = turn ? conversations.get(turn.conversationId) : null;
      if (!turn || !conv || turn.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "turn_not_found");
      if (user.role === "viewer" || conversations.role(conv.id, user.id) === "viewer") throw new AppError(403, "conversation_read_only");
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
      const turn = turns.get(c.req.param("turnId"));
      const conv = turn ? conversations.get(turn.conversationId) : null;
      if (!turn || !conv || turn.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "turn_not_found");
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
      const initialSeq = resolveInitialEventSeq(c.req.query("afterSeq"), c.req.header("Last-Event-ID"));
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
              if (exhausted) {
                // TRN-01: terminal event so the client can distinguish a budget cut from a dropped connection.
                controller.enqueue(encoder.encode(`event: stream.truncated\ndata: ${JSON.stringify({ lastSeq: seq })}\n\n`));
                break;
              }
              if (sawDone) break;
              const current = turns.get(turn.id);
              if (current && (current.status === "completed" || current.status === "failed" || current.status === "cancelled" || current.status === "interrupted")) {
                if (events.length === 0) break;
              }
              if (Date.now() - lastPing > 20_000) {
                controller.enqueue(encoder.encode(": ping\n\n"));
                lastPing = Date.now();
              }
              // R-26: push — wake as soon as the worker appends an event; adaptive polling
              // fallback (100 ms while the turn is active, 500 ms otherwise).
              const active = current && (current.status === "queued" || current.status === "running" || current.status === "waiting_approval");
              await waitForTurnEvent(store, turn.id, active ? 100 : 500);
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

  app.get("/:id/settings", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      return c.json({ ok: true, conversation: conv, role: conversations.role(conv.id, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id/settings", async (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const convRole = conversations.role(conv.id, user.id);
      if (convRole !== "owner" && user.role !== "owner" && user.role !== "admin") throw new AppError(403, "conversation_manage_forbidden");
      const parsed = z.object({
        title: z.string().max(120).optional(),
        aiMode: z.enum(["always", "mention_only", "silent"]).optional(),
        passiveContext: z.boolean().optional(),
        proactiveReminders: z.boolean().optional(),
        tokenBudgetDaily: z.number().int().nonnegative().optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
        roomIcon: z.string().trim().max(8).optional(),
        roomDescription: z.string().trim().max(240).optional(),
        announcementsOnly: z.boolean().optional(),
      }).safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const settingsPatch = {
        ...parsed.data,
        ...(parsed.data.title ? { title: redactSecretTokens(parsed.data.title).text } : {}),
        ...(parsed.data.roomDescription ? { roomDescription: redactSecretTokens(parsed.data.roomDescription).text } : {}),
      };
      const updated = store.updateConversationSettings(conv.id, user.tenantId, settingsPatch);
      if (!updated) throw new AppError(404, "conversation_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "conversation.settings.update", targetType: "conversation", targetId: conv.id, meta: settingsPatch });
      return c.json({ ok: true, conversation: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id/messages/:messageId", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const message = store.getMessage(c.req.param("messageId"));
      if (!message || message.conversationId !== conv.id) throw new AppError(404, "message_not_found");
      const convRole = conversations.role(conv.id, user.id);
      const isPersonalOwner = conv.kind !== "group" && conv.userId === user.id;
      const canDelete = isPersonalOwner || user.role === "owner" || user.role === "admin" || convRole === "owner" || (message.authorId === user.id && convRole !== "viewer" && convRole !== null);
      if (!canDelete) throw new AppError(403, "conversation_manage_forbidden");
      const deleted = store.softDeleteMessage({ messageId: message.id, tenantId: user.tenantId, actorId: user.id });
      if (!deleted) throw new AppError(404, "message_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const convRole = conversations.role(conv.id, user.id);
      if (convRole !== "owner" && user.role !== "owner" && user.role !== "admin") throw new AppError(403, "conversation_manage_forbidden");
      const updated = store.updateConversationSettings(conv.id, user.tenantId, { archived: true });
      if (!updated) throw new AppError(404, "conversation_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "conversation.archive", targetType: "conversation", targetId: conv.id });
      return c.json({ ok: true, archived: true, conversation: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/messages/:messageId/regenerate", async (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const convRole = conversations.role(conv.id, user.id);
      if (user.role === "viewer" || convRole === "viewer") throw new AppError(403, "conversation_read_only");
      if (convRole === null && store.grantPermission({ tenantId: user.tenantId, resourceType: "chat", resourceId: conv.id, subjectId: user.id }) !== "read_write") throw new AppError(403, "conversation_read_only");
      const active = activeTurn(conv.id);
      if (active) throw new AppError(409, "turn_active");
      const target = store.getMessage(c.req.param("messageId"));
      if (!target || target.conversationId !== conv.id || target.role !== "assistant") throw new AppError(404, "message_not_found");
      const all = store.listMessages(conv.id, { limit: 200 });
      if (all.length === 0 || all[all.length - 1]?.id !== target.id) throw new AppError(409, "message_not_last");
      let previousUser: (typeof all)[number] | undefined;
      for (let i = all.length - 2; i >= 0; i--) {
        if (all[i]?.role === "user") { previousUser = all[i]; break; }
      }
      if (!previousUser) throw new AppError(400, "previous_message_not_found");
      const parsed = z.object({ dialogueMode: z.enum(["chat", "agent", "auto"]).optional() }).safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      store.deleteMessage(target.id);
      const created = turns.create({
        conversationId: conv.id,
        userId: user.id,
        tenantId: user.tenantId,
        channel: conv.channel,
        sessionId: c.get("appSession")?.id,
        idempotencyKey: `regen-${crypto.randomUUID()}`,
        ...(parsed.data.dialogueMode ? { mode: parsed.data.dialogueMode } : {}),
      });
      turns.appendEvent(created.turn.id, "turn.queued", { conversationId: conv.id, mode: "normal", ...(parsed.data.dialogueMode ? { dialogueMode: parsed.data.dialogueMode } : {}) });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.regenerated", targetType: "turn", targetId: created.turn.id, meta: { messageId: target.id } });
      return c.json({ ok: true, turnId: created.turn.id, conversationId: conv.id, regeneratedFrom: target.id, userMessageId: previousUser.id }, 202);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/reminders", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      return c.json({ ok: true, reminders: store.listConversationReminders(user.tenantId, conv.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/reminders", async (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      const role = conversations.role(conv.id, user.id);
      if (user.role === "viewer" || role === "viewer") throw new AppError(403, "conversation_read_only");
      if (conv.proactiveReminders === false) throw new AppError(409, "chat_reminders_disabled");
      const parsed = z.object({ text: z.string().trim().min(1).max(1000), at: z.string().datetime(), timezone: z.string().max(80).optional() }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const reminder = store.createReminder({
        tenantId: user.tenantId,
        userId: user.id,
        createdBy: user.id,
        conversationId: conv.id,
        scope: "chat",
        text: parsed.data.text,
        schedule: { kind: "once", at: parsed.data.at },
        ...(parsed.data.timezone ? { timezone: parsed.data.timezone } : {}),
        channel: "both",
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "chat.reminder.create", targetType: "reminder", targetId: reminder.id, meta: { conversationId: conv.id } });
      return c.json({ ok: true, reminder }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/events", (c) => {
    try {
      const user = appUser(c);
      const conv = conversations.get(c.req.param("id"));
      if (!conv || conv.tenantId !== user.tenantId || !conversations.canAccess(conv.id, user.tenantId, user.id)) throw new AppError(404, "conversation_not_found");
      // R-26: the conversation event stream has the same per-user connection limit as the turn stream.
      const streamKey = `${user.id}:events`;
      const activeCount = activeStreams.get(streamKey) ?? 0;
      if (activeCount >= maxStreamsPerUser) {
        return c.json({ ok: false, error: "too_many_streams" }, 429);
      }
      activeStreams.set(streamKey, activeCount + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        const left = (activeStreams.get(streamKey) ?? 1) - 1;
        if (left <= 0) activeStreams.delete(streamKey);
        else activeStreams.set(streamKey, left);
      };
      const initialSeq = resolveInitialEventSeq(c.req.query("afterSeq"), c.req.header("Last-Event-ID"));
      const encoder = new TextEncoder();
      let closed = false;
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          let seq = initialSeq;
          let lastPing = Date.now();
          controller.enqueue(encoder.encode("retry: 2000\n\n"));
          try {
            while (!closed) {
              if (conv.kind === "group" && !getRoomAccess(store, user, conv.id)) {
                controller.enqueue(encoder.encode("event: room.access_revoked\ndata: {}\n\n"));
                break;
              }
              const events = store.listConversationEvents(conv.id, seq);
              for (const event of events) {
                if (conv.kind === "group" && !getRoomAccess(store, user, conv.id)) {
                  controller.enqueue(encoder.encode("event: room.access_revoked\ndata: {}\n\n"));
                  closed = true;
                  break;
                }
                controller.enqueue(encoder.encode(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`));
                seq = event.seq;
              }
              if (closed) break;
              if (Date.now() - lastPing > 20_000) {
                controller.enqueue(encoder.encode(": ping\n\n"));
                lastPing = Date.now();
              }
              // R-26: push for conversation events; wake on append with a 500 ms fallback.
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
