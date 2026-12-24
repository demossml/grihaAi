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

function roomRecipients(store: SecretaryStore, room: Room, mentionedUserIds: string[]): string[] {
  const recipients = new Set<string>();
  for (const member of store.listRoomMembers(room.id)) recipients.add(member.userId);
  const space = store.getSpace(room.spaceId, room.tenantId);
  if (space) {
    const spaceMembers = store.listSpaceMembers(space.id);
    if (room.visibility === "space") {
      for (const member of spaceMembers) {
        if (member.role !== "guest") recipients.add(member.userId);
      }
    }
    if (space.settings.adminSeesAll) {
      for (const member of spaceMembers) {
        if (member.role === "space_owner" || member.role === "space_admin") recipients.add(member.userId);
      }
    }
  }
  for (const userId of mentionedUserIds) recipients.add(userId);
  return [...recipients];
}

export function notifyRoomMessage(store: SecretaryStore, input: NotifyRoomMessageInput): number {
  const recipients = roomRecipients(store, input.room, input.mentionedUserIds ?? []);
  const states = new Map(store.listRoomUserStates(input.room.id, input.tenantId).map((state) => [state.userId, state]));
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
  store.runInTransaction(() => {
    for (const userId of recipients) {
      if (userId === input.actorUserId) continue;
      const state = states.get(userId);
      const mode = state?.notificationMode ?? "all";
      if (mode === "muted") continue;
      if (mode === "mentions") {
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
  });
  return created;
}
