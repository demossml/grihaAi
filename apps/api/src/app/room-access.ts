import { resolveEffectiveRoomRole, type AttachmentRecord, type RoomAccess, type SpaceMember, type User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError } from "./errors.js";
import { secretaryRoomAccessError } from "./rooms/secretary-context.js";

export function isTenantAdmin(user: Pick<User, "role">): boolean {
  return user.role === "owner" || user.role === "admin";
}

export type SpaceAction = "read" | "create_room" | "manage";
export type RoomAction =
  | "read"
  | "post_root"
  | "reply"
  | "manage_members"
  | "manage_room"
  | "read_attachment";

export function getSpaceMembership(store: SecretaryStore, user: User, spaceId: string): SpaceMember | null {
  const space = store.getSpace(spaceId, user.tenantId);
  if (!space || space.archivedAt) return null;
  const membership = store.getSpaceMembership(spaceId, user.id);
  return membership && membership.tenantId === user.tenantId ? membership : null;
}

export function assertSpaceAccess(store: SecretaryStore, user: User, spaceId: string, action: SpaceAction): SpaceMember {
  const space = store.getSpace(spaceId, user.tenantId);
  const membership = space && !space.archivedAt ? store.getSpaceMembership(spaceId, user.id) : null;
  if (!space || !membership || membership.tenantId !== user.tenantId) throw new AppError(404, "space_not_found");
  if (action === "read") return membership;
  if (action === "create_room") {
    if (membership.role === "space_owner" || membership.role === "space_admin" || membership.role === "member") return membership;
    throw new AppError(403, "space_room_create_forbidden");
  }
  if (membership.role !== "space_owner" && membership.role !== "space_admin") throw new AppError(403, "space_manage_forbidden");
  return membership;
}

export function getRoomAccess(store: SecretaryStore, user: User, roomId: string): RoomAccess | null {
  const context = store.getRoomAccessContext(roomId, user.tenantId, user.id);
  if (!context) return null;
  const { room, space, membership, explicitRole: explicitRoomRole } = context;
  if (room.tenantId !== user.tenantId || !room.spaceId) return null;
  const roomRole = resolveEffectiveRoomRole({
    roomVisibility: room.visibility,
    space,
    spaceRole: membership.role,
    explicitRole: explicitRoomRole,
  });
  if (!roomRole) return null;
  const archived = Boolean(room.archivedAt);
  const canPostRoot = !archived && (roomRole === "owner" || (roomRole === "editor" && room.postingMode === "all_members"));
  const canReply = !archived && (roomRole === "owner" || roomRole === "editor");
  return {
    user,
    space,
    room,
    spaceRole: membership.role,
    roomRole,
    explicitRoomRole,
    canRead: true,
    canPostRoot,
    canReply,
    canManageMembers: !archived && roomRole === "owner",
    canManageRoom: roomRole === "owner",
  };
}

export function canManageRoomAgent(access: RoomAccess): boolean {
  if (access.room.archivedAt) return false;
  return access.canManageRoom || access.spaceRole === "space_owner" || access.spaceRole === "space_admin";
}

export function assertRoomAccess(store: SecretaryStore, user: User, roomId: string, action: RoomAction): RoomAccess {
  const access = getRoomAccess(store, user, roomId);
  if (!access) throw new AppError(404, "room_not_found");
  return assertRoomAction(access, action);
}

export function assertRoomAction(access: RoomAccess, action: RoomAction): RoomAccess {
  if (action === "read" || action === "read_attachment") return access;
  if (action === "post_root" || action === "reply") {
    if (access.room.archivedAt) throw new AppError(409, "room_archived");
    if (action === "post_root") {
      if (!access.canPostRoot) {
        if (access.roomRole === "viewer") throw new AppError(403, "conversation_read_only");
        throw new AppError(403, "room_owners_only");
      }
      return access;
    }
    if (!access.canReply) throw new AppError(403, "conversation_read_only");
    return access;
  }
  if (action === "manage_members") {
    if (!access.canManageMembers) throw new AppError(403, "room_manage_forbidden");
    return access;
  }
  if (action === "manage_room") {
    if (!access.canManageRoom) throw new AppError(403, "room_manage_forbidden");
    return access;
  }
  return access;
}

export function assertRoomAttachmentRead(
  store: SecretaryStore,
  user: User,
  attachmentId: string,
  options: { allowCrossRoom?: boolean } = {},
): AttachmentRecord {
  const attachment = store.getAttachment(attachmentId);
  if (!attachment || attachment.tenantId !== user.tenantId || attachment.status === "deleted") throw new AppError(404, "attachment_not_found");
  if (attachment.conversationId) {
    const conversation = store.getConversation(attachment.conversationId);
    if (conversation && conversation.tenantId === user.tenantId && conversation.kind !== "group") {
      if (!store.canAccessAttachment(attachment.id, user.tenantId, user.id)) throw new AppError(404, "attachment_not_found");
    } else {
      const roomAccess = conversation && conversation.tenantId === user.tenantId && conversation.kind === "group"
        ? getRoomAccess(store, user, attachment.conversationId)
        : null;
      if (!roomAccess) {
        // Owner with the explicit cross-room flag may read attachments of tenant
        // rooms without space membership (same read-only grant as /secretary/rooms).
        const crossRoomAllowed =
          options.allowCrossRoom !== false &&
          Boolean(attachment.messageId) &&
          secretaryRoomAccessError(store, user) === null &&
          store.getSecretaryRoom(attachment.conversationId, user.tenantId) !== null;
        if (!crossRoomAllowed) throw new AppError(404, "room_not_found");
        store.appendAudit({
          tenantId: user.tenantId,
          userId: user.id,
          action: "secretary.room_context.media",
          targetType: "attachment",
          targetId: attachment.id,
          meta: { roomId: attachment.conversationId, via: "attachment_download" },
        });
      }
    }
    if (attachment.messageId) {
      const message = store.getMessage(attachment.messageId);
      if (!message || message.conversationId !== attachment.conversationId || message.deletedAt) throw new AppError(404, "attachment_not_found");
    }
    return attachment;
  }
  if (attachment.userId === user.id) return attachment;
  const hasGrant = store.grantPermission({ tenantId: user.tenantId, resourceType: "file", resourceId: attachment.id, subjectId: user.id }) !== null;
  if (hasGrant) return attachment;
  if (store.canAccessAttachment(attachment.id, user.tenantId, user.id)) return attachment;
  throw new AppError(404, "attachment_not_found");
}
