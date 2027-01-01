/** Shared UI state and domain types for the Secretary PWA. */
import type { OutboxItem } from "./pwa/outbox.js";
import type { TraceStepRecord, WorkingChatSummary, WorkingTrace } from "./screens/traces.js";
import type { SkillImportPreview, SkillPack, SkillSummary } from "./screens/skills.js";
import type { TaskItem, ReminderItem } from "./screens/tasks.js";
import type { FinanceCurrencySummary, FinanceExpenseItem, FinanceInvoiceItem } from "./screens/finance.js";
import type { MemoryItem } from "./screens/memory.js";
import type { ProviderPublic, WidgetDetail, WidgetSummary } from "./screens/providers.js";
import type { ConnectorResult, ConnectorSummary, EnvironmentSummary, McpToolSummary } from "./screens/connectors.js";
import type { AssignmentEvent, AssignmentSummary, MemberSummary } from "./screens/members.js";
import type { AssistantStyle, NotificationPreferences, UsageSummary } from "./screens/settings.js";
import type { ControlState } from "./screens/control.js";
import type { ActionCenterArtifact, ActionCenterSnapshot, RunDetail } from "./lib/run-stream.js";

export type { OutboxItem, TraceStepRecord, WorkingChatSummary, WorkingTrace, SkillImportPreview, SkillPack, SkillSummary, TaskItem, ReminderItem, FinanceCurrencySummary, FinanceExpenseItem, FinanceInvoiceItem, MemoryItem, ProviderPublic, WidgetDetail, WidgetSummary, ConnectorResult, ConnectorSummary, EnvironmentSummary, McpToolSummary, AssignmentEvent, AssignmentSummary, MemberSummary, AssistantStyle, NotificationPreferences, UsageSummary, ControlState };

export type Screen = "chat" | "rooms" | "calendar" | "tasks" | "memory" | "providers" | "widgets" | "approvals" | "inbox" | "jobs" | "connectors" | "environments" | "skills" | "finance" | "members" | "assignments" | "search" | "digest" | "host" | "devices" | "workflows" | "traces" | "automations" | "plans" | "governance" | "workspace-ops" | "action-center" | "run-detail" | "artifacts" | "more" | "settings" | "design";
export type LiveVoiceStatus = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "waiting_approval" | "reconnecting" | "error";
export interface RoomAgentExample {
  when: string;
  answer: string;
}

export interface AppUser {
  id: string;
  tenantId: string;
  telegramId?: string;
  displayName?: string;
  role: string;
  timezone?: string;
}

export interface MetaInfo {
  ok: boolean;
  name: string;
  version: string;
  features: {
    pwa: boolean;
    voice: boolean;
    providers: boolean;
    push: boolean;
    widgets: boolean;
    dialogueMode?: boolean;
    tokenUsage?: boolean;
    serverStt?: boolean;
    serverTts?: boolean;
    continuousVoice?: boolean;
    voiceNotes?: boolean;
    videoNotes?: boolean;
    mediaNotes?: boolean;
    realtimeVoice?: boolean;
    webrtcVoice?: boolean;
    liveStt?: boolean;
    connectors?: boolean;
    environments?: boolean;
    mcp?: boolean;
    actionCenter?: boolean;
    agentKernel?: boolean;
    kernelMode?: string;
    toolRegistryMode?: string;
    runGraphMode?: string;
    memoryV2Mode?: string;
    browserWorker?: string;
  };
  devLogin: boolean;
  ownerConfigured: boolean;
  appBaseUrl: string;
  botUsername?: string;
}

export interface Conversation {
  id: string;
  title?: string;
  channel: string;
  visibility?: "private" | "shared";
  kind?: "personal" | "group";
  roomKey?: string;
  roomIcon?: string;
  roomDescription?: string;
  announcementsOnly?: boolean;
  aiMode?: "always" | "mention_only" | "silent";
  passiveContext?: boolean;
  proactiveReminders?: boolean;
  tokenBudgetDaily?: number;
  pinned?: boolean;
  archived?: boolean;
  permissionMode?: "read-only" | "ask" | "auto-review" | "full";
  queueMode?: "normal" | "collect" | "followup";
  ephemeral?: boolean;
  forkedFrom?: string;
  forkedFromMessage?: string;
  expiresAt?: string;
  deletedAt?: string;
  updatedAt: string;
}

export interface SpaceItem { id: string; name: string; kind: string; icon?: string; createdBy: string; createdAt: string; updatedAt: string; role?: string; roomCount?: number; unreadCount?: number; settings?: { adminSeesAll?: boolean } }
export interface SpaceMemberItem { spaceId: string; userId: string; role: string; displayName?: string; telegramId?: string; createdAt: string }
export interface PersonaInfo { name?: string; avatar?: string; color?: string; icon?: string }
export interface RoomItem { id: string; spaceId: string; type: "group" | "direct"; visibility: "members" | "space"; title: string; icon?: string; description?: string; postingMode: "all_members" | "owners_only"; aiMode: "off" | "mention_only" | "always"; createdBy: string; createdAt: string; updatedAt: string; archivedAt?: string; role?: string | null; unreadCount?: number; lastReadSeq?: number; lastMessage?: { id: string; authorId?: string; authorType: string; preview: string; createdAt: string }; persona?: PersonaInfo }
export interface RoomMemberItem { roomId: string; userId: string; role: string; displayName?: string; telegramId?: string; createdAt: string }
export interface RoomInviteItem { id: string; role: string; expiresAt: string; maxUses: number; usedCount: number; revokedAt?: string; createdAt: string; url?: string; token?: string }
export interface RoomTelegramBindingItem { chatId: string; mode: "inbound" | "outbound" | "both"; updatedAt?: string }
export interface RoomTelegramState { enabled: boolean; binding: RoomTelegramBindingItem | null }

export type PeopleFilter = "all" | "admins" | "members" | "viewers" | "no_rooms";
export interface PersonRoomItem {
  id: string;
  title: string;
  icon?: string;
  visibility: "members" | "space";
  explicitRole?: string;
}
export interface PeopleRoomItem {
  id: string;
  title: string;
  icon?: string;
  visibility: "members" | "space";
  canManageMembers: boolean;
}
export interface PersonItem {
  userId: string;
  displayName: string;
  role: string;
  tenantRole: string;
  joinedAt: string;
  hasTelegram: boolean;
  chatAccess?: boolean;
  chatAccessEditable?: boolean;
  rooms: PersonRoomItem[];
}
export interface PendingInviteItem {
  id: string;
  role: string;
  expiresAt: string;
  createdAt: string;
  roomIds: string[];
}
export interface PeopleData {
  space: { id: string; name: string; icon?: string };
  rooms: PeopleRoomItem[];
  members: PersonItem[];
  pendingInvites: PendingInviteItem[];
  canInvite: boolean;
}
export interface PeopleCandidate {
  userId: string;
  displayName: string;
  role: string;
  hasTelegram: boolean;
}
export interface PeopleInviteResult {
  code: string;
  url: string;
  expiresAt: string;
  role: string;
  spaceName: string;
  roomCount: number;
}
export interface PeopleAccessLinkResult {
  url: string;
  expiresAt: string;
  maxUses: number;
  displayName: string;
}

export type NoteType = "voice_note" | "video_note";
export type MediaProcessingStatus = "pending" | "processing" | "ready" | "failed";
export type TranscriptStatus = "none" | "pending" | "ready" | "failed" | "disabled";

export interface AttachmentMeta {
  id: string;
  name: string;
  mime?: string;
  kind?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  pageCount?: number;
  url?: string;
  noteType?: NoteType;
  durationMs?: number;
  waveform?: number[];
  processingStatus?: MediaProcessingStatus;
  processingError?: string;
  transcriptStatus?: TranscriptStatus;
  transcript?: string;
  hasTranscript?: boolean;
  thumbnailUrl?: string;
}
export interface ChatMessage {
  id: string;
  role: string;
  kind?: "text" | "reminder" | "system";
  content: string;
  createdAt: string;
  turnId?: string;
  authorId?: string;
  authorName?: string;
  addressedToAi?: boolean;
  replyToMessageId?: string;
  threadRootId?: string;
  replyCount?: number;
  attachments?: AttachmentMeta[];
  deletedAt?: string;
  ui?: unknown;
  citations?: unknown;
  parts?: unknown;
  progressCard?: { plan?: unknown; markdown?: string };
}

export interface Toast { text: string; kind: "ok" | "error"; }

export type ApprovalItem = {
  id: string;
  toolName: string;
  risk: "low" | "medium" | "high";
  status: "pending" | "approved" | "rejected" | "expired" | "consumed";
  reason?: string;
  argsRedacted?: Record<string, unknown>;
  createdAt: string;
};

export type PermissionMode = "readonly" | "strict" | "default" | "auto_safe";
export type DialogueMode = "auto" | "chat" | "agent";

export interface SearchMessage { id: string; conversationId: string; conversationTitle?: string; role: string; content: string; createdAt: string; }
export interface SearchGroups { conversations: Conversation[]; messages: SearchMessage[]; tasks: TaskItem[]; memory: MemoryItem[]; widgets: WidgetSummary[]; knowledge?: Array<Record<string, unknown>>; }
export interface SearchResults { query: string; total: number; groups: SearchGroups; filters?: Record<string, unknown>; items?: Array<Record<string, unknown>>; }

export interface EventIntentItem { id: string; triggerKeyword: string; actionText: string; status: string; ttlHours?: number | null; expiresAt?: string | null; firedAt?: string | null; createdAt: string; }
export interface StandingOrderItem { id: string; name: string; scope: string; triggers: unknown[]; approvalGates: unknown[]; escalationRules?: string; enabled: boolean; createdAt: string; updatedAt: string; }
export interface DevicePairPendingItem { id: string; deviceId?: string; deviceName?: string; expiresAt: string; createdAt: string; }
export interface DigestData {
  generatedAt: string;
  tasks: { overdue: TaskItem[]; dueSoon: TaskItem[]; openCount: number };
  reminders: ReminderItem[];
  notifications: AppNotification[];
  conversations: Conversation[];
  usage: { today: UsageSummary["today"]; month: UsageSummary["month"]; breakdown: UsageSummary["breakdown"] };
}
export interface AppNotification {
  id: string;
  kind: string;
  payload: { title: string; body: string; url?: string; tag?: string };
  status: string;
  createdAt: string;
  readAt?: string | null;
}
export interface BackgroundJob {
  id: string;
  kind: string;
  status: string;
  input: Record<string, unknown>;
  result?: unknown;
  error?: string;
  attempts: number;
  createdAt: string;
}

export interface AppState {
  control: ControlState;
  meta: MetaInfo | null;
  me: { user: AppUser; capabilities: string[] } | null;
  booting: boolean;
  online: boolean;
  onboardingDismissed: boolean;
  outbox: OutboxItem[];
  imagePreview: { url: string; name: string } | null;
  pdfPreview: { id: string; name: string; pages: number; page: number } | null;
  selectedMessageId: string | null;
  screen: Screen;
  error: string | null;
  authError: string | null;
  theme: "light" | "dark";
  toast: Toast | null;
  devPairCode: string | null;
  chatReturnScreen: Screen;
  chatPinnedToBottom: boolean;
  conversations: Conversation[];
  conversationId: string | null;
  messages: ChatMessage[];
  turnFeedback: Record<string, -1 | 0 | 1>;
  composerText: string;
  pendingAttachments: AttachmentMeta[];
  sending: boolean;
  turnId: string | null;
  streamingText: string;
  activity: string | null;
  eventSource: EventSource | null;
  conversationEvents: EventSource | null;
  replyTo: { id: string; preview: string } | null;
  tasks: TaskItem[];
  taskFocusId: string | null;
  taskDetailId: string | null;
  taskDetailTab: import("./ui/task-detail.js").TaskDetailTab;
  chatQuery: string;
  roomsQuery: string;
  recentActions: Array<{ text: string; at: string }>;
  confirm: { title: string; text: string; confirmLabel: string; cancelLabel?: string; action: string; payload?: Record<string, string>; tone?: "danger" | "normal" } | null;
  calendarView: "week" | "day" | "month";
  calendarEventForm: import("./ui/calendar-event.js").CalendarEventFormState;
  calendarDetailId: string | null;
  roomReceipts: Record<string, Array<{ userId: string; readAt: string }>>;
  roomTasks: Array<{ id: string; title: string; status: string; dueDate?: string; assigneeName?: string }>;
  calendarSources: { ics: Array<{ id: string; name: string; status: string; lastSyncAt?: string | null; error?: string | null }>; google: { configured: boolean; connected: boolean } } | null;
  calendarSourcesForm: import("./ui/calendar-sources.js").CalendarSourcesForm;
  caldockPop: { open: boolean; date: string } | null;
  keyboardOpen: boolean;
  newMessagesCount: number;
  calendar: { from: string; to: string; tz: string; days: Array<{ date: string; items: Array<Record<string, unknown>>; counts: Record<string, number> }>; selected: string; today: string; loading?: boolean; error?: string } | null;
  reminders: ReminderItem[];
  memory: MemoryItem[];
  memoryQuery: string;
  providers: ProviderPublic[];
  approvals: ApprovalItem[];
  permissionMode: PermissionMode;
  dialogueMode: DialogueMode;
  speakNextReply: boolean;
  ttsBuffer: string;
  ttsHadDelta: boolean;
  usage: UsageSummary | null;
  dailyTokenBudget: number;
  assistantStyle: AssistantStyle | null;
  pushSubscribed: boolean;
  notificationPreferences: NotificationPreferences;
  pushStatus: {
    configured: boolean;
    source?: string;
    subject?: string;
    subscriptions?: number;
    recent?: Array<{ id: string; kind: string; status: string; attempts: number; error?: string | null; createdAt: string }>;
  } | null;
  notifications: AppNotification[];
  notificationBadgeCount: number;
  secretaryCrossRoomAccess: boolean;
  canManageSecretaryAccess: boolean;
  roomLastEventSeq: number | null;
  notificationSummaryRooms: Array<{ roomId: string; unreadCount: number }>;
  members: MemberSummary[];
  assignments: AssignmentSummary[];
  assignmentEvents: AssignmentEvent[] | null;
  assignmentEventsTitle: string;
  shareInviteUrl: string | null;
  shareTelegramUrl: string | null;
  inviteCode: string;
  jobs: BackgroundJob[];
  connectors: ConnectorSummary[];
  connectorResult: ConnectorResult | null;
  environments: EnvironmentSummary[];
  mcpTools: McpToolSummary[];
  devices: Array<{ id: string; name: string; platform?: string; scopes: string[]; createdAt: string; revokedAt?: string }>;
  devicesPairCode: string | null;
  devicesPairCodeExpiresAt: string | null;
  devicesPairPending: DevicePairPendingItem[];
  skills: SkillSummary[];
  cliSkills: import("./screens/cli-skills.js").CliSkillItem[];
  cliSkillExecutions: import("./screens/cli-skills.js").CliSkillExecutionItem[];
  skillPacks: SkillPack[];
  skillSpaceId: string | null;
  skillRoomId: string | null;
  skillRooms: RoomItem[];
  skillImportPreview: SkillImportPreview | null;
  skillImportApprovalId: string | null;
  financeSummary: FinanceCurrencySummary[];
  financeMixed: boolean;
  financeExpenses: FinanceExpenseItem[];
  financeInvoices: FinanceInvoiceItem[];
  widgets: WidgetSummary[];
  widgetDoc: WidgetDetail | null;
  recording: boolean;
  recognition: { stop: () => void } | null;
  mediaRecorder: MediaRecorder | null;
  mediaStream: MediaStream | null;
  voiceStartedAt: number | null;
  voiceTimer: number | null;
  voiceTimerLabel: string;
  voiceTranscribing: boolean;
  microphoneError: string | null;
  noteRecording: NoteType | null;
  noteCameraOpen: boolean;
  noteCameraFacing: "user" | "environment";
  noteElapsedMs: number;
  noteUploading: boolean;
  continuousVoice: boolean;
  voiceActive: boolean;
  liveVoice: boolean;
  liveStatus: LiveVoiceStatus;
  livePartial: string;
  liveMicLevel: number;
  liveHalfDuplex: boolean;
  liveApproval: { approvalId: string; turnId: string; action: string; reason: string; risk?: string } | null;
  liveToolStatus: string | null;
  liveArtifact: { artifactId: string; turnId: string; summary?: string; kind?: string } | null;
  liveSessionId: string | null;
  liveLastSeq: number;
  voiceSettings: { voice?: string; speed?: number; voices: string[]; defaultVoice?: string; providerId?: string | null };
  searchQuery: string;
  searchResults: SearchResults | null;
  digest: DigestData | null;
  workingChats: WorkingChatSummary[];
  selectedTrace: WorkingTrace | null;
  roomThread: { rootId: string; root: ChatMessage | null; replies: ChatMessage[] } | null;
  roomAgentOpen: boolean;
  roomAgentLoading: boolean;
  roomAgentCanEdit: boolean;
  roomAgentInstructions: string;
  roomAgentExamples: RoomAgentExample[];
  roomAgentUpdatedAt: string | null;
  roomAgentPersonaName: string;
  roomAgentPersonaAvatar: string;
  roomAgentPersonaColor: string;
  roomAgentPersonaIcon: string;
  roomAgentPersonaPublic: boolean;
  intentsOpen: boolean;
  intentsLoading: boolean;
  intents: EventIntentItem[];
  programsOrders: StandingOrderItem[];
  programsLoading: boolean;
  queueCount: number;
  chatBulkOpen: boolean;
  chatBulkSelection: string[];
  chatBulkUndo: { ids: string[]; action: "archive" | "unarchive" | "delete" | "restore"; expiresAt: number } | null;
  chatMenuOpen: boolean;
  createRoomOpen: boolean;
  createRoomMode: "group" | "direct" | "space";
  slashHelp: boolean;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  rooms: RoomItem[];
  roomPanel: "members" | "invite" | "telegram" | null;
  activeRoomId: string | null;
  activeRoom: RoomItem | null;
  roomAccess: { role: string | null; spaceRole?: string; canPostRoot: boolean; canReply: boolean; canManageMembers: boolean; canManageRoom: boolean; canManageAgent?: boolean } | null;
  roomMessages: ChatMessage[];
  roomMembers: RoomMemberItem[];
  spaceMembers: SpaceMemberItem[];
  roomInvites: RoomInviteItem[];
  roomTelegram: RoomTelegramState | null;
  roomHasMore: boolean;
  roomBefore: string | null;
  spacesLoading: boolean;
  roomsLoading: boolean;
  roomsTab: "rooms" | "people";
  peopleData: PeopleData | null;
  peopleLoading: boolean;
  peopleSearch: string;
  peopleFilter: PeopleFilter;
  peopleModal: "add" | "invite" | "invite-result" | "reentry-result" | "person" | null;
  selectedPersonId: string | null;
  peopleCandidates: PeopleCandidate[];
  peopleInviteResult: PeopleInviteResult | null;
  peopleReentryResult: PeopleAccessLinkResult | null;
  actionCenter: ActionCenterSnapshot | null;
  actionCenterLoading: boolean;
  actionCenterTab: "all" | "runs" | "approvals" | "artifacts";
  inboxItems: Array<{ id: string; kind: string; title: string; status: string; priority?: string; created_at?: string; conversation_id?: string | null; response?: Record<string, unknown> }>;
  inboxApprovals: Array<{ id: string; toolName: string; risk: string; status: string; conversationId?: string | null; createdAt?: string }>;
  inboxCounts: { pendingRequests: number; pendingApprovals: number };
  inboxFilter: "pending" | "history";
  selectedRunId: string | null;
  selectedRun: RunDetail | null;
  selectedRunLoading: boolean;
  artifacts: ActionCenterArtifact[];
  selectedArtifact: ActionCenterArtifact | null;
  selectedArtifactText: string | undefined;
}
