/**
 * Shared domain contracts for "Гриша-Секретарь" (PWA + Telegram + voice).
 * Pure types/constants - no DB, HTTP or UI dependencies.
 */
export type Channel = "telegram" | "pwa" | "voice" | "system";
export type Role = "owner" | "admin" | "employee" | "member" | "viewer";
export type ConversationChannel = "pwa" | "telegram" | "voice";
export type DialogueMode = "chat" | "agent" | "auto";

export interface Tenant {
  id: string;
  name?: string;
  plan: "free" | "pro" | "team";
  status: "active" | "suspended";
  createdAt: string;
}

export interface User {
  id: string;
  tenantId: string;
  telegramId?: string;
  displayName?: string;
  role: Role;
  timezone?: string;
  createdAt: string;
  updatedAt: string;
}

export type AssignmentStatus = "active" | "paused" | "done";

export interface AssignmentRecord {
  id: string;
  tenantId: string;
  createdBy: string;
  assigneeUserId: string;
  title: string;
  instructions: string;
  status: AssignmentStatus;
  allowedTools: string[];
  scope: Record<string, unknown>;
  dueAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssignmentEventRecord {
  id: number;
  assignmentId: string;
  actorUserId: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface UserCapabilityOverride {
  userId: string;
  capability: string;
  effect: "allow" | "deny";
  createdAt: string;
}

export type ConversationVisibility = "private" | "shared";
export type ConversationMemberRole = "owner" | "editor" | "viewer";

export type ConversationAiMode = "always" | "mention_only" | "silent";

export type SpaceKind = "business" | "family" | "personal" | "other";
export type SpaceRole = "space_owner" | "space_admin" | "member" | "viewer" | "guest";

export interface SpaceSettings {
  adminSeesAll: boolean;
}

export interface Space {
  id: string;
  tenantId: string;
  name: string;
  kind: SpaceKind;
  icon?: string;
  createdBy: string;
  settings: SpaceSettings;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface SpaceMember {
  spaceId: string;
  tenantId: string;
  userId: string;
  role: SpaceRole;
  addedBy?: string;
  displayName?: string;
  telegramId?: string;
  createdAt: string;
}

export type RoomType = "group" | "direct";
export type RoomVisibility = "members" | "space";
export type RoomPostingMode = "all_members" | "owners_only";
export type RoomAiMode = "off" | "mention_only" | "always";
export type RoomMemberRole = "owner" | "editor" | "viewer";
export type RoomNotificationMode = "all" | "mentions" | "muted";

export interface NotificationPreferences {
  /** Default for rooms without an explicit per-room override. */
  roomMessages: RoomNotificationMode;
  personalMessages: boolean;
  reminders: boolean;
  approvals: boolean;
  tasks: boolean;
  digests: boolean;
  invites: boolean;
  system: boolean;
  /** Repeat important unread notifications (web push) until acknowledged. */
  repeatImportant: boolean;
}
export type MessageAuthorType = "user" | "assistant" | "system" | "tool" | "telegram";

export interface Room {
  id: string;
  tenantId: string;
  spaceId: string;
  type: RoomType;
  visibility: RoomVisibility;
  title: string;
  icon?: string;
  description?: string;
  postingMode: RoomPostingMode;
  aiMode: RoomAiMode;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface RoomSummary extends Room {
  role: RoomMemberRole | null;
  unreadCount: number;
  lastReadSeq: number;
  lastMessage?: {
    id: string;
    authorId?: string;
    authorType: MessageAuthorType;
    preview: string;
    createdAt: string;
  };
}

export interface RoomMember {
  roomId: string;
  tenantId: string;
  userId: string;
  role: RoomMemberRole;
  addedBy?: string;
  displayName?: string;
  telegramId?: string;
  createdAt: string;
}

export interface RoomUserState {
  roomId: string;
  tenantId: string;
  userId: string;
  notificationMode: RoomNotificationMode;
  /** False means inherit the user's global roomMessages preference. */
  notificationModeExplicit?: boolean;
  lastReadSeq: number;
  lastReadAt?: string;
  updatedAt: string;
}

export interface RoomInvite {
  id: string;
  tenantId: string;
  spaceId: string;
  roomId: string;
  role: "editor" | "viewer";
  createdBy: string;
  expiresAt: string;
  maxUses: number;
  usedCount: number;
  revokedAt?: string;
  createdAt: string;
}

export interface RoomInviteCreated {
  invite: RoomInvite;
  token: string;
  url: string;
}

export type RoomTelegramSyncMode = "inbound" | "outbound" | "both";

export interface RoomTelegramBinding {
  roomId: string;
  tenantId: string;
  chatId: string;
  mode: RoomTelegramSyncMode;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoomTelegramDelivery {
  id: string;
  tenantId: string;
  roomId: string;
  direction: "inbound" | "outbound";
  chatId: string;
  messageId?: string;
  telegramMessageId?: string;
  status: "pending" | "sending" | "delivered" | "failed";
  attempts: number;
  error?: string;
  nextAttemptAt?: string;
  createdAt: string;
  updatedAt: string;
  deliveredAt?: string;
}

export interface RoomTelegramOutboundDelivery extends RoomTelegramDelivery {
  messageContent?: string;
}

export interface RoomMessage extends Message {
  authorType: MessageAuthorType;
  threadRootId?: string;
  replyCount?: number;
  deletedAt?: string;
  mentionedUserIds?: string[];
}

export interface RoomAccessContext {
  room: Room;
  space: Space;
  membership: SpaceMember;
  explicitRole: RoomMemberRole | null;
}

export interface RoomAccess {
  user: User;
  space: Space;
  room: Room;
  spaceRole: SpaceRole;
  roomRole: RoomMemberRole | null;
  explicitRoomRole: RoomMemberRole | null;
  canRead: boolean;
  canPostRoot: boolean;
  canReply: boolean;
  canManageMembers: boolean;
  canManageRoom: boolean;
}

/**
 * Single source of truth for effective room access.
 * `adminSeesAll` upgrades space owners/admins to room owners, including over explicit room roles.
 */
export function resolveEffectiveRoomRole(input: {
  roomVisibility: RoomVisibility | undefined;
  space: Pick<Space, "archivedAt" | "settings"> | null;
  spaceRole: SpaceRole | null | undefined;
  explicitRole?: string | null;
}): ConversationMemberRole | null {
  const { space, spaceRole } = input;
  if (!space || space.archivedAt || !spaceRole) return null;
  if (space.settings.adminSeesAll && (spaceRole === "space_owner" || spaceRole === "space_admin")) return "owner";
  if (input.explicitRole === "owner" || input.explicitRole === "editor" || input.explicitRole === "viewer") return input.explicitRole;
  if (spaceRole === "guest") return null;
  if (input.roomVisibility !== "space") return null;
  if (spaceRole === "space_owner" || spaceRole === "space_admin") return "owner";
  if (spaceRole === "viewer") return "viewer";
  return "editor";
}

export interface Conversation {
  id: string;
  tenantId: string;
  userId: string;
  channel: ConversationChannel;
  chatId?: string;
  title?: string;
  visibility?: ConversationVisibility;
  kind?: "personal" | "group";
  /** Topic room: shared across the whole tenant, with its own icon/description. */
  roomKey?: string;
  roomIcon?: string;
  roomDescription?: string;
  /** Only owner/admin can start new root posts; thread replies remain allowed. */
  announcementsOnly?: boolean;
  aiMode?: ConversationAiMode;
  passiveContext?: boolean;
  proactiveReminders?: boolean;
  tokenBudgetDaily?: number;
  pinned?: boolean;
  archived?: boolean;
  createdBy?: string;
  spaceId?: string;
  roomType?: RoomType;
  roomVisibility?: RoomVisibility;
  postingMode?: RoomPostingMode;
  archivedAt?: string;
  directKey?: string;
  updatedBy?: string;
  permissionMode?: ConversationPermissionMode;
  queueMode?: ConversationQueueMode;
  forkedFrom?: string;
  forkedFromMessage?: string;
  ephemeral?: boolean;
  expiresAt?: string;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type ConversationPermissionMode = "read-only" | "ask" | "auto-review" | "full";
export type ConversationQueueMode = "normal" | "collect" | "followup";

export interface ConversationMember {
  conversationId: string;
  tenantId: string;
  userId: string;
  role: ConversationMemberRole;
  addedBy?: string;
  displayName?: string;
  telegramId?: string;
  createdAt: string;
}

export interface Message {
  id: string;
  conversationId: string;
  turnId?: string;
  role: "user" | "assistant" | "system" | "tool";
  kind?: "text" | "reminder" | "system";
  authorId?: string;
  authorName?: string;
  authorType?: MessageAuthorType;
  content: string;
  addressedToAi?: boolean;
  replyToMessageId?: string;
  /** Root message of a Threads-style discussion; replies always point at the root. */
  threadRootId?: string;
  /** Number of replies in the thread (present on root messages in room timelines). */
  replyCount?: number;
  deletedAt?: string;
  attachments?: Array<{
    id: string;
    kind: string;
    mime?: string;
    url?: string;
    name?: string;
    sizeBytes?: number;
    noteType?: NoteType;
    durationMs?: number;
    waveform?: number[];
    processingStatus?: MediaProcessingStatus;
    transcriptStatus?: TranscriptStatus;
    transcript?: string;
    hasTranscript?: boolean;
  }>;
  /** Serializable in-chat generative UI spec (validated server-side). */
  ui?: unknown;
  /** Additive server-side metadata (e.g. memory citations). */
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export type NoteType = "voice_note" | "video_note";
export type MediaProcessingStatus = "pending" | "processing" | "ready" | "failed";
export type TranscriptStatus = "none" | "pending" | "ready" | "failed" | "disabled";

export interface AttachmentRecord {
  id: string;
  tenantId: string;
  userId: string;
  name: string;
  mime: string;
  kind: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  pageCount?: number;
  path: string;
  textContent?: string;
  conversationId?: string;
  messageId?: string;
  status?: "pending" | "attached" | "deleted";
  noteType?: NoteType;
  durationMs?: number;
  waveform?: number[];
  processingStatus?: MediaProcessingStatus;
  processingError?: string;
  transcriptStatus?: TranscriptStatus;
  transcript?: string;
  originalMime?: string;
  createdAt: string;
  expiresAt?: string;
}

export type TurnStatus = "queued" | "running" | "waiting_approval" | "completed" | "failed" | "cancelled" | "interrupted";

export interface Turn {
  id: string;
  conversationId: string;
  userId: string;
  tenantId: string;
  channel: Channel;
  sessionId?: string;
  mode?: DialogueMode;
  operationMode?: "plan" | "act";
  contextMode?: "default" | "notes" | "general" | "online" | "code";
  planId?: string;
  agentProfileId?: string;
  threadRootId?: string;
  status: TurnStatus;
  idempotencyKey: string;
  modelConfigId?: string;
  error?: string;
  attempts: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export type TurnEventType =
  | "turn.started"
  | "turn.queued"
  | "turn.cancelled"
  | "message.delta"
  | "message.completed"
  | "tool.started"
  | "tool.finished"
  | "tool.failed"
  | "steer.queued"
  | "steer.consumed"
  | "queue.updated"
  | "approval.required"
  | "approval.resolved"
  | "approval.expired"
  | "turn.resumed"
  | "turn.empty_response"
  | "turn.failed"
  | "done";

export interface TurnSteeringRecord {
  id: string;
  turnId: string;
  userId: string;
  text: string;
  status: "pending" | "consumed";
  createdAt: string;
  consumedAt?: string;
}

export interface TurnEvent {
  id?: number;
  turnId: string;
  seq: number;
  type: TurnEventType;
  payload: Record<string, unknown>;
  createdAt: string;
}

export type ProviderKind =
  | "deepseek"
  | "openai"
  | "openai_compatible"
  | "anthropic"
  | "gemini"
  | "ollama"
  | "mock";

export type ModelRole = "fast" | "main" | "reasoning" | "vision" | "realtime";

export interface ProviderModels {
  fast?: string;
  main: string;
  reasoning?: string;
  vision?: string;
  realtime?: string;
}

export interface ProviderConfig {
  id: string;
  tenantId: string;
  userId: string;
  kind: ProviderKind;
  label?: string;
  baseUrl?: string;
  models: ProviderModels;
  apiKeyEncrypted?: string;
  /** R-36: last 4 characters of the plaintext key (never the key itself). */
  keyHint?: string;
  enabled: boolean;
  limits?: { rpm?: number; dailyTokens?: number; monthlyCostUsd?: number };
  createdAt: string;
  updatedAt: string;
}

export interface ProviderConfigPublic extends Omit<ProviderConfig, "apiKeyEncrypted"> {
  hasApiKey: boolean;
  keyHint?: string;
  /** Slugs that are no longer current in the bundled model catalog. */
  legacyModels?: string[];
}

export type TaskStatus = "open" | "accepted" | "in_progress" | "done" | "declined" | "cancelled";
export type TaskKind = "task" | "order";
export type TaskVisibility = "private" | "room";
export interface TaskRecord {
  id: string;
  tenantId: string;
  userId: string;
  title: string;
  details?: string;
  status: TaskStatus;
  priority?: "low" | "normal" | "high";
  dueAt?: string;
  timezone: string;
  source: string;
  conversationId?: string;
  /** task | order (поручение в комнате) */
  kind?: TaskKind;
  spaceId?: string;
  roomId?: string;
  assigneeId?: string;
  assignerId?: string;
  visibility?: TaskVisibility;
  sourceMessageId?: string;
  /** YYYY-MM-DD в локальной таймзоне постановщика */
  dueDate?: string;
  allDay?: boolean;
  acceptedAt?: string;
  declinedAt?: string;
  declineReason?: string;
  recurrence?: { freq: "daily" | "weekly" | "monthly"; until?: string };
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type TaskEventType =
  | "created"
  | "assigned"
  | "accepted"
  | "declined"
  | "status_changed"
  | "commented"
  | "completed"
  | "reopened"
  | "cancelled"
  | "edited"
  | "overdue";

export interface TaskEventRecord {
  id: string;
  taskId: string;
  tenantId: string;
  actorId?: string;
  type: TaskEventType;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export type CalendarItemKind = "meeting" | "task" | "order" | "reminder";
export type CalendarItemAction = "complete" | "accept" | "decline" | "open" | "reschedule";
export interface CalendarItem {
  id: string;
  kind: CalendarItemKind;
  title: string;
  date: string;
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
  status: TaskStatus | "overdue" | "confirmed" | "tentative" | "active" | "paused";
  roomId: string | null;
  roomName: string | null;
  assigneeId: string | null;
  assignerId: string | null;
  priority: "low" | "normal" | "high" | null;
  source: { type: "task" | "event" | "reminder"; id: string };
  actions: CalendarItemAction[];
  notes?: string;
  location?: string;
  meetLink?: string;
}
export interface CalendarDay {
  date: string;
  items: CalendarItem[];
  counts: { meeting: number; task: number; order: number; reminder: number };
}
export interface CalendarRange {
  from: string;
  to: string;
  tz: string;
  days: CalendarDay[];
}

export interface CalendarEventRecord {
  id: string;
  tenantId: string;
  ownerId: string;
  roomId?: string;
  title: string;
  notes?: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  timezone: string;
  location?: string;
  meetLink?: string;
  status: "confirmed" | "tentative" | "cancelled";
  source: "grisha" | "room" | "ics" | "google" | "caldav";
  sourceRef?: string;
  editKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarEventAttendee {
  eventId: string;
  userId: string;
  rsvp: "accepted" | "declined" | "tentative" | "needs_action";
}

export interface MessageReceiptRecord {
  messageId: string;
  userId: string;
  readAt: string;
}

export type ReminderSchedule =
  | { kind: "once"; at: string }
  | { kind: "rrule"; rrule: string; dtstart: string };

export interface ReminderRecord {
  id: string;
  tenantId: string;
  userId: string;
  taskId?: string;
  conversationId?: string;
  scope?: "personal" | "chat";
  createdBy?: string;
  text: string;
  schedule: ReminderSchedule;
  timezone: string;
  channel: "telegram" | "webpush" | "both";
  status: "active" | "paused" | "done" | "cancelled";
  nextRunAt?: string;
  lastRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: string;
  tenantId: string;
  userId: string;
  kind: "reminder" | "approval" | "task" | "digest" | "system" | "chat";
  channels: Array<"telegram" | "webpush">;
  payload: { title: string; body: string; url?: string; tag?: string; renotify?: boolean; requireInteraction?: boolean; actions?: Array<{ action: string; title: string }>; data?: Record<string, unknown> };
  status: "pending" | "sending" | "delivered" | "partial" | "failed" | "cancelled";
  attempts: number;
  nextAttemptAt?: string;
  deliveredAt?: string;
  error?: string;
  readAt?: string;
  nextReminderAt?: string;
  reminderCount?: number;
  roomId?: string;
  messageId?: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface ConnectorRecord {
  id: string;
  tenantId: string;
  userId: string;
  provider: string;
  status: "connected" | "error" | "disabled";
  scopes: string[];
  accessTokenEncrypted?: string;
  refreshTokenEncrypted?: string;
  tokenExpiresAt?: string;
  accountLabel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OAuthStateRecord {
  state: string;
  tenantId: string;
  userId: string;
  provider: string;
  scopes: string[];
  expiresAt: string;
  createdAt: string;
}

export interface PushSubscriptionRecord {
  id: string;
  tenantId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  createdAt: string;
}

export type MemoryKind = "preference" | "fact" | "decision" | "task_context" | "contact" | "summary" | "lesson" | "directive";
export interface FinanceExpenseRecord {
  id: string;
  tenantId: string;
  userId: string;
  conversationId?: string;
  scope: "personal" | "chat" | "workspace";
  date: string;
  vendor: string;
  amount: number;
  amountMinor: number;
  currency: string;
  category?: string;
  paymentMethod?: string;
  source: string;
  sourceKey?: string;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface FinanceInvoiceRecord {
  id: string;
  tenantId: string;
  userId: string;
  conversationId?: string;
  scope: "personal" | "chat" | "workspace";
  number: string;
  vendor?: string;
  amount: number;
  amountMinor: number;
  currency: string;
  dueDate?: string;
  status: "draft" | "sent" | "due" | "overdue" | "paid" | "cancelled";
  createdAt: string;
  updatedAt: string;
}

export interface MemoryItem {
  id: string;
  tenantId: string;
  userId: string;
  kind: MemoryKind;
  text: string;
  status: "active" | "candidate" | "archived" | "superseded";
  confidence: number;
  importance: number;
  sourceChannel?: Channel;
  sourceConversationId?: string;
  sourceMessageId?: string;
  key?: string;
  supersededBy?: string;
  trust: "trusted" | "verified" | "unverified";
  trustReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeDocument {
  id: string;
  tenantId: string;
  userId: string;
  name: string;
  description?: string;
  tags: string[];
  content: string;
  source?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceAsset {
  id: string;
  tenantId: string;
  userId: string;
  conversationId?: string;
  turnId?: string;
  kind: "input" | "output";
  mime: string;
  path: string;
  durationMs?: number;
  sizeBytes?: number;
  expiresAt?: string;
  createdAt: string;
}

export interface AuditEvent {
  id?: number;
  tenantId?: string;
  userId?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  meta?: Record<string, unknown>;
  createdAt: string;
}

export type AppApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled" | "consumed";

export type BackgroundJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type BackgroundJobKind = "noop" | "reminder_dispatch" | "digest" | "subagent";

export interface BackgroundJob {
  id: string;
  tenantId: string;
  userId: string;
  kind: BackgroundJobKind;
  input: Record<string, unknown>;
  status: BackgroundJobStatus;
  result?: unknown;
  error?: string;
  attempts: number;
  availableAt: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  parentJobId?: string;
  leaseUntil?: string;
}

export interface AppApproval {
  id: string;
  tenantId: string;
  userId: string;
  conversationId?: string;
  turnId?: string;
  toolCallId?: string;
  toolName: string;
  actionHash: string;
  argsRedacted?: Record<string, unknown>;
  risk: "low" | "medium" | "high";
  status: AppApprovalStatus;
  reason?: string;
  expiresAt?: string;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  scope?: "once" | "conversation" | "automation";
  scopeId?: string;
}

export interface ResourceGrantRecord {
  id: string;
  tenantId: string;
  resourceType: "memory" | "file" | "chat" | "task";
  resourceId: string;
  subjectId: string;
  permission: "read" | "read_write";
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
}

export interface AuthSession {
  id: string;
  userId: string;
  tenantId: string;
  expiresAt: string;
  createdAt: string;
  deviceId?: string;
  scopes?: string[];
}

export const ROLE_CAPABILITIES: Record<Role, string[]> = {
  owner: ["*"],
  admin: [
    "chat",
    "voice",
    "voice.read",
    "tasks",
    "memory",
    "memory.read",
    "memory.write",
    "providers.manage",
    "providers.read",
    "integrations",
    "widgets",
    "widgets.read",
    "widgets.write",
    "notifications.manage",
    "notifications.read",
    "approvals.read",
    "approvals.decide",
    "jobs",
    "jobs.read",
    "jobs.write",
    "jobs.subagent",
    "remote.control",
    "rooms",
    "files",
    "runtime.manage",
    "workspace.checkpoint",
    "workspace.manage",
    "plan.approve",
    "evals.run",
    "hooks.manage",
    "automation.manage",
    "goal.manage",
    "connectors.manage",
    "memory.consolidate",
    "memory.promote",
    "approval.resolve.any",
    "persona.manage",
    "kanban.manage",
    "watch.manage",
    "qa.run",
    "audit.read",
    "usage.read",
    "assignments.manage",
    "assignments.read",
    "finance.read",
    "finance.write",
    "acp.manage",
    "permissions.manage",
    "plugins.manage",
    "policy.manage",
  ],
  employee: ["chat", "rooms", "files", "voice", "voice.read", "tasks", "memory.read", "memory.write", "notifications.read", "notifications.manage", "assignments.read", "usage.read", "finance.read", "finance.write"],
  // Пользователь: доступны только комнаты (плюс ввод/вложения внутри них).
  member: ["rooms", "files", "voice", "voice.read", "notifications.read", "notifications.manage"],
  viewer: ["chat", "rooms", "files", "memory.read", "voice.read", "notifications.read", "notifications.manage", "finance.read"],
};

/**
 * Узкая capability «личный чат с Гришей» для не-админов. Ни одной роли по умолчанию
 * не назначается — выдаётся только персональным оверрайдом (галочка «Дать доступ к
 * личному чату»). Открывает маршруты /chat и /sync, но НЕ открывает поиск, inbox,
 * skills, secrets, workflows, url-context и прочее, что требует полной "chat".
 */
export const PERSONAL_CHAT_CAPABILITY = "personal_chat";

/** Capabilities, каждая из которых даёт доступ к личному чату (полный "chat" или узкий personal_chat). */
export const CHAT_ACCESS_CAPABILITIES: readonly string[] = ["chat", PERSONAL_CHAT_CAPABILITY];

const ROLE_RANK: Record<Role, number> = { owner: 4, admin: 3, employee: 2, member: 2, viewer: 1 };

/**
 * Role grant policy: an actor may only grant roles strictly below their own.
 * Owner can grant admin/employee/member/viewer; admin can grant employee/member/viewer;
 * everyone else cannot grant roles at all.
 */
export function canGrantRole(actor: Role, target: Role): boolean {
  if (actor === "owner") return target !== "owner";
  if (actor === "admin") return ROLE_RANK[target] < ROLE_RANK.admin;
  return false;
}

export function hasCapability(role: Role, capability: string): boolean {
  const caps = ROLE_CAPABILITIES[role] ?? [];
  if (caps.includes("*")) return true;
  return caps.includes(capability);
}

/**
 * "Права только сужаются": employee may only call tools explicitly allowed by
 * active assignments. Returns null for roles without a tool allowlist
 * (owner/admin/member/viewer keep the existing approval policy) and an empty
 * set for an employee without active assignments (no tools at all).
 */
export function allowedToolsForUser(input: {
  role: Role;
  assignments: ReadonlyArray<{ allowedTools: readonly string[] }>;
}): Set<string> | null {
  if (input.role !== "employee") return null;
  const allowed = new Set<string>();
  for (const assignment of input.assignments) {
    for (const tool of assignment.allowedTools ?? []) allowed.add(tool);
  }
  return allowed;
}

/**
 * R-36 (AUD-BIZ-019): an assignment may be scoped to specific conversations via
 * `scope.conversationIds: string[]` or `scope.conversationId: string`. No scope
 * field → the assignment applies everywhere (backwards compatible).
 */
export function assignmentAppliesToConversation(
  assignment: { scope?: Record<string, unknown> },
  conversationId: string,
): boolean {
  const scope = assignment.scope;
  if (!scope || typeof scope !== "object") return true;
  const ids = scope.conversationIds;
  if (Array.isArray(ids) && ids.length > 0) return ids.map(String).includes(conversationId);
  const single = scope.conversationId;
  if (typeof single === "string" && single) return single === conversationId;
  return true;
}

export function isToolAllowedForUser(input: {
  role: Role;
  toolName: string;
  assignments: ReadonlyArray<{ allowedTools: readonly string[] }>;
  enforce?: boolean;
}): boolean {
  if (input.enforce === false) return true;
  const allowed = allowedToolsForUser(input);
  if (allowed === null) return true;
  return allowed.has(input.toolName);
}

export const DEFAULT_TIMEZONE = "Europe/Moscow";

export function nowIso(now: () => Date = () => new Date()): string {
  return now().toISOString();
}

export * from "./access.js";
export * from "./canonical-json.js";
export * from "./mode-limit.js";
export * from "./time.js";
export * from "./memory-rules.js";
export * from "./secret-patterns.js";
export * from "./app-secrets.js";
export * from "./context-policy.js";

export function detectGrishaAddress(text: string): { addressed: boolean; cleaned: string } {
  const trimmed = text.trim();
  // R-36: also recognise "Гриша?" and "Гриша." as addressing the assistant.
  const match = trimmed.match(/^(@griha(?![a-z0-9_])|гр[ие]ш(?:а|е|у)?(?=$|[\s,:!?.,—–-]))[\s,:!?.,—–-]*/i);
  if (!match) return { addressed: false, cleaned: text };
  const cleaned = trimmed.slice(match[0].length).trim();
  return { addressed: true, cleaned: cleaned || trimmed };
}
export * from "@griha/core";

export * from "./calendar.js";
export * from "./tasks.js";
