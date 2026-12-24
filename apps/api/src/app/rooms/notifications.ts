import type { Room, RoomMessage } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";

export interface NotifyRoomMessageInput {
  tenantId: string;
  room: Room;
  message: RoomMessage;
  actorUserId?: string;
  actorDisplayName?: string;
  threadRootId?: string;
  mentionedUserIds?: string[];
}

function roomRecipients(store: SecretaryStore, room: Room): string[] {
  const recipients = new Set<string>();
  for (const member of store.listRoomMembers(room.id)) recipients.add(member.userId);
  if (room.visibility === "space") {
    for (const member of store.listSpaceMembers(room.spaceId)) {
      if (member.role !== "guest") recipients.add(member.userId);
    }
  }
  return [...recipients];
}

export function notifyRoomMessage(store: SecretaryStore, input: NotifyRoomMessageInput): number {
  const recipients = roomRecipients(store, input.room);
  const mentioned = new Set(input.mentionedUserIds ?? []);
  let threadParticipants: Set<string> | null = null;
  if (input.threadRootId) {
    threadParticipants = new Set<string>();
    const root = store.getMessage(input.threadRootId);
    if (root?.authorId) threadParticipants.add(root.authorId);
    for (const reply of store.listThreadReplies(input.threadRootId)) {
      if (reply.authorId) threadParticipants.add(reply.authorId);
    }
  }
  const title = `${input.room.icon ?? "💬"} ${input.room.title}`;
  const actorName = input.actorDisplayName ?? (input.message.authorType === "assistant" ? "Гриша" : "Сотрудник");
  let created = 0;
  for (const userId of recipients) {
    if (userId === input.actorUserId) continue;
    const state = store.getRoomUserState(input.room.id, input.tenantId, userId);
    if (state.notificationMode === "muted") continue;
    if (state.notificationMode === "mentions") {
      const isParticipant = threadParticipants?.has(userId) === true;
      if (!mentioned.has(userId) && !isParticipant) continue;
    }
    const url = `/app/?space=${encodeURIComponent(input.room.spaceId)}&room=${encodeURIComponent(input.room.id)}${input.threadRootId ? `&thread=${encodeURIComponent(input.threadRootId)}` : ""}`;
    const result = store.createNotification({
      tenantId: input.tenantId,
      userId,
      kind: "chat",
      channels: ["webpush"],
      payload: {
        title,
        body: `${actorName}: ${input.message.content.slice(0, 160)}`,
        url,
        tag: `room:${input.room.id}:${input.message.id}`,
        data: {
          spaceId: input.room.spaceId,
          roomId: input.room.id,
          messageId: input.message.id,
          ...(input.threadRootId ? { threadRootId: input.threadRootId } : {}),
          ...(input.message.authorId ? { authorId: input.message.authorId } : {}),
          ...(mentioned.has(userId) ? { mention: true } : {}),
        },
      },
      idempotencyKey: `chat:${input.message.id}:${userId}`,
    });
    if (result.created) created++;
  }
  return created;
}
