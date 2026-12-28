import type { NotificationRecord, Room, RoomMessage } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { effectiveRoomNotificationMode } from "../notifications/preferences.js";

export interface NotifyRoomMessageInput {
  tenantId: string;
  room: Room;
  message: RoomMessage;
  actorUserId?: string;
  actorDisplayName?: string;
  threadRootId?: string;
  mentionedUserIds?: string[];
}

export function notifyRoomMessage(store: SecretaryStore, input: NotifyRoomMessageInput): number {
  const recipients = store.listRoomNotificationRecipients({
    roomId: input.room.id,
    tenantId: input.tenantId,
    ...(input.mentionedUserIds?.length ? { mentionedUserIds: input.mentionedUserIds } : {}),
  });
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
  const url = `/app/?space=${encodeURIComponent(input.room.spaceId)}&room=${encodeURIComponent(input.room.id)}&message=${encodeURIComponent(input.message.id)}${input.threadRootId ? `&thread=${encodeURIComponent(input.threadRootId)}` : ""}`;
  const notifications: Array<Parameters<SecretaryStore["createNotification"]>[0]> = [];
  for (const userId of recipients) {
    if (userId === input.actorUserId) continue;
    const mode = effectiveRoomNotificationMode(store, { roomId: input.room.id, tenantId: input.tenantId, userId });
    if (mode === "muted") continue;
    if (mode === "mentions") {
      const isParticipant = threadParticipants?.has(userId) === true;
      if (!mentioned.has(userId) && !isParticipant) continue;
    }
    const channels: NotificationRecord["channels"] = ["webpush"];
    const recipient = store.getUser(userId);
    if (recipient?.telegramId?.trim()) channels.push("telegram");
    notifications.push({
      tenantId: input.tenantId,
      userId,
      kind: "chat",
      channels,
      payload: {
        title,
        body: `${actorName}: ${input.message.content.slice(0, 160)}`,
        url,
        tag: `room:${input.room.id}`,
        data: {
          spaceId: input.room.spaceId,
          roomId: input.room.id,
          messageId: input.message.id,
          ...(input.threadRootId ? { threadRootId: input.threadRootId } : {}),
          ...(input.message.authorId ? { authorId: input.message.authorId } : {}),
          ...(mentioned.has(userId) ? { mention: true } : {}),
          ...(threadParticipants?.has(userId) ? { threadParticipant: true } : {}),
        },
      },
      idempotencyKey: `chat:${input.message.id}:${userId}`,
    });
  }
  return store.createNotifications(notifications);
}
