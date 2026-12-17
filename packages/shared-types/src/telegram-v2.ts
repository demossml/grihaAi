/**
 * Telegram V2 domain contracts: chat registry, capabilities, visibility and
 * the single policy-engine decision shape.
 */

export type TelegramChatStatus = "pending" | "active" | "archived" | "disabled";

export type TelegramVisibilityMode = "mentions_only" | "shared_group" | "archive_only";

export type TelegramMemberRole = "owner" | "admin" | "moderator" | "member" | "guest";

export type TelegramResponseMode =
  | "never"
  | "mention"
  | "reply"
  | "mention_or_reply"
  | "always";

export interface TelegramChatCapabilities {
  botIsAdmin: boolean;
  botCanReadAll: boolean;
  canDeleteMessages: boolean;
  canRestrictMembers: boolean;
  canPinMessages: boolean;
  privacyMode?: string;
  checkedAt: string;
}

export interface TelegramChatRecord {
  chatId: string;
  chatType: string;
  chatTitle?: string;
  username?: string;
  workspaceId?: string;
  status: TelegramChatStatus;
  visibilityMode: TelegramVisibilityMode;
  scenario?: string;
  presetId?: string;
  addedByUserId: string;
  customRequestedBy?: string;
  waitingCustom?: boolean;
  pendingRules?: Array<{ key: string; value: string | boolean; kind: "hard" | "soft" }>;
  capabilities?: TelegramChatCapabilities;
  migratedFrom?: string;
  migratedTo?: string;
  createdAt: string;
  updatedAt: string;
  activatedAt?: string;
  deactivatedAt?: string;
  completedAt?: string;
  lastSeenAt?: string;
}

export interface TelegramChatMember {
  chatId: string;
  userId: string;
  role: TelegramMemberRole;
  status: string;
  source?: string;
  joinedAt?: string;
  lastSeenAt?: string;
}

export interface TelegramPolicySnapshot {
  response: {
    mode: TelegramResponseMode;
    allowedUserIds?: string[];
  };
  archive: {
    text: boolean;
    photo: boolean;
    document: boolean;
    voice: boolean;
  };
  processing: {
    photoOcr: boolean;
    documentOcr: boolean;
    voiceStt: boolean;
    maxOcrPerHour?: number;
    minFileSizeBytes?: number;
    maxFileSizeBytes?: number;
    skipIfNoDocumentHint?: boolean;
  };
  agent: { enabled: boolean };
  inbound?: {
    ignoreBots?: boolean;
    ignoreService?: boolean;
    ignoreIfOtherMention?: boolean;
    onlyFromUserIds?: string[];
  };
  visibility?: TelegramVisibilityMode;
}

export interface TelegramPolicyInput {
  chatId: string;
  fromUserId: string;
  text: string;
  isGroup?: boolean;
  isChannel?: boolean;
  fromIsBot?: boolean;
  isService?: boolean;
  botMentioned?: boolean;
  repliedToBot?: boolean;
  startsWithOtherMention?: boolean;
  groupConfigured?: boolean;
  contentKind?: "text" | "photo" | "document" | "voice" | "other";
  threadId?: string;
  isPhoto?: boolean;
  listenOnly?: boolean;
  botCanReadAll?: boolean;
  botIsAdmin?: boolean;
}

export interface TelegramPolicyDecision {
  /** Разрешён ли агентский путь (не archive-only). */
  process: boolean;
  suppressReply: boolean;
  archive: boolean;
  processMedia: boolean;
  invokeAgent: boolean;
  reply: boolean;
  reason: string;
  blockReason?: string;
  visibility: TelegramVisibilityMode;
}

export interface TelegramCommand {
  name: string;
  args: string;
  /** true, если команда явно адресована другому боту (`/cmd@other`). */
  addressedToOther: boolean;
  normalized: string;
}
