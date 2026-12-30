import { Hono } from "hono";
import { z } from "zod";
import { captureSecretsInText, detectGrishaAddress, redactSecretTokens, type Message, type RoomMessage, type RoomAiMode } from "@griha/secretary-core";
import { AppSecretVault, captureAndStoreSecrets, createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { messageAttachment } from "../../app/media/attachment-meta.js";
import type { NoteMediaService } from "../../app/media/note-media.js";
import { keysEqual } from "../../auth.js";
import { enqueueRoomTelegramMirror, isRoomTelegramSyncEnabled, roomTelegramBridgeToken } from "../../app/rooms/telegram-bridge.js";
import { assertRoomAccess, assertRoomAction, assertSpaceAccess, canManageRoomAgent, getRoomAccess, isTenantAdmin } from "../../app/room-access.js";
import { notifyRoomMessage } from "../../app/rooms/notifications.js";
import { resolveInitialEventSeq } from "./chat.js";

const CreateRoomSchema = z.object({
  title: z.string().trim().min(1).max(80),
  icon: z.string().trim().max(8).optional(),
  description: z.string().trim().max(240).optional(),
  visibility: z.enum(["members", "space"]).optional(),
  postingMode: z.enum(["all_members", "owners_only"]).optional(),
  aiMode: z.enum(["off", "mention_only", "always"]).optional(),
  memberIds: z.array(z.string().min(1)).max(200).optional(),
});
const RoomAgentExampleSchema = z.object({
  when: z.string().trim().min(1).max(500),
  answer: z.string().trim().min(1).max(1000),
});
const RoomAgentProfileSchema = z.object({
  instructions: z.string().trim().max(3000).default(""),
  examples: z.array(RoomAgentExampleSchema).max(5).default([]),
  personaName: z.string().trim().max(80).optional(),
  personaAvatar: z.string().trim().max(500).refine((value) => /^https?:\/\/\S+$/.test(value) || value.length <= 16, "invalid_avatar").optional(),
  personaColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  personaIcon: z.string().trim().max(16).optional(),
  personaPublic: z.boolean().optional(),
});
const UpdateRoomSchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  icon: z.string().trim().max(8).optional(),
  description: z.string().trim().max(240).optional(),
  visibility: z.enum(["members", "space"]).optional(),
  postingMode: z.enum(["all_members", "owners_only"]).optional(),
  aiMode: z.enum(["off", "mention_only", "always"]).optional(),
});
const MemberSchema = z.object({
  userId: z.string().min(1),
  role: z.enum(["owner", "editor", "viewer"]).optional(),
});
const UpdateMemberSchema = z.object({ role: z.enum(["owner", "editor", "viewer"]) });
const MessageSchema = z.object({
  text: z.string().trim().max(20_000).optional(),
  replyToMessageId: z.string().min(1).optional(),
  attachments: z.array(z.object({ id: z.string().min(1) })).max(5).optional(),
  mentionedUserIds: z.array(z.string().min(1)).max(50).optional(),
  clientMessageId: z.string().max(120).optional(),
  mode: z.enum(["normal", "queue", "steer", "interrupt"]).optional(),
});
const InviteSchema = z.object({
  role: z.enum(["editor", "viewer"]),
  maxUses: z.number().int().min(1).max(1000).optional(),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});
const ReadSchema = z.object({
  seq: z.number().int().min(0).optional(),
  upToSeq: z.number().int().min(0).optional(),
  messageIds: z.array(z.string().min(1)).max(500).optional(),
  source: z.enum(["room_open", "viewport", "push_click", "read_all", "thread_open", "telegram_open"]).optional(),
});
const NotificationSettingsSchema = z.object({ mode: z.enum(["all", "mentions", "muted"]) });
const TelegramBindingSchema = z.object({
  chatId: z.string().trim().min(1).max(120).regex(/^(?:-?\d+|@[A-Za-z0-9_]{5,})$/, "invalid_chat_id"),
  mode: z.enum(["inbound", "outbound", "both"]).optional(),
});
const TelegramInboundSchema = z.object({
  roomId: z.string().min(1).optional(),
  chatId: z.string().min(1),
  telegramMessageId: z.string().trim().min(1).max(64),
  text: z.string().trim().min(1).max(20_000),
  authorName: z.string().trim().max(120).optional(),
});

function mapStoreError(error: unknown): never {
  const message = error instanceof Error ? error.message : "";
  if (message === "room_not_found") throw new AppError(404, "room_not_found");
  if (message === "user_not_in_space") throw new AppError(400, "user_not_in_space");
  if (message === "user_not_found") throw new AppError(404, "user_not_found");
  if (message === "direct_member_limit") throw new AppError(409, "direct_member_limit");
  if (message === "direct_self") throw new AppError(400, "direct_self");
  if (message === "attachment_not_found") throw new AppError(404, "attachment_not_found");
  if (message === "attachment_already_bound") throw new AppError(409, "attachment_already_bound");
  if (message === "telegram_chat_already_bound") throw new AppError(409, "telegram_chat_already_bound");
  throw error;
}

function resolveAuthorName(store: SecretaryStore, message: Message): string | undefined {
  const stored = typeof message.authorName === "string" ? message.authorName.trim() : "";
  if (stored) return stored;
  if (message.authorId) {
    const author = store.getUser(message.authorId);
    const name = author?.displayName?.trim();
    if (name) return name;
    if (message.authorId === "grisha") return "Гриша";
  }
  if (message.authorType === "assistant") return "Гриша";
  return undefined;
}

function toRoomMessage(store: SecretaryStore, message: Message, mentionedUserIds?: string[]): RoomMessage {
  const authorName = resolveAuthorName(store, message);
  return {
    ...message,
    authorType: message.authorType ?? "user",
    ...(authorName ? { authorName } : {}),
    ...(mentionedUserIds?.length ? { mentionedUserIds } : {}),
  };
}

function activeTurn(store: SecretaryStore, conversationId: string) {
  return store
    .listTurns(conversationId, 50)
    .find((turn) => turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval");
}

export function createSpaceRoomRoutes(
  store: SecretaryStore,
  _repositories: Repositories = createSqliteRepositories(store),
): Hono {
  const app = new Hono();

  app.get("/:spaceId/rooms", (c) => {
    try {
      const user = appUser(c);
      assertSpaceAccess(store, user, c.req.param("spaceId"), "read");
      const includeArchived = c.req.query("includeArchived") === "1" || c.req.query("includeArchived") === "true";
      const rooms = store.listRoomsForUser({
        tenantId: user.tenantId,
        spaceId: c.req.param("spaceId"),
        userId: user.id,
        includeArchived,
      });
      const decorated = rooms.map((room) => {
        const profile = store.getRoomAgentProfile(String((room as unknown as Record<string, unknown>).id ?? ""), user.tenantId);
        if (!profile?.personaName && !profile?.personaAvatar && !profile?.personaColor && !profile?.personaIcon) return room;
        return {
          ...room,
          persona: {
            ...(profile.personaName ? { name: profile.personaName } : {}),
            ...(profile.personaAvatar ? { avatar: profile.personaAvatar } : {}),
            ...(profile.personaColor ? { color: profile.personaColor } : {}),
            ...(profile.personaIcon ? { icon: profile.personaIcon } : {}),
          },
        };
      });
      return c.json({ ok: true, rooms: decorated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:spaceId/rooms", async (c) => {
    try {
    const user = appUser(c);
    assertSpaceAccess(store, user, c.req.param("spaceId"), "create_room");
    if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
    const parsed = CreateRoomSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const room = store.createRoom({
        tenantId: user.tenantId,
        spaceId: c.req.param("spaceId"),
        creatorId: user.id,
        title: redactSecretTokens(parsed.data.title).text,
        ...(parsed.data.icon ? { icon: parsed.data.icon } : {}),
        ...(parsed.data.description ? { description: redactSecretTokens(parsed.data.description).text } : {}),
        ...(parsed.data.visibility ? { visibility: parsed.data.visibility } : {}),
        ...(parsed.data.postingMode ? { postingMode: parsed.data.postingMode } : {}),
        ...(parsed.data.aiMode ? { aiMode: parsed.data.aiMode } : {}),
        ...(parsed.data.memberIds ? { memberIds: parsed.data.memberIds } : {}),
      });
      return c.json({ ok: true, room }, 201);
    } catch (error) {
      try {
        mapStoreError(error);
      } catch (mapped) {
        return appErrorResponse(mapped);
      }
    }
  });

  app.post("/:spaceId/direct", async (c) => {
    try {
    const user = appUser(c);
    assertSpaceAccess(store, user, c.req.param("spaceId"), "create_room");
    if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
    const parsed = z.object({ userId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const result = store.findOrCreateDirectRoom({ tenantId: user.tenantId, spaceId: c.req.param("spaceId"), creatorId: user.id, targetUserId: parsed.data.userId });
      return c.json({ ok: true, room: result.room, created: result.created });
    } catch (error) {
      try {
        mapStoreError(error);
      } catch (mapped) {
        return appErrorResponse(mapped);
      }
    }
  });

  app.post("/:spaceId/room-templates", async (c) => {
    try {
    const user = appUser(c);
    assertSpaceAccess(store, user, c.req.param("spaceId"), "create_room");
    if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
    const parsed = z.object({ template: z.enum(["business", "family", "personal"]) }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const rooms = store.createDefaultRoomsForSpace({
        tenantId: user.tenantId,
        spaceId: c.req.param("spaceId"),
        creatorId: user.id,
        template: parsed.data.template,
      });
      return c.json({ ok: true, rooms });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}

export function createRoomRoutes(
  store: SecretaryStore,
  _repositories: Repositories = createSqliteRepositories(store),
  options: { noteMedia?: NoteMediaService; secretVault?: AppSecretVault } = {},
): Hono {
  const app = new Hono();
  const secretVault = options.secretVault ?? new AppSecretVault(store);
  const activeStreams = new Map<string, number>();
  const maxStreamsPerUser = Math.max(1, Number(process.env.GRIHA_APP_MAX_SSE_PER_USER ?? 5) || 5);

  app.post("/bridge/inbound", async (c) => {
    try {
      if (!isRoomTelegramSyncEnabled()) throw new AppError(404, "not_found");
      const expected = roomTelegramBridgeToken();
      if (!expected) throw new AppError(503, "room_bridge_not_configured");
      const auth = c.req.header("Authorization") ?? "";
      const provided = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
      if (!provided || !keysEqual(provided, expected)) throw new AppError(401, "unauthorized");
      const parsed = TelegramInboundSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const binding = parsed.data.roomId
        ? store.getRoomTelegramBinding(parsed.data.roomId)
        : store.getRoomTelegramBindingByChat(parsed.data.chatId);
      if (!binding || binding.chatId !== parsed.data.chatId || (binding.mode !== "inbound" && binding.mode !== "both")) {
        throw new AppError(404, "room_not_found");
      }
      const room = store.getRoom(binding.roomId, binding.tenantId);
      if (!room || room.archivedAt) throw new AppError(404, "room_not_found");
      const idempotencyKey = `telegram:${parsed.data.chatId}:${parsed.data.telegramMessageId}`;
      const saved = store.appendMessage({
        conversationId: room.id,
        role: "user",
        authorType: "telegram",
        ...(parsed.data.authorName ? { authorName: parsed.data.authorName } : {}),
        content: parsed.data.text,
        addressedToAi: false,
        idempotencyKey,
      });
      store.recordRoomTelegramInbound({
        tenantId: binding.tenantId,
        roomId: room.id,
        chatId: binding.chatId,
        telegramMessageId: parsed.data.telegramMessageId,
        messageId: saved.id,
      });
      notifyRoomMessage(store, {
        tenantId: binding.tenantId,
        room,
        message: toRoomMessage(store, saved),
        ...(parsed.data.authorName ? { actorDisplayName: parsed.data.authorName } : {}),
      });
      return c.json({ ok: true, roomId: room.id, message: toRoomMessage(store, saved) }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/telegram", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      return c.json({
        ok: true,
        enabled: isRoomTelegramSyncEnabled(),
        binding: store.getRoomTelegramBinding(access.room.id, user.tenantId),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id/telegram", async (c) => {
    try {
      if (!isRoomTelegramSyncEnabled()) throw new AppError(404, "not_found");
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "manage_room");
      const parsed = TelegramBindingSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const binding = store.upsertRoomTelegramBinding({
        roomId: access.room.id,
        tenantId: user.tenantId,
        chatId: parsed.data.chatId,
        mode: parsed.data.mode ?? "inbound",
        createdBy: user.id,
      });
      store.appendConversationEvent(access.room.id, "room.telegram.updated", { roomId: access.room.id, chatId: binding.chatId, mode: binding.mode });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "room.telegram.bind", targetType: "room", targetId: access.room.id, meta: { chatId: binding.chatId, mode: binding.mode } });
      return c.json({ ok: true, binding });
    } catch (error) {
      try {
        mapStoreError(error);
      } catch (mapped) {
        return appErrorResponse(mapped);
      }
    }
  });

  app.delete("/:id/telegram", (c) => {
    try {
      if (!isRoomTelegramSyncEnabled()) throw new AppError(404, "not_found");
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "manage_room");
      const unbound = store.deleteRoomTelegramBinding(access.room.id, user.tenantId);
      if (unbound) {
        store.appendConversationEvent(access.room.id, "room.telegram.unbound", { roomId: access.room.id });
        store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "room.telegram.unbind", targetType: "room", targetId: access.room.id });
      }
      return c.json({ ok: true, unbound });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const profile = store.getRoomAgentProfile(access.room.id, user.tenantId);
      const persona = profile && (profile.personaName || profile.personaAvatar || profile.personaColor || profile.personaIcon)
        ? {
            ...(profile.personaName ? { name: profile.personaName } : {}),
            ...(profile.personaAvatar ? { avatar: profile.personaAvatar } : {}),
            ...(profile.personaColor ? { color: profile.personaColor } : {}),
            ...(profile.personaIcon ? { icon: profile.personaIcon } : {}),
          }
        : undefined;
      return c.json({
        ok: true,
        room: persona ? { ...access.room, persona } : access.room,
        access: {
          role: access.roomRole,
          spaceRole: access.spaceRole,
          canPostRoot: access.canPostRoot,
          canReply: access.canReply,
          canManageMembers: access.canManageMembers,
          canManageRoom: access.canManageRoom,
          canManageAgent: canManageRoomAgent(access),
        },
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/agent-profile", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const profile = store.getRoomAgentProfile(access.room.id, user.tenantId) ?? {
        roomId: access.room.id,
        tenantId: user.tenantId,
        instructions: "",
        examples: [],
        personaPublic: false,
        updatedAt: "",
      };
      return c.json({ ok: true, profile, canEdit: canManageRoomAgent(access) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.put("/:id/agent-profile", async (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      if (!canManageRoomAgent(access)) throw new AppError(403, "room_manage_forbidden");
      const parsed = RoomAgentProfileSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.personaPublic === true && !store.hasUserCapability(user, "persona.manage")) throw new AppError(403, "capability_denied");
      const instructions = redactSecretTokens(parsed.data.instructions).text;
      const examples = parsed.data.examples.map((example) => ({
        when: redactSecretTokens(example.when).text,
        answer: redactSecretTokens(example.answer).text,
      }));
      const profile = store.upsertRoomAgentProfile({
        roomId: access.room.id,
        tenantId: user.tenantId,
        instructions,
        examples,
        updatedBy: user.id,
        ...(parsed.data.personaName !== undefined ? { personaName: parsed.data.personaName } : {}),
        ...(parsed.data.personaAvatar !== undefined ? { personaAvatar: parsed.data.personaAvatar } : {}),
        ...(parsed.data.personaColor !== undefined ? { personaColor: parsed.data.personaColor } : {}),
        ...(parsed.data.personaIcon !== undefined ? { personaIcon: parsed.data.personaIcon } : {}),
        ...(parsed.data.personaPublic !== undefined ? { personaPublic: parsed.data.personaPublic } : {}),
      });
      store.appendConversationEvent(access.room.id, "room.agent.updated", {
        roomId: access.room.id,
        instructionsChars: instructions.length,
        examplesCount: examples.length,
      });
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "room.agent_profile.updated",
        targetType: "room",
        targetId: access.room.id,
        meta: { instructionsChars: instructions.length, examplesCount: examples.length },
      });
      return c.json({ ok: true, profile, canEdit: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "manage_room");
      const parsed = UpdateRoomSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const room = store.updateRoom(access.room.id, user.tenantId, {
        ...(parsed.data.title !== undefined ? { title: redactSecretTokens(parsed.data.title).text } : {}),
        ...(parsed.data.icon !== undefined ? { icon: parsed.data.icon } : {}),
        ...(parsed.data.description !== undefined ? { description: redactSecretTokens(parsed.data.description).text } : {}),
        ...(parsed.data.visibility !== undefined ? { visibility: parsed.data.visibility } : {}),
        ...(parsed.data.postingMode !== undefined ? { postingMode: parsed.data.postingMode } : {}),
        ...(parsed.data.aiMode !== undefined ? { aiMode: parsed.data.aiMode as RoomAiMode } : {}),
      });
      if (!room) throw new AppError(404, "room_not_found");
      store.appendConversationEvent(room.id, "room.updated", { roomId: room.id, changed: Object.keys(parsed.data) });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "room.updated", targetType: "room", targetId: room.id, meta: parsed.data });
      return c.json({ ok: true, room });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const allowed = access.roomRole === "owner" || access.spaceRole === "space_owner" || access.spaceRole === "space_admin";
      if (!allowed) throw new AppError(403, "room_manage_forbidden");
      const archived = store.archiveRoom(access.room.id, user.tenantId, user.id);
      if (!archived) throw new AppError(404, "room_not_found");
      return c.json({ ok: true, archived: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/leave", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const result = store.leaveRoom({ roomId: access.room.id, tenantId: user.tenantId, userId: user.id });
      if (!result.ok) {
        if (result.reason === "last_owner") throw new AppError(409, "last_room_owner");
        throw new AppError(404, "room_not_found");
      }
      return c.json({ ok: true, ...(result.archived ? { archived: true } : {}) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/members", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const members = store.listRoomMembers(access.room.id).map((member) => {
        const canSeeTelegramIds = access.roomRole === "owner" || access.spaceRole === "space_owner" || access.spaceRole === "space_admin" || member.userId === user.id;
        if (canSeeTelegramIds) return member;
        const { telegramId: _telegramId, ...rest } = member;
        return rest;
      });
      return c.json({ ok: true, members, role: access.roomRole });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/members", async (c) => {
    try {
      const user = appUser(c);
      const readAccess = assertRoomAccess(store, user, c.req.param("id"), "read");
      if (readAccess.room.type === "direct") throw new AppError(409, "direct_member_limit");
      const access = assertRoomAction(readAccess, "manage_members");
      if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
      const parsed = MemberSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const member = store.addRoomMember({
        roomId: access.room.id,
        tenantId: user.tenantId,
        userId: parsed.data.userId,
        role: parsed.data.role ?? "editor",
        addedBy: user.id,
      });
      return c.json({ ok: true, member }, 201);
    } catch (error) {
      try {
        mapStoreError(error);
      } catch (mapped) {
        return appErrorResponse(mapped);
      }
    }
  });

  app.patch("/:id/members/:userId", async (c) => {
    try {
      const user = appUser(c);
      const readAccess = assertRoomAccess(store, user, c.req.param("id"), "read");
      if (readAccess.room.type === "direct") throw new AppError(409, "direct_member_limit");
      const access = assertRoomAction(readAccess, "manage_members");
      if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
      const parsed = UpdateMemberSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const targetId = c.req.param("userId");
      const existing = store.getRoomMember(access.room.id, targetId);
      if (!existing) throw new AppError(404, "member_not_found");
      const updated = store.updateRoomMemberRole({ roomId: access.room.id, tenantId: user.tenantId, userId: targetId, role: parsed.data.role });
      if (!updated) throw new AppError(409, "last_room_owner");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "room.member.role", targetType: "room", targetId: access.room.id, meta: { userId: targetId, role: parsed.data.role } });
      return c.json({ ok: true, member: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id/members/:userId", (c) => {
    try {
      const user = appUser(c);
      const readAccess = assertRoomAccess(store, user, c.req.param("id"), "read");
      if (readAccess.room.type === "direct") throw new AppError(409, "direct_member");
      const access = assertRoomAction(readAccess, "manage_members");
      if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
      const targetId = c.req.param("userId");
      const result = store.removeRoomMember({ roomId: access.room.id, tenantId: user.tenantId, actorId: user.id, userId: targetId });
      if (!result.ok) {
        if (result.reason === "last_owner") throw new AppError(409, "last_room_owner");
        if (result.reason === "direct_member") throw new AppError(409, "direct_member");
        throw new AppError(404, "member_not_found");
      }
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/messages", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const limitRaw = Number(c.req.query("limit") ?? "50");
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 200) : 50;
      const before = c.req.query("before");
      const rootOnly = c.req.query("rootOnly") === "0" || c.req.query("rootOnly") === "false" ? false : true;
      const lastEventSeq = store.latestConversationEventSeq(access.room.id);
      const fetched = store.listRoomMessages({ roomId: access.room.id, limit: limit + 1, ...(before ? { before } : {}), rootOnly });
      const hasMore = fetched.length > limit;
      const messages = (hasMore ? fetched.slice(fetched.length - limit) : fetched)
        .map((message) => toRoomMessage(store, message, message.mentionedUserIds));
      return c.json({ ok: true, messages, hasMore, lastEventSeq });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/messages/:messageId/thread", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const target = store.getMessage(c.req.param("messageId"));
      if (!target || target.conversationId !== access.room.id) throw new AppError(404, "message_not_found");
      const rootId = target.threadRootId ?? target.id;
      const root = store.getMessage(rootId);
      if (!root || root.conversationId !== access.room.id) throw new AppError(404, "message_not_found");
      const limitRaw = Number(c.req.query("limit") ?? "200");
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 500) : 200;
      const fetched = store.listThreadRepliesForRoom(rootId, limit + 1);
      const hasMore = fetched.length > limit;
      const replies = (hasMore ? fetched.slice(0, limit) : fetched)
        .map((message) => toRoomMessage(store, message, message.mentionedUserIds));
      return c.json({
        ok: true,
        root: toRoomMessage(store, root),
        replies,
        hasMore,
        replyCount: store.countThreadReplies(rootId),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/messages", async (c) => {
    try {
      const user = appUser(c);
      const roomId = c.req.param("id");
      const access = assertRoomAccess(store, user, roomId, "read");
      const parsed = MessageSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const textRaw = parsed.data.text ?? "";
      const attachmentIds = (parsed.data.attachments ?? []).map((item) => item.id);
      if (!textRaw && attachmentIds.length === 0) throw new AppError(400, "validation_error");
      const replyToMessageId = parsed.data.replyToMessageId;
      const parent = replyToMessageId ? store.getMessage(replyToMessageId) : undefined;
      if (replyToMessageId && (!parent || parent.conversationId !== roomId)) throw new AppError(404, "reply_message_not_found");
      const effectiveAction = replyToMessageId ? "reply" : "post_root";
      const writeAccess = assertRoomAction(access, effectiveAction);
      if (user.role === "viewer" || writeAccess.roomRole === "viewer") throw new AppError(403, "conversation_read_only");
      const mentionedUserIds = [...new Set(parsed.data.mentionedUserIds ?? [])];
      for (const id of mentionedUserIds) {
        const target = store.getUser(id);
        if (!target || target.tenantId !== user.tenantId || !getRoomAccess(store, target, roomId)) {
          throw new AppError(400, "mentioned_user_not_found");
        }
      }
      let attachmentRecords = attachmentIds.map((id) => {
        const record = store.getAttachment(id);
        if (!record || record.tenantId !== user.tenantId || record.userId !== user.id || record.status === "deleted") throw new AppError(404, "attachment_not_found");
        if (record.status === "attached" && record.conversationId !== roomId) throw new AppError(409, "attachment_already_bound");
        return record;
      });
      const noteRecords = attachmentRecords.filter((record) => record.noteType);
      if (noteRecords.length > 0 && attachmentRecords.length > noteRecords.length) throw new AppError(400, "note_must_be_exclusive");
      if (noteRecords.length > 0 && textRaw) throw new AppError(400, "note_must_be_exclusive");
      const text = textRaw
        ? captureSecretsInText(textRaw).secrets.length > 0
          ? captureAndStoreSecrets({
              store,
              vault: secretVault,
              tenantId: user.tenantId,
              userId: user.id,
              text: textRaw,
              source: "pwa",
              persist: true,
            }).text
          : redactSecretTokens(textRaw).text
        : "";
      const replyToAssistant = Boolean(parent && parent.role === "assistant");
      let effectiveText = text;
      let noteAiReady = true;
      const shouldTranscribeNote = noteRecords.length > 0 && (
        writeAccess.room.aiMode === "always" ||
        (writeAccess.room.aiMode !== "off" && replyToAssistant) ||
        (writeAccess.room.aiMode === "mention_only" && (options.noteMedia?.shouldTranscribeRoomRoot() ?? false))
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
      const idempotencyKey = c.req.header("Idempotency-Key")?.trim() || parsed.data.clientMessageId || crypto.randomUUID();
      const mode = parsed.data.mode ?? "normal";
      const active = activeTurn(store, roomId);
      if (mode === "steer" && active) {
        const steer = store.addSteering(active.id, user.id, text);
        store.appendEvent(active.id, "steer.queued", { id: steer.id, text });
        return c.json({ ok: true, steered: true, turnId: active.id, conversationId: roomId, status: active.status }, 202);
      }
      if (mode === "interrupt") {
        for (const turn of store.listTurns(roomId, 50)) {
          if (turn.status === "queued" || turn.status === "running" || turn.status === "waiting_approval") store.cancelTurn(turn.id);
        }
      }
      const address = detectGrishaAddress(effectiveText);
      const addressed =
        noteRecords.length > 0 && !noteAiReady
          ? false
          : writeAccess.room.aiMode === "always" || (writeAccess.room.aiMode !== "off" && (address.addressed || replyToAssistant));
      const threadRootId = parent ? (parent.threadRootId ?? parent.id) : undefined;
      if (!addressed) {
        const message = store.runInTransaction(() => {
          const saved = store.appendMessage({
            conversationId: roomId,
            role: "user",
            authorId: user.id,
            authorType: "user",
            content: text,
            addressedToAi: false,
            idempotencyKey,
            ...(replyToMessageId ? { replyToMessageId } : {}),
            ...(messageAttachments.length ? { attachments: messageAttachments } : {}),
            ...(mentionedUserIds.length ? { mentionedUserIds } : {}),
          });
          if (attachmentIds.length) store.bindRoomAttachments({ tenantId: user.tenantId, roomId, messageId: saved.id, uploaderId: user.id, attachmentIds });
          return saved;
        });
        enqueueRoomTelegramMirror(store, writeAccess.room, message);
        notifyRoomMessage(store, {
          tenantId: user.tenantId,
          room: { ...writeAccess.room, tenantId: user.tenantId },
          message: toRoomMessage(store, message, mentionedUserIds),
          actorUserId: user.id,
          ...(user.displayName ? { actorDisplayName: user.displayName } : {}),
          ...(message.threadRootId ? { threadRootId: message.threadRootId } : {}),
          mentionedUserIds,
        });
        return c.json({ ok: true, stored: true, aiTriggered: false, conversationId: roomId, message: toRoomMessage(store, message, mentionedUserIds) }, 202);
      }
      const result = store.runInTransaction(() => {
        const created = store.createTurn({
          conversationId: roomId,
          userId: user.id,
          tenantId: user.tenantId,
          channel: "pwa",
          idempotencyKey,
          ...(c.get("appSession")?.id ? { sessionId: c.get("appSession")!.id } : {}),
          ...(threadRootId ? { threadRootId } : {}),
        });
        const stored = store.appendMessage({
          conversationId: roomId,
          turnId: created.turn.id,
          role: "user",
          authorId: user.id,
          authorType: "user",
          content: text,
          addressedToAi: true,
          idempotencyKey,
          ...(replyToMessageId ? { replyToMessageId } : {}),
          ...(messageAttachments.length ? { attachments: messageAttachments } : {}),
          ...(mentionedUserIds.length ? { mentionedUserIds } : {}),
        });
        if (attachmentIds.length) store.bindRoomAttachments({ tenantId: user.tenantId, roomId, messageId: stored.id, uploaderId: user.id, attachmentIds });
        if (created.created) {
          store.appendEvent(created.turn.id, "turn.queued", { conversationId: roomId, mode, ...(threadRootId ? { threadRootId } : {}) });
          store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "turn.created", targetType: "turn", targetId: created.turn.id, meta: { roomId } });
        }
        return { created, stored };
      });
      const { created, stored } = result;
      enqueueRoomTelegramMirror(store, writeAccess.room, stored);
      notifyRoomMessage(store, {
        tenantId: user.tenantId,
        room: { ...writeAccess.room, tenantId: user.tenantId },
        message: toRoomMessage(store, stored, mentionedUserIds),
        actorUserId: user.id,
        ...(user.displayName ? { actorDisplayName: user.displayName } : {}),
        ...(stored.threadRootId ? { threadRootId: stored.threadRootId } : {}),
        mentionedUserIds,
      });
      return c.json({
        ok: true,
        stored: true,
        aiTriggered: true,
        turnId: created.turn.id,
        conversationId: roomId,
        status: created.turn.status,
        idempotent: !created.created,
        queued: Boolean(active && mode !== "interrupt"),
        message: toRoomMessage(store, stored, mentionedUserIds),
      }, 202);
    } catch (error) {
      try {
        mapStoreError(error);
      } catch (mapped) {
        return appErrorResponse(mapped);
      }
    }
  });

  app.delete("/:id/messages/:messageId", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const message = store.getMessage(c.req.param("messageId"));
      if (!message || message.conversationId !== access.room.id) throw new AppError(404, "message_not_found");
      const allowed = access.roomRole === "owner" || (access.roomRole === "editor" && message.authorId === user.id);
      if (!allowed) throw new AppError(403, "room_manage_forbidden");
      const deleted = store.softDeleteMessage({ messageId: message.id, tenantId: user.tenantId, actorId: user.id });
      if (!deleted) throw new AppError(404, "message_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/read", async (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const parsed = ReadSchema.safeParse(await c.req.json().catch(() => ({})));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const seq = parsed.data.upToSeq ?? parsed.data.seq;
      const state = store.markRoomRead({
        roomId: access.room.id,
        tenantId: user.tenantId,
        userId: user.id,
        ...(seq !== undefined ? { seq } : {}),
        ...(parsed.data.messageIds !== undefined ? { messageIds: parsed.data.messageIds } : {}),
        ...(parsed.data.source ? { source: parsed.data.source } : {}),
      });
      return c.json({ ok: true, lastReadSeq: state.lastReadSeq, summary: store.getNotificationSummary(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id/notification-settings", async (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const parsed = NotificationSettingsSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const state = store.upsertRoomUserState({
        roomId: access.room.id,
        tenantId: user.tenantId,
        userId: user.id,
        notificationMode: parsed.data.mode,
      });
      return c.json({ ok: true, state });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/invites", async (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "manage_members");
      if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
      const parsed = InviteSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const ttlMs = (parsed.data.expiresInDays ?? 7) * 86_400_000;
      const created = store.createRoomInvite({
        tenantId: user.tenantId,
        spaceId: access.room.spaceId,
        roomId: access.room.id,
        createdBy: user.id,
        role: parsed.data.role,
        ttlMs,
        ...(parsed.data.maxUses !== undefined ? { maxUses: parsed.data.maxUses } : {}),
      });
      return c.json({ ok: true, invite: created.invite, token: created.token, url: created.url }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/invites", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "manage_members");
      if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
      return c.json({ ok: true, invites: store.listRoomInvites(access.room.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id/invites/:inviteId", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "manage_members");
      if (!isTenantAdmin(user)) throw new AppError(403, "room_manage_forbidden");
      const revoked = store.revokeRoomInvite({ roomId: access.room.id, inviteId: c.req.param("inviteId"), actorId: user.id });
      if (!revoked) throw new AppError(404, "room_invite_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/events", (c) => {
    try {
      const user = appUser(c);
      const access = assertRoomAccess(store, user, c.req.param("id"), "read");
      const streamKey = `${user.id}:room-events`;
      const activeCount = activeStreams.get(streamKey) ?? 0;
      if (activeCount >= maxStreamsPerUser) return c.json({ ok: false, error: "too_many_streams" }, 429);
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
      let wake: (() => void) | null = null;
      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          let seq = initialSeq;
          let lastPing = Date.now();
          controller.enqueue(encoder.encode("retry: 2000\n\n"));
          try {
            while (!closed) {
              if (!getRoomAccess(store, user, access.room.id)) {
                controller.enqueue(encoder.encode("event: room.access_revoked\ndata: {}\n\n"));
                closed = true;
                break;
              }
              const events = store.listConversationEvents(access.room.id, seq);
              for (const event of events) {
                if (!getRoomAccess(store, user, access.room.id)) {
                  controller.enqueue(encoder.encode("event: room.access_revoked\ndata: {}\n\n"));
                  closed = true;
                  break;
                }
                const isReadEvent = event.type === "room.read.updated";
                const readUserId = typeof event.payload.userId === "string" ? event.payload.userId : "";
                if (!isReadEvent || readUserId === user.id) {
                  controller.enqueue(encoder.encode(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`));
                }
                seq = event.seq;
              }
              if (closed) break;
              if (Date.now() - lastPing > 20_000) {
                controller.enqueue(encoder.encode(": ping\n\n"));
                lastPing = Date.now();
              }
              if (events.length === 0) {
                await new Promise<void>((resolve) => {
                  let settled = false;
                  const finish = () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    unsubscribe();
                    if (wake === finish) wake = null;
                    resolve();
                  };
                  wake = finish;
                  const timer = setTimeout(finish, 500);
                  const unsubscribe = store.onConversationEvent(access.room.id, finish);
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
          wake?.();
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

export function createRoomInviteRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.post("/:token/accept", (c) => {
    try {
      const user = appUser(c);
      const result = store.redeemRoomInvite({ token: c.req.param("token"), userId: user.id, tenantId: user.tenantId });
      return c.json({ ok: true, room: result.room, alreadyMember: result.alreadyMember, spaceMembershipCreated: result.spaceMembershipCreated });
    } catch (error) {
      if (error instanceof Error && error.message === "room_invite_invalid") return appErrorResponse(new AppError(410, "room_invite_invalid"));
      return appErrorResponse(error);
    }
  });
  return app;
}

export function createPersonaRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const personas = store.listTenantPersonaProfiles(user.tenantId).map((profile) => ({
        roomId: profile.roomId,
        name: profile.personaName,
        ...(profile.personaAvatar ? { avatar: profile.personaAvatar } : {}),
        ...(profile.personaColor ? { color: profile.personaColor } : {}),
        ...(profile.personaIcon ? { icon: profile.personaIcon } : {}),
        public: profile.personaPublic === true,
        updatedAt: profile.updatedAt,
      }));
      return c.json({ ok: true, personas });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
