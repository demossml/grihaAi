import type { AttachmentRecord, RoomAccess, RoomMemberRole, SpaceMember, User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError } from "./errors.js";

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
  const room = store.getRoom(roomId, user.tenantId);
  if (!room || room.tenantId !== user.tenantId || !room.spaceId) return null;
  const space = store.getSpace(room.spaceId, user.tenantId);
  if (!space || space.archivedAt) return null;
  const membership = store.getSpaceMembership(space.id, user.id);
  if (!membership || membership.tenantId !== user.tenantId) return null;
  const explicit = store.getRoomMember(room.id, user.id);
  const explicitRoomRole: RoomMemberRole | null = explicit ? explicit.role : null;
  const roomRole = store.getEffectiveRoomRole(room.id, user.id);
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

export function assertRoomAccess(store: SecretaryStore, user: User, roomId: string, action: RoomAction): RoomAccess {
  const access = getRoomAccess(store, user, roomId);
  if (!access) throw new AppError(404, "room_not_found");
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

export function assertRoomAttachmentRead(store: SecretaryStore, user: User, attachmentId: string): AttachmentRecord {
  const attachment = store.getAttachment(attachmentId);
  if (!attachment || attachment.tenantId !== user.tenantId) throw new AppError(404, "attachment_not_found");
  if (attachment.conversationId) {
    assertRoomAccess(store, user, attachment.conversationId, "read_attachment");
    if (attachment.messageId) {
      const message = store.getMessage(attachment.messageId);
      if (!message || message.conversationId !== attachment.conversationId) throw new AppError(404, "attachment_not_found");
    }
    return attachment;
  }
  if (attachment.userId === user.id) return attachment;
  const hasGrant = store.grantPermission({ tenantId: user.tenantId, resourceType: "file", resourceId: attachment.id, subjectId: user.id }) !== null;
  if (hasGrant) return attachment;
  if (store.canAccessAttachment(attachment.id, user.tenantId, user.id)) return attachment;
  throw new AppError(404, "attachment_not_found");
}
