import type { NotificationPreferences, NotificationRecord, RoomNotificationMode } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";

export interface RoomPreferenceInput {
  roomId: string;
  tenantId: string;
  userId: string;
}

/** Per-room explicit rule wins; otherwise the user's global roomMessages setting applies. */
export function effectiveRoomNotificationMode(
  store: SecretaryStore,
  input: RoomPreferenceInput,
  prefs?: NotificationPreferences,
): RoomNotificationMode {
  const state = store.getRoomUserState(input.roomId, input.tenantId, input.userId);
  if (state.notificationModeExplicit === true) return state.notificationMode;
  return (prefs ?? store.getNotificationPreferences(input.userId)).roomMessages;
}

export function isPushNotificationAllowed(
  store: SecretaryStore,
  userId: string,
  notification: NotificationRecord,
): boolean {
  // The explicit test button must always attempt delivery, even if system pushes are muted.
  if (notification.payload.tag === "griha-push-test") return true;
  const prefs = store.getNotificationPreferences(userId);
  switch (notification.kind) {
    case "reminder":
      return prefs.reminders;
    case "approval":
      return prefs.approvals;
    case "task":
      return prefs.tasks;
    case "digest":
      return prefs.digests;
    case "chat": {
      const data = notification.payload.data ?? {};
      const roomId = typeof data.roomId === "string" ? data.roomId : "";
      if (!roomId) return prefs.personalMessages;
      const mode = effectiveRoomNotificationMode(store, { roomId, tenantId: notification.tenantId, userId }, prefs);
      if (mode === "muted") return false;
      if (mode === "mentions") return data.mention === true || data.threadParticipant === true;
      return true;
    }
    case "system": {
      const tag = notification.payload.tag ?? "";
      if (tag.startsWith("invite-claim")) return prefs.invites;
      return prefs.system;
    }
    default:
      return true;
  }
}
