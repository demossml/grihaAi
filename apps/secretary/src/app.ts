/**
 * Гриша-Секретарь PWA (vanilla TypeScript + shadcn-style CSS).
 * Chat, voice input, tasks/reminders, memory, BYOK providers, widgets, settings.
 */
import type { ConversationSnapshot, GrihaSyncClient, JoinEvent, SyncTransport } from "@griha/client-runtime";

const API_BASE = (() => {
  const p = location.pathname;
  if (p.startsWith("/pult/app")) return "/pult/api/app";
  return "/api/app";
})();

type Screen = "chat" | "rooms" | "tasks" | "memory" | "providers" | "widgets" | "approvals" | "jobs" | "connectors" | "environments" | "skills" | "finance" | "members" | "assignments" | "search" | "digest" | "host" | "devices" | "workflows" | "traces" | "more" | "settings";

interface AppUser {
  id: string;
  tenantId: string;
  telegramId?: string;
  displayName?: string;
  role: string;
  timezone?: string;
}
interface MetaInfo {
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
    realtimeVoice?: boolean;
    liveStt?: boolean;
    connectors?: boolean;
    environments?: boolean;
    mcp?: boolean;
  };
  devLogin: boolean;
  ownerConfigured: boolean;
  appBaseUrl: string;
  botUsername?: string;
}
interface Conversation {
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
  updatedAt: string;
}
interface MemberSummary { id: string; displayName?: string; telegramId?: string; role: string; dailyTokenBudget?: number; usageToday?: { totalTokens: number; costUsd: number; calls: number }; usageMonth?: { totalTokens: number; costUsd: number; calls: number }; }
interface SpaceItem { id: string; name: string; kind: string; icon?: string; createdBy: string; createdAt: string; updatedAt: string; role?: string; roomCount?: number; unreadCount?: number; settings?: { adminSeesAll?: boolean } }
interface SpaceMemberItem { spaceId: string; userId: string; role: string; displayName?: string; telegramId?: string; createdAt: string }
interface RoomItem { id: string; spaceId: string; type: "group" | "direct"; visibility: "members" | "space"; title: string; icon?: string; description?: string; postingMode: "all_members" | "owners_only"; aiMode: "off" | "mention_only" | "always"; createdBy: string; createdAt: string; updatedAt: string; archivedAt?: string; role?: string | null; unreadCount?: number; lastReadSeq?: number; lastMessage?: { id: string; authorId?: string; authorType: string; preview: string; createdAt: string } }
interface RoomMemberItem { roomId: string; userId: string; role: string; displayName?: string; telegramId?: string; createdAt: string }
interface RoomInviteItem { id: string; role: string; expiresAt: string; maxUses: number; usedCount: number; revokedAt?: string; createdAt: string; url?: string; token?: string }
interface RoomTelegramBindingItem { chatId: string; mode: "inbound" | "outbound" | "both"; updatedAt?: string }
interface RoomTelegramState { enabled: boolean; binding: RoomTelegramBindingItem | null }
interface AssignmentSummary { id: string; title: string; instructions: string; status: string; allowedTools: string[]; assigneeUserId: string; assigneeName?: string; eventsCount?: number; createdAt: string; updatedAt: string; }
interface AssignmentEvent { id: number; type: string; actorUserId: string; payload: Record<string, unknown>; createdAt: string; }
interface AttachmentMeta { id: string; name: string; mime?: string; kind?: string; sizeBytes?: number; url?: string; }
interface ChatMessage {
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
  ui?: unknown;
}
interface SkillSummary {
  name: string;
  description: string;
  version?: string;
  tags?: string[];
  commands?: string[];
  autoCreated?: boolean;
  enabled?: boolean;
  spaceEnabled?: boolean;
  roomEnabled?: boolean;
  trustTier?: string;
  license?: string;
  compatibility?: string;
  requiredCapabilities?: string[];
  allowedTools?: string[];
  scripts?: string[];
  provenance?: { source?: string; repo?: string; commit?: string; path?: string; importedAt?: string };
}
interface SkillPack {
  id: string;
  name: string;
  description: string;
  skills: string[];
  missing?: string[];
}
interface SkillImportPreview {
  planId: string;
  planHash: string;
  name: string;
  version?: string;
  trustTier: string;
  files: Array<{ path: string; sha256: string }>;
  scripts: string[];
  requiredCapabilities: string[];
  allowedTools: string[];
  warnings: string[];
  repo: string;
  commit: string;
}
interface FinanceCurrencySummary { currency: string; total: number; totalMinor: number; count: number; byCategory: Record<string, number>; }
interface FinanceExpenseItem { id: string; date: string; vendor: string; amount: number; currency: string; category?: string; }
interface FinanceInvoiceItem { id: string; number: string; vendor?: string; amount: number; currency: string; dueDate?: string; status: string; }
interface ProviderPublic { id: string; kind: string; label?: string; baseUrl?: string; models: { main: string; fast?: string; reasoning?: string; vision?: string }; enabled: boolean; hasApiKey: boolean; keyHint?: string; legacyModels?: string[]; }
interface TaskItem { id: string; title: string; details?: string; status: string; dueAt?: string; priority?: string; timezone: string; }
interface ReminderItem { id: string; text: string; nextRunAt?: string; status: string; timezone: string; channel: string; schedule: { kind: string; at?: string; dtstart?: string; rrule?: string }; }
interface MemoryItem { id: string; kind: string; text: string; status: string; importance: number; updatedAt: string; sourceConversationId?: string; sourceMessageId?: string; }
interface WidgetSummary { id: string; title: string; description?: string; kind: string; status: string; version: number; updatedAt: string; }
interface ConnectorSummary { provider: string; title: string; description: string; configured: boolean; connected: boolean; status: string; scopes: string[]; accountLabel?: string; supportsCalendar: boolean; supportsEmail: boolean; }
interface EnvironmentSummary { id: string; name: string; baseUrl: string; modeCeiling: string; scopes: string[]; hasToken: boolean; createdAt: string; }
interface McpToolSummary { name: string; description: string; }
interface WidgetBlock {
  type: string;
  id?: string;
  title?: string;
  text?: string;
  tone?: string;
  items?: Array<Record<string, unknown>>;
  columns?: Array<{ key: string; label: string; type?: string }>;
  rows?: Array<Record<string, unknown>>;
  events?: Array<{ date: string; title: string; subtitle?: string; hours?: number; status?: string }>;
  tabs?: Array<{ label: string; blocks: WidgetBlock[] }>;
}
interface WidgetDetail extends WidgetSummary { document: { blocks: WidgetBlock[]; title: string; description?: string } }
interface WorkingChatSummary {
  key: string;
  chatId?: string;
  sessionId: string;
  title?: string;
  conversationId?: string;
  channel: string;
  traceCount: number;
  lastTraceId: string;
  lastStartedAt: string;
  lastStatus: string;
  lastErrorCode?: string;
}
interface TraceStepRecord {
  stepId: string;
  sequence: number;
  type: string;
  status: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}
interface WorkingTrace {
  traceId: string;
  sessionId: string;
  chatId?: string;
  agentVersion: string;
  status: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  stepCount: number;
  retryCount: number;
  errorCode?: string;
  taskOutcome?: string;
  steps: TraceStepRecord[];
}

class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, details?: Record<string, unknown>) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface Toast { text: string; kind: "ok" | "error"; }

type ApprovalItem = {
  id: string;
  toolName: string;
  risk: "low" | "medium" | "high";
  status: "pending" | "approved" | "rejected" | "expired" | "consumed";
  reason?: string;
  argsRedacted?: Record<string, unknown>;
  createdAt: string;
};

type PermissionMode = "readonly" | "strict" | "default" | "auto_safe";
type DialogueMode = "auto" | "chat" | "agent";
interface UsageSummary {
  today: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
  month: { inputTokens: number; outputTokens: number; totalTokens: number; costUsd: number; calls: number };
  breakdown: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
  breakdownMonth?: { contextTokens: number; summaryTokens: number; memoryTokens: number; toolSchemaTokens: number; cacheHitTokens: number };
}
interface SearchMessage { id: string; conversationId: string; conversationTitle?: string; role: string; content: string; createdAt: string; }
interface SearchGroups { conversations: Conversation[]; messages: SearchMessage[]; tasks: TaskItem[]; memory: MemoryItem[]; widgets: WidgetSummary[]; }
interface SearchResults { query: string; total: number; groups: SearchGroups; }
interface DigestData {
  generatedAt: string;
  tasks: { overdue: TaskItem[]; dueSoon: TaskItem[]; openCount: number };
  reminders: ReminderItem[];
  notifications: AppNotification[];
  conversations: Conversation[];
  usage: { today: UsageSummary["today"]; month: UsageSummary["month"]; breakdown: UsageSummary["breakdown"] };
}
interface AppNotification {
  id: string;
  kind: string;
  payload: { title: string; body: string; url?: string; tag?: string };
  status: string;
  createdAt: string;
}
interface BackgroundJob {
  id: string;
  kind: string;
  status: string;
  input: Record<string, unknown>;
  result?: unknown;
  error?: string;
  attempts: number;
  createdAt: string;
}

interface AppState {
  meta: MetaInfo | null;
  me: { user: AppUser; capabilities: string[] } | null;
  booting: boolean;
  online: boolean;
  onboardingDismissed: boolean;
  screen: Screen;
  error: string | null;
  authError: string | null;
  theme: "light" | "dark";
  toast: Toast | null;
  devPairCode: string | null;
  // chat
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
  // tasks
  tasks: TaskItem[];
  reminders: ReminderItem[];
  // memory
  memory: MemoryItem[];
  memoryQuery: string;
  // providers
  providers: ProviderPublic[];
  approvals: ApprovalItem[];
  permissionMode: PermissionMode;
  dialogueMode: DialogueMode;
  speakNextReply: boolean;
  ttsBuffer: string;
  ttsHadDelta: boolean;
  usage: UsageSummary | null;
  dailyTokenBudget: number;
  pushSubscribed: boolean;
  notifications: AppNotification[];
  members: MemberSummary[];
  assignments: AssignmentSummary[];
  assignmentEvents: AssignmentEvent[] | null;
  assignmentEventsTitle: string;
  shareInviteUrl: string | null;
  shareTelegramUrl: string | null;
  inviteCode: string;
  jobs: BackgroundJob[];
  connectors: ConnectorSummary[];
  connectorResult: { title: string; lines: string[] } | null;
  environments: EnvironmentSummary[];
  mcpTools: McpToolSummary[];
  devices: Array<{ id: string; name: string; platform?: string; scopes: string[]; createdAt: string; revokedAt?: string }>;
  devicesPairCode: string | null;
  skills: SkillSummary[];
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
  // widgets
  widgets: WidgetSummary[];
  widgetDoc: WidgetDetail | null;
  // voice
  recording: boolean;
  recognition: { stop: () => void } | null;
  mediaRecorder: MediaRecorder | null;
  mediaStream: MediaStream | null;
  voiceStartedAt: number | null;
  voiceTimer: number | null;
  voiceTimerLabel: string;
  voiceTranscribing: boolean;
  microphoneError: string | null;
  continuousVoice: boolean;
  voiceActive: boolean;
  liveVoice: boolean;
  voiceSettings: { voice?: string; speed?: number; voices: string[]; defaultVoice?: string; providerId?: string | null };
  searchQuery: string;
  searchResults: SearchResults | null;
  digest: DigestData | null;
  workingChats: WorkingChatSummary[];
  selectedTrace: WorkingTrace | null;
  roomThread: { rootId: string; root: ChatMessage | null; replies: ChatMessage[] } | null;
  chatMenuOpen: boolean;
  slashHelp: boolean;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  rooms: RoomItem[];
  roomPanel: "members" | "invite" | "telegram" | null;
  activeRoomId: string | null;
  activeRoom: RoomItem | null;
  roomAccess: { role: string | null; spaceRole?: string; canPostRoot: boolean; canReply: boolean; canManageMembers: boolean; canManageRoom: boolean } | null;
  roomMessages: ChatMessage[];
  roomMembers: RoomMemberItem[];
  spaceMembers: SpaceMemberItem[];
  roomInvites: RoomInviteItem[];
  roomTelegram: RoomTelegramState | null;
  roomHasMore: boolean;
  roomBefore: string | null;
  spacesLoading: boolean;
  roomsLoading: boolean;
}

const state: AppState = {
  meta: null,
  me: null,
  booting: true,
  online: true,
  onboardingDismissed: false,
  screen: "chat",
  error: null,
  authError: null,
  theme: "light",
  toast: null,
  devPairCode: null,
  chatReturnScreen: "more",
  chatPinnedToBottom: true,
  conversations: [],
  conversationId: null,
  messages: [],
  turnFeedback: {},
  composerText: "",
  pendingAttachments: [],
  sending: false,
  turnId: null,
  streamingText: "",
  activity: null,
  eventSource: null,
  conversationEvents: null,
  replyTo: null,
  tasks: [],
  reminders: [],
  memory: [],
  memoryQuery: "",
  providers: [],
  approvals: [],
  permissionMode: "default",
  dialogueMode: ((localStorage.getItem("griha_dialogue_mode") as DialogueMode) || "auto"),
  speakNextReply: false,
  ttsBuffer: "",
  ttsHadDelta: false,
  usage: null,
  dailyTokenBudget: 0,
  pushSubscribed: false,
  notifications: [],
  members: [],
  assignments: [],
  assignmentEvents: null,
  assignmentEventsTitle: "",
  shareInviteUrl: null,
  shareTelegramUrl: null,
  inviteCode: new URLSearchParams(location.search).get("invite") ?? "",
  jobs: [],
  connectors: [],
  connectorResult: null,
  environments: [],
  mcpTools: [],
  devices: [],
  devicesPairCode: null,
  skills: [],
  skillPacks: [],
  skillSpaceId: null,
  skillRoomId: null,
  skillRooms: [],
  skillImportPreview: null,
  skillImportApprovalId: null,
  financeSummary: [],
  financeMixed: false,
  financeExpenses: [],
  financeInvoices: [],
  widgets: [],
  widgetDoc: null,
  recording: false,
  recognition: null,
  mediaRecorder: null,
  mediaStream: null,
  voiceStartedAt: null,
  voiceTimer: null,
  voiceTimerLabel: "0:00",
  voiceTranscribing: false,
  microphoneError: null,
  continuousVoice: false,
  voiceActive: false,
  liveVoice: false,
  voiceSettings: { voices: [] },
  searchQuery: "",
  searchResults: null,
  digest: null,
  workingChats: [],
  selectedTrace: null,
  roomThread: null,
  chatMenuOpen: false,
  slashHelp: false,
  spaces: [],
  activeSpaceId: null,
  rooms: [],
  roomPanel: null,
  activeRoomId: null,
  activeRoom: null,
  roomAccess: null,
  roomMessages: [],
  roomMembers: [],
  spaceMembers: [],
  roomInvites: [],
  roomTelegram: null,
  roomHasMore: false,
  roomBefore: null,
  spacesLoading: false,
  roomsLoading: false,
};

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: string }>;
}
let deferredInstallPrompt: InstallPromptEvent | null = null;

function applyTheme(): void {
  const saved = localStorage.getItem("griha_secretary_theme");
  state.theme = saved === "dark" ? "dark" : saved === "light" ? "light" : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.body.classList.toggle("dark", state.theme === "dark");
}

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      credentials: "include",
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        ...(options.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(0, "network_error");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  const record = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  if (!res.ok || record?.ok === false) {
    const code = typeof record?.error === "string" ? record.error : `http_${res.status}`;
    throw new ApiError(res.status, code, record ?? undefined);
  }
  return data as T;
}

let syncClient: GrihaSyncClient | null = null;
let syncConversationId: string | null = null;
let hostOperations: Array<{ id: string; kind: string; status: string; riskLevel: string; createdAt: string; cwd?: string; errorMessage?: string }> = [];
let hostProposals: Array<{ id: string; title: string; goal: string; status: string; riskLevel: string; createdAt: string; branch: string }> = [];
let workflowRuns: Array<{ id: string; name: string; status: string; currentStep?: string | null; errorMessage?: string | null; createdAt: string; completedAt?: string | null }> = [];
const SYNC_EVENT_TYPES = ["message.created", "message.delta", "message.completed", "turn.started", "turn.finished"];

function createSyncTransport(): SyncTransport {
  return {
    snapshot: async (conversationId) => {
      const res = await apiFetch<{ snapshot: ConversationSnapshot }>(`/sync/snapshot/${encodeURIComponent(conversationId)}`);
      return res.snapshot;
    },
    stream: (conversationId, cursor, onEvent, signal) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        if (typeof EventSource === "undefined") {
          resolve();
          return promise;
        }
        const es = new EventSource(`${API_BASE}/sync/stream/${encodeURIComponent(conversationId)}?afterSeq=${cursor?.seq ?? 0}`);
        let closed = false;
        const close = (): void => {
          if (closed) return;
          closed = true;
          es.close();
          signal?.removeEventListener("abort", close);
          resolve();
        };
        const listener = (event: Event): void => {
          const message = event as MessageEvent;
          let data: Record<string, unknown> = {};
          try {
            const parsed: unknown = JSON.parse(message.data);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
          } catch {
            return;
          }
          const seq = Number(message.lastEventId || data.seq || 0);
          if (!Number.isFinite(seq) || seq <= 0) return;
          const rawPayload = data.payload;
          const payload = rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload) ? (rawPayload as Record<string, unknown>) : {};
          const joinEvent: JoinEvent = {
            conversationId,
            seq,
            type: event.type,
            payload,
            createdAt: typeof data.createdAt === "string" ? data.createdAt : new Date().toISOString(),
            eventLogId: conversationId,
          };
          onEvent(joinEvent);
        };
        for (const type of SYNC_EVENT_TYPES) es.addEventListener(type, listener);
        signal?.addEventListener("abort", close, { once: true });
        if (signal?.aborted) close();
        return promise;
      },
    sendMessage: async (input) =>
      apiFetch<{ turnId?: string; idempotent?: boolean }>("/sync/commands", {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: input.idempotencyKey,
          type: "send_message",
          conversationId: input.conversationId,
          text: input.text,
        }),
      }),
    cancelTurn: async (turnId) => {
      if (!state.conversationId) return;
      await apiFetch("/sync/commands", {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: `cancel:${turnId}:${Date.now()}`,
          type: "cancel_turn",
          conversationId: state.conversationId,
          turnId,
        }),
      });
    },
  };
}

function getSyncClient(): GrihaSyncClient | null {
  if (typeof GrihaRuntime === "undefined") return null;
  if (!syncClient) {
    syncClient = new GrihaRuntime.GrihaSyncClient({
      environmentId: location.origin,
      transport: createSyncTransport(),
      cache: new GrihaRuntime.StorageClientCache(localStorage),
      onMessages: (messages, activeTurn) => {
        if (!state.conversationId) return;
        state.messages = messages as unknown as ChatMessage[];
        if (activeTurn) state.turnId = activeTurn.id;
        render();
        if (state.chatPinnedToBottom) scrollThreadToBottom(false);
      },
    });
  }
  return syncClient;
}

function toast(text: string, kind: Toast["kind"] = "ok"): void {
  state.toast = { text, kind };
  render();
  setTimeout(() => {
    if (state.toast?.text === text) {
      state.toast = null;
      render();
    }
  }, 3200);
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    const map: Record<string, string> = {
      network_error: "Нет соединения с сервером",
      app_auth_required: "Нужно войти заново",
      pairing_invalid: "Код неверный или истёк",
      invite_invalid: "Приглашение недействительно или уже использовано",
      provider_not_found: "Провайдер не найден",
      api_key_required: "Укажите API-ключ",
      stt_not_configured: "Серверный STT не настроен — используется браузерный ввод",
      tts_not_configured: "Серверная озвучка не настроена",
      tts_daily_quota_exceeded: "Дневной лимит озвучки исчерпан",
      voice_daily_quota_exceeded: "Дневной лимит голосового ввода исчерпан",
      validation_error: "Проверьте поля формы",
      capability_denied: "Недостаточно прав для этого действия",
      conversation_read_only: "Чат доступен только для чтения",
      conversation_manage_forbidden: "Управлять чатом может только владелец или администратор",
      conversation_share_forbidden: "Поделиться чатом может только владелец или администратор",
      conversation_not_found: "Чат или комната не найдены",
      room_announcements_only: "В этой комнате новые сообщения могут публиковать только владелец и админы. Ответы в ветках доступны.",
      message_not_found: "Сообщение не найдено",
      reply_message_not_found: "Сообщение для ответа не найдено",
      turn_not_active: "Ход уже завершён",
      turn_not_found: "Ход не найден",
      attachment_not_found: "Вложение не найдено или недоступно",
      attachment_too_large: "Файл слишком большой",
      attachment_file_required: "Выберите файл",
      audio_too_large: "Аудио слишком большое",
      audio_empty: "Пустая запись",
      unsupported_audio_mime: "Этот формат аудио не поддерживается",
      member_not_found: "Участник не найден",
      user_not_found: "Пользователь не найден",
      owner_role_immutable: "Роль владельца изменить нельзя",
      admin_role_requires_owner: "Назначить администратора может только владелец",
      role_grant_forbidden: "Нельзя назначить эту роль",
      secret_not_allowed: "Текст похож на секрет (ключ/пароль) и не сохранён",
      daily_budget_exceeded: "Дневной лимит токенов исчерпан",
      provider_daily_limit_exceeded: "Дневной лимит провайдера исчерпан",
      provider_monthly_cost_limit_exceeded: "Месячный лимит стоимости провайдера исчерпан",
      provider_rate_limited: "Провайдер просит подождать (слишком много запросов)",
      provider_cooldown: "Провайдер временно на паузе после лимита — попробуйте позже",
      provider_rpm_limit_exceeded: "Слишком много запросов к провайдеру в минуту",
      provider_not_configured: "Провайдер не настроен",
      push_endpoint_forbidden: "Этот адрес уведомлений не поддерживается",
      too_many_streams: "Слишком много открытых потоков — закройте лишние вкладки",
      rate_limited: "Слишком часто — подождите немного",
      not_found: "Не найдено",
      internal_error: "Внутренняя ошибка сервера — попробуйте позже",
    };
    // R-33: always a human-readable message; unknown codes keep the technical code in parentheses.
    return map[error.code] ?? `Ошибка: ${error.code}`;
  }
  return error instanceof Error ? error.message : "Неизвестная ошибка";
}

function handleError(error: unknown): void {
  if (error instanceof ApiError && error.status === 401) {
    state.me = null;
    state.authError = "app_auth_required";
    state.booting = false;
    render();
    return;
  }
  state.error = errorText(error);
  render();
}

// ---------- boot/auth ----------
async function boot(): Promise<void> {
  applyTheme();
  state.online = navigator.onLine;
  state.onboardingDismissed = localStorage.getItem("griha_secretary_onboarding_v1") === "1";
  state.booting = true;
  state.error = null;
  render();
  try {
    state.meta = await apiFetch<MetaInfo>("/meta");
  } catch {
    state.meta = null;
  }
  if (state.meta?.features.continuousVoice && localStorage.getItem("griha_continuous_voice") === "1") {
    state.continuousVoice = true;
    state.voiceActive = true;
  } else {
    state.continuousVoice = false;
    state.voiceActive = false;
    localStorage.removeItem("griha_continuous_voice");
  }
  try {
    const me = await apiFetch<{ ok: true; user: AppUser; capabilities: string[]; permissionMode?: PermissionMode; dailyTokenBudget?: number }>("/me");
    state.me = { user: me.user, capabilities: me.capabilities };
    state.permissionMode = me.permissionMode ?? "default";
    state.dailyTokenBudget = me.dailyTokenBudget ?? 0;
    state.authError = null;
    state.booting = false;
    if (state.inviteCode) {
      try {
        const accepted = await apiFetch<{ room: RoomItem; spaceMembershipCreated?: boolean }>(`/room-invites/${encodeURIComponent(state.inviteCode)}/accept`, { method: "POST", body: "{}" });
        state.inviteCode = "";
        const url = new URL(location.href);
        url.searchParams.delete("invite");
        history.replaceState(null, "", url.toString());
        state.activeSpaceId = accepted.room.spaceId;
        state.screen = "rooms";
        await loadRooms();
        await openRoom(accepted.room.id);
        return;
      } catch {
        /* not a room invite; keep for legacy invite claim */
      }
    }
    const params = new URLSearchParams(location.search);
    const deepSpace = params.get("space");
    const deepRoom = params.get("room");
    const deepThread = params.get("thread");
    if (deepSpace) state.activeSpaceId = deepSpace;
    if (deepRoom) {
      state.screen = "rooms";
      await loadRooms();
      if (deepSpace) await selectSpace(deepSpace);
      await openRoom(deepRoom);
      if (deepThread) {
        try { await loadRoomThread(deepThread); } catch { /* ignore */ }
      }
      render();
      return;
    }
    await loadCurrent();
    render();
  } catch (error) {
    state.me = null;
    state.booting = false;
    state.authError = error instanceof ApiError ? error.code : "network_error";
    if (error instanceof ApiError && error.status === 0) state.authError = "network_error";
    render();
  }
}

async function openScreen(screen: Screen): Promise<void> {
  if (screen === "chat" && state.screen !== "chat") state.chatReturnScreen = state.screen;
  if (state.screen === "chat" && screen !== "chat") cleanupVoice();
  if (screen !== "chat" && state.activeRoomId) {
    state.activeRoomId = null;
    state.activeRoom = null;
    state.roomAccess = null;
    state.roomMessages = [];
    state.roomMembers = [];
    state.roomPanel = null;
    state.conversationEvents?.close();
    state.conversationEvents = null;
  }
  state.screen = screen;
  state.error = null;
  render();
  await loadCurrent();
  render();
}

async function loadCurrent(): Promise<void> {
  if (!state.me) return;
  state.error = null;
  try {
    if (state.screen === "chat") await loadChat();
    else if (state.screen === "rooms") await loadRooms();
    else if (state.screen === "tasks") await loadTasks();
    else if (state.screen === "memory") await loadMemory();
    else if (state.screen === "providers") await loadProviders();
    else if (state.screen === "widgets") await loadWidgets();
    else if (state.screen === "approvals") await loadApprovals();
    else if (state.screen === "jobs") await loadJobs();
    else if (state.screen === "connectors") await loadConnectors();
    else if (state.screen === "environments") await loadEnvironments();
    else if (state.screen === "skills") await loadSkills();
    else if (state.screen === "finance") await loadFinance();
    else if (state.screen === "settings") await Promise.all([loadUsage(), loadPushState(), loadVoiceSettings()]);
    else if (state.screen === "members") await loadMembers();
    else if (state.screen === "assignments") await loadAssignments();
    else if (state.screen === "search") await loadSearch();
    else if (state.screen === "digest") await loadDigest();
    else if (state.screen === "host") await loadHost();
    else if (state.screen === "devices") await loadDevices();
    else if (state.screen === "workflows") await loadWorkflows();
    else if (state.screen === "traces") await loadWorkingChats();
  } catch (error) {
    handleError(error);
  }
}

// ---------- chat ----------
async function loadRooms(): Promise<void> {
  state.spacesLoading = true;
  try {
    const res = await apiFetch<{ spaces: SpaceItem[] }>("/spaces");
    state.spaces = res.spaces;
    const saved = localStorage.getItem("griha_active_space");
    const preferred = res.spaces.find((space) => space.id === saved) ?? res.spaces[0];
    state.activeSpaceId = preferred?.id ?? null;
    if (state.activeSpaceId) {
      localStorage.setItem("griha_active_space", state.activeSpaceId);
      const [roomsResult, membersResult] = await Promise.all([
        apiFetch<{ rooms: RoomItem[] }>(`/spaces/${encodeURIComponent(state.activeSpaceId)}/rooms`),
        apiFetch<{ members: SpaceMemberItem[] }>(`/spaces/${encodeURIComponent(state.activeSpaceId)}/members`).catch(() => ({ members: [] })),
      ]);
      state.rooms = roomsResult.rooms;
      state.spaceMembers = membersResult.members;
    } else {
      state.rooms = [];
      state.spaceMembers = [];
    }
  } finally {
    state.spacesLoading = false;
  }
}

async function selectSpace(spaceId: string): Promise<void> {
  state.activeSpaceId = spaceId;
  localStorage.setItem("griha_active_space", spaceId);
  const [roomsResult, membersResult] = await Promise.all([
    apiFetch<{ rooms: RoomItem[] }>(`/spaces/${encodeURIComponent(spaceId)}/rooms`),
    apiFetch<{ members: SpaceMemberItem[] }>(`/spaces/${encodeURIComponent(spaceId)}/members`).catch(() => ({ members: [] })),
  ]);
  state.rooms = roomsResult.rooms;
  state.spaceMembers = membersResult.members;
  render();
}

async function createSpace(input: { name: string; kind: string; icon?: string; withDefaultRooms?: boolean }): Promise<void> {
  const res = await apiFetch<{ space: SpaceItem }>("/spaces", { method: "POST", body: JSON.stringify(input) });
  state.spaces.unshift(res.space);
  state.activeSpaceId = res.space.id;
  localStorage.setItem("griha_active_space", res.space.id);
  await loadRooms();
  render();
}

async function createRoom(input: { title: string; icon?: string; description?: string; visibility?: string; postingMode?: string; aiMode?: string }): Promise<void> {
  if (!state.activeSpaceId) return;
  const res = await apiFetch<{ room: RoomItem }>(`/spaces/${encodeURIComponent(state.activeSpaceId)}/rooms`, { method: "POST", body: JSON.stringify(input) });
  state.rooms.unshift(res.room);
  await openRoom(res.room.id);
}

async function openDirectRoom(userId: string): Promise<void> {
  if (!state.activeSpaceId) return;
  const res = await apiFetch<{ room: RoomItem }>(`/spaces/${encodeURIComponent(state.activeSpaceId)}/direct`, { method: "POST", body: JSON.stringify({ userId }) });
  await loadRooms();
  await openRoom(res.room.id);
}

function mergeRoomMessages(latest: ChatMessage[], existing: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const message of existing) byId.set(message.id, message);
  for (const message of latest) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

async function refreshActiveRoomAccess(): Promise<boolean> {
  const roomId = state.activeRoomId;
  if (!roomId) return true;
  try {
    const res = await apiFetch<{ room: RoomItem; access: AppState["roomAccess"] }>(`/rooms/${encodeURIComponent(roomId)}`);
    if (state.activeRoomId !== roomId) return true;
    state.activeRoom = res.room;
    state.roomAccess = res.access;
    return true;
  } catch {
    if (state.activeRoomId === roomId) {
      state.roomAccess = null;
      state.error = "Доступ к комнате отозван";
      state.conversationEvents?.close();
      state.conversationEvents = null;
    }
    return false;
  }
}

async function loadTurnFeedbackForMessages(messages: ChatMessage[]): Promise<void> {
  const turnIds = [
    ...new Set(
      messages
        .map((message) => message.turnId)
        .filter((id): id is string => typeof id === "string" && id.length > 0 && state.turnFeedback[id] === undefined),
    ),
  ].slice(0, 100);
  if (turnIds.length === 0) return;
  const res = await apiFetch<{ feedback: Record<string, { rating: -1 | 0 | 1 }> }>(`/chat/feedback?turnIds=${encodeURIComponent(turnIds.join(","))}`);
  for (const turnId of turnIds) state.turnFeedback[turnId] = res.feedback[turnId]?.rating ?? 0;
}

async function openRoom(roomId: string): Promise<void> {
  state.activeRoomId = roomId;
  state.roomThread = null;
  state.replyTo = null;
  state.roomHasMore = false;
  state.roomBefore = null;
  state.conversationId = roomId;
  state.roomTelegram = null;
  state.screen = "chat";
  render();
  await loadActiveRoom();
  render();
}

async function loadActiveRoom(): Promise<void> {
  const roomId = state.activeRoomId;
  if (!roomId) return;
  const [res, messagesRes, membersRes] = await Promise.all([
    apiFetch<{ room: RoomItem; access: AppState["roomAccess"] }>(`/rooms/${encodeURIComponent(roomId)}`),
    apiFetch<{ messages: ChatMessage[]; hasMore?: boolean; lastEventSeq?: number }>(`/rooms/${encodeURIComponent(roomId)}/messages?rootOnly=1&limit=100`),
    apiFetch<{ members: RoomMemberItem[] }>(`/rooms/${encodeURIComponent(roomId)}/members`).catch(() => ({ members: [] })),
  ]);
  if (state.activeRoomId !== roomId) return;
  state.activeRoom = res.room;
  state.roomAccess = res.access;
  state.roomMessages = messagesRes.messages;
  state.messages = messagesRes.messages;
  void loadTurnFeedbackForMessages(messagesRes.messages).then(() => {
    if (state.activeRoomId === roomId) render();
  }).catch(() => {});
  state.roomHasMore = messagesRes.hasMore === true;
  state.roomBefore = messagesRes.messages[0]?.createdAt ?? null;
  state.roomMembers = membersRes.members;
  state.chatPinnedToBottom = true;
  try {
    await apiFetch(`/rooms/${encodeURIComponent(roomId)}/read`, {
      method: "POST",
      body: JSON.stringify(messagesRes.lastEventSeq !== undefined ? { seq: messagesRes.lastEventSeq } : {}),
    });
  } catch { /* best effort */ }
  subscribeConversation(roomId);
}

async function loadChat(): Promise<void> {
  if (state.activeRoomId) {
    await loadActiveRoom();
    await Promise.allSettled([loadProviders(), loadApprovals()]);
    return;
  }
  const res = await apiFetch<{ conversations: Conversation[] }>("/chat");
  state.conversations = res.conversations;
  if (!state.conversationId) {
    // Keep the default chat as a regular conversation; rooms are opened from the Rooms screen.
    const preferred = res.conversations.find((c) => !c.roomKey && c.kind !== "group");
    if (preferred) state.conversationId = preferred.id;
  }
  state.chatPinnedToBottom = true;
  if (state.conversationId) {
    await loadMessages();
    subscribeConversation(state.conversationId);
  }
  await Promise.allSettled([loadProviders(), loadApprovals()]);
}

async function loadRoomThread(rootId: string): Promise<void> {
  const conversationId = state.activeRoomId ?? state.conversationId;
  if (!conversationId) return;
  if (state.activeRoomId) {
    const res = await apiFetch<{ root: ChatMessage; replies: ChatMessage[] }>(`/rooms/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(rootId)}/thread`);
    if (state.activeRoomId !== conversationId) return;
    state.roomThread = { rootId, root: res.root, replies: res.replies };
    render();
    return;
  }
  const res = await apiFetch<{ root: ChatMessage; replies: ChatMessage[] }>(`/chat/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(rootId)}/thread`);
  if (state.conversationId !== conversationId) return;
  state.roomThread = { rootId, root: res.root, replies: res.replies };
  render();
}

async function loadMessages(): Promise<void> {
  const conversationId = state.conversationId;
  if (!conversationId) {
    state.messages = [];
    return;
  }
  if (state.activeRoomId) {
    const res = await apiFetch<{ messages: ChatMessage[]; hasMore?: boolean }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/messages?rootOnly=1&limit=100`);
    if (state.activeRoomId !== conversationId) return;
    const hadMessages = state.messages.length > 0;
    const merged = mergeRoomMessages(res.messages, state.messages);
    state.roomMessages = merged;
    state.messages = merged;
    void loadTurnFeedbackForMessages(merged).then(() => {
      if (state.activeRoomId === conversationId) render();
    }).catch(() => {});
    if (!hadMessages) state.roomHasMore = res.hasMore === true;
    state.roomBefore = merged[0]?.createdAt ?? null;
    return;
  }
  if (activeConversation()?.roomKey) {
    const res = await apiFetch<{ messages: ChatMessage[]; activeTurn?: { id: string; status: string } }>(`/chat/${encodeURIComponent(conversationId)}/messages?rootOnly=1&limit=100`);
    if (state.conversationId !== conversationId) return;
    state.messages = res.messages;
    void loadTurnFeedbackForMessages(res.messages).then(() => {
      if (state.conversationId === conversationId) render();
    }).catch(() => {});
    if (res.activeTurn) {
      state.turnId = res.activeTurn.id;
      state.sending = true;
    }
    return;
  }
  const sync = getSyncClient();
  if (sync) {
    try {
      const snapshot = await sync.openConversation(conversationId);
      if (state.conversationId !== conversationId) return;
      state.messages = snapshot.messages as ChatMessage[];
      void loadTurnFeedbackForMessages(state.messages).then(() => {
        if (state.conversationId === conversationId) render();
      }).catch(() => {});
      if (snapshot.activeTurn) state.turnId = snapshot.activeTurn.id;
      return;
    } catch (error) {
      const cached = sync.getCachedSnapshot(conversationId);
      if (cached) {
        state.messages = cached.messages as ChatMessage[];
        if (cached.activeTurn) state.turnId = cached.activeTurn.id;
        return;
      }
      throw error;
    }
  }
  const res = await apiFetch<{ messages: ChatMessage[] }>(`/chat/${encodeURIComponent(conversationId)}/messages?limit=100`);
  state.messages = res.messages;
  void loadTurnFeedbackForMessages(state.messages).then(() => {
    if (state.conversationId === conversationId) render();
  }).catch(() => {});
}

async function loadOlderRoomMessages(): Promise<void> {
  const roomId = state.activeRoomId;
  const before = state.roomBefore;
  if (!roomId || !before || !state.roomHasMore) return;
  const res = await apiFetch<{ messages: ChatMessage[]; hasMore?: boolean }>(
    `/rooms/${encodeURIComponent(roomId)}/messages?rootOnly=1&limit=100&before=${encodeURIComponent(before)}`,
  );
  if (state.activeRoomId !== roomId) return;
  const known = new Set(state.messages.map((message) => message.id));
  const older = res.messages.filter((message) => !known.has(message.id));
  state.messages = [...older, ...state.messages];
  state.roomMessages = state.messages;
  state.roomHasMore = res.hasMore === true;
  state.roomBefore = older[0]?.createdAt ?? state.roomBefore;
  render();
}

/**
 * R-33: live updates for shared/group chats — subscribe to /chat/:id/events, dedupe by
 * messageId and reload the thread (no full page reload, no duplicate rows).
 */
function subscribeConversation(conversationId: string | null): void {
  if (state.conversationEvents) {
    state.conversationEvents.close();
    state.conversationEvents = null;
  }
  if (state.activeRoomId && conversationId) {
    const es = new EventSource(`${API_BASE}/rooms/${encodeURIComponent(conversationId)}/events`);
    state.conversationEvents = es;
    let pendingReload: number | null = null;
    let pendingAccessRefresh = false;
    const scheduleReload = (refreshAccess = false): void => {
      pendingAccessRefresh = pendingAccessRefresh || refreshAccess;
      if (pendingReload !== null) return;
      pendingReload = window.setTimeout(() => {
        pendingReload = null;
        const refresh = pendingAccessRefresh;
        pendingAccessRefresh = false;
        if (state.activeRoomId !== conversationId) return;
        void Promise.allSettled([
          loadMessages(),
          refresh ? refreshActiveRoomAccess() : Promise.resolve(true),
        ])
          .then(async () => {
            if (state.activeRoomId !== conversationId) return;
            if (state.roomThread) await loadRoomThread(state.roomThread.rootId);
            render();
            if (state.chatPinnedToBottom) scrollThreadToBottom(false);
          })
          .catch(() => undefined);
      }, 200);
    };
    for (const type of ["message.created", "room.message.deleted"]) {
      es.addEventListener(type, () => scheduleReload(false));
    }
    for (const type of ["room.member.added", "room.member.removed", "room.member.role_changed", "room.updated", "room.archived"]) {
      es.addEventListener(type, () => scheduleReload(true));
    }
    es.addEventListener("room.access_revoked", () => {
      es.close();
      state.conversationEvents = null;
      state.roomAccess = null;
      state.error = "Доступ к комнате отозван";
      render();
    });
    return;
  }
  const room = Boolean(activeConversation()?.roomKey);
  if (room && syncConversationId && syncClient) {
    syncClient.unsubscribe(syncConversationId);
    syncConversationId = null;
  }
  const sync = room ? null : getSyncClient();
  if (sync) {
    if (syncConversationId && syncConversationId !== conversationId) sync.unsubscribe(syncConversationId);
    if (!conversationId) {
      if (syncConversationId) sync.unsubscribe(syncConversationId);
      syncConversationId = null;
      return;
    }
    syncConversationId = conversationId;
    sync.subscribe(conversationId);
    return;
  }
  if (!conversationId) return;
  const es = new EventSource(`${API_BASE}/chat/${encodeURIComponent(conversationId)}/events`);
  state.conversationEvents = es;
  let pendingReload: number | null = null;
  const scheduleReload = (): void => {
    if (pendingReload !== null) return;
    pendingReload = window.setTimeout(() => {
      pendingReload = null;
      if (state.conversationId !== conversationId) return;
      void loadMessages()
        .then(async () => {
          if (state.roomThread) await loadRoomThread(state.roomThread.rootId);
          render();
          if (state.chatPinnedToBottom) scrollThreadToBottom(false);
        })
        .catch(() => undefined);
    }, 200);
  };
  es.addEventListener("message.created", (ev) => {
    const payload = (() => {
      try {
        return JSON.parse((ev as MessageEvent).data) as { messageId?: string; role?: string };
      } catch {
        return {};
      }
    })();
    // Dedupe: our own optimistic/local messages and already-rendered rows are ignored.
    if (payload.messageId && state.messages.some((m) => m.id === payload.messageId)) return;
    // The streaming turn already renders the assistant reply live; only other messages need a reload.
    if (state.sending && payload.role === "assistant") return;
    scheduleReload();
  });
}

function makeIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* ignore */
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function parseQuickReminder(input: string): { text: string; at: string } {
  let work = input.trim();
  let date = new Date();
  const inMatch = work.match(/через\s+(\d+)\s*(мин|минут[а-я]*|ч|час[а-я]*)/i);
  if (inMatch) {
    const amount = Number(inMatch[1]);
    const isHours = /^ч/i.test(inMatch[2] ?? "");
    date = new Date(date.getTime() + amount * 60_000 * (isHours ? 60 : 1));
    work = work.replace(inMatch[0], "").trim();
  } else {
    const tomorrow = work.match(/завтра(?:\s+в\s+(\d{1,2})(?::(\d{2}))?)?/i);
    if (tomorrow) {
      date = new Date();
      date.setDate(date.getDate() + 1);
      date.setHours(Number(tomorrow[1] ?? 9), Number(tomorrow[2] ?? 0), 0, 0);
      work = work.replace(tomorrow[0], "").trim();
    } else {
      date = new Date(date.getTime() + 60 * 60_000);
    }
  }
  return { text: work || input.trim(), at: date.toISOString() };
}

async function handleSlashCommand(input: string): Promise<boolean> {
  const commandMatch = input.trim().match(/^(\/[a-zA-Zа-яА-Я]+)(?:\s+([\s\S]*))?$/);
  if (!commandMatch) return false;
  const command = (commandMatch[1] ?? "").toLowerCase();
  const arg = (commandMatch[2] ?? "").trim();
  if (command === "/help") {
    state.slashHelp = true;
    return true;
  }
  if (command === "/brief") {
    await openScreen("digest");
    return true;
  }
  if (command === "/search") {
    state.searchQuery = arg;
    await openScreen("search");
    return true;
  }
  if (command === "/why") {
    if (!state.conversationId) {
      toast("Нет активного диалога", "error");
      return true;
    }
    const res = await apiFetch<{ turnId: string | null; decision: Record<string, unknown> | null }>(`/chat/${encodeURIComponent(state.conversationId)}/decision`);
    if (!res.decision) {
      toast("Решений пока нет", "error");
      return true;
    }
    const decision = res.decision;
    const tools = Array.isArray(decision.selectedTools) ? decision.selectedTools.join(", ") || "нет" : "нет";
    const scopes = Array.isArray(decision.decisionMemoryScopes) ? decision.decisionMemoryScopes.join(", ") || "нет" : "нет";
    const lines = [
      `Решение: ${String(decision.decisionDomain ?? "chat")} / ${String(decision.decisionAction ?? "chat.reply")}`,
      `Навык: ${String(decision.decisionSkill ?? "нет")}`,
      `Инструменты: ${tools}`,
      `Память: ${scopes}`,
      `Подтверждение: ${decision.decisionApprovalRequired ? "требуется" : "не требуется"}`,
    ];
    state.messages.push({ id: `local-why-${Date.now()}`, role: "assistant", content: lines.join("\n"), createdAt: new Date().toISOString() });
    return true;
  }
  if (command === "/new") {
    newChat();
    return true;
  }
  if (command === "/task") {
    if (!arg) {
      toast("Укажите задачу: /task название", "error");
      return true;
    }
    await apiFetch("/tasks", { method: "POST", body: JSON.stringify({ title: arg.slice(0, 300), ...(state.conversationId ? { conversationId: state.conversationId } : {}) }) });
    toast("Задача создана");
    return true;
  }
  if (command === "/remind") {
    if (!arg) {
      toast("Укажите текст: /remind позвонить через 10 минут", "error");
      return true;
    }
    const parsed = parseQuickReminder(arg);
    await apiFetch("/reminders", {
      method: "POST",
      body: JSON.stringify({
        text: parsed.text.slice(0, 500),
        schedule: { kind: "once", at: parsed.at },
        timezone: state.me?.user.timezone ?? "Europe/Moscow",
        channel: "both",
      }),
    });
    toast("Напоминание создано");
    return true;
  }
  return false;
}

async function sendMessage(): Promise<void> {
  const text = state.composerText.trim();
  const pendingAttachments = [...state.pendingAttachments];
  // R-33: while a turn is streaming, a new message becomes a steering note for that turn.
  if (state.sending && state.turnId) {
    if (!text || state.recording || state.voiceTranscribing) return;
    try {
      await apiFetch(`/chat/turns/${encodeURIComponent(state.turnId)}/steer`, { method: "POST", body: JSON.stringify({ text }) });
      state.composerText = "";
      toast("Уточнение отправлено");
      render();
    } catch (error) {
      handleError(error);
    }
    return;
  }
  if ((!text && pendingAttachments.length === 0) || state.sending || state.recording || state.voiceTranscribing) return;
  if (pendingAttachments.length === 0 && text.startsWith("/") && (await handleSlashCommand(text))) {
    state.composerText = "";
    state.slashHelp = false;
    render();
    focusComposer();
    return;
  }
  const wantsVoice = state.speakNextReply || state.voiceActive || state.continuousVoice;
  const room = Boolean(state.activeRoomId || activeConversation()?.roomKey);
  const replyTarget = state.replyTo ?? (state.roomThread
    ? { id: state.roomThread.rootId, preview: state.roomThread.root?.content.slice(0, 80) ?? "" }
    : null);
  stopSpeech();
  state.sending = true;
  state.error = null;
  state.composerText = "";
  state.pendingAttachments = [];
  state.streamingText = "";
  state.activity = null;
  state.chatPinnedToBottom = true;
  let localUserAdded = false;
  try {
    if (!state.conversationId) {
      const conv = await apiFetch<{ conversation: Conversation }>("/chat", { method: "POST", body: JSON.stringify({ title: text.slice(0, 60) }) });
      state.conversations.unshift(conv.conversation);
      state.conversationId = conv.conversation.id;
      subscribeConversation(state.conversationId);
    }
    const endpoint = state.activeRoomId
      ? `/rooms/${encodeURIComponent(state.activeRoomId)}/messages`
      : `/chat/${encodeURIComponent(state.conversationId)}/messages`;
    const res = await apiFetch<{ turnId?: string; aiTriggered?: boolean; stored?: boolean; storedText?: string; message?: ChatMessage }>(endpoint, {
      method: "POST",
      headers: { "Idempotency-Key": makeIdempotencyKey() },
      body: JSON.stringify({
        text,
        ...(state.activeRoomId ? {} : { dialogueMode: state.dialogueMode }),
        ...(replyTarget ? { replyToMessageId: replyTarget.id } : {}),
        ...(pendingAttachments.length ? { attachments: pendingAttachments.map((a) => ({ id: a.id })) } : {}),
      }),
    });
    state.replyTo = null;
    if (room || getSyncClient()) {
      await loadMessages();
    } else {
      state.messages.push({ id: `local-${Date.now()}`, role: "user", content: res.storedText ?? text, createdAt: new Date().toISOString(), ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}) });
      localUserAdded = true;
    }
    if (room && replyTarget) {
      try { await loadRoomThread(replyTarget.id); } catch { /* thread will refresh on next event */ }
    }
    if (res.aiTriggered === false || !res.turnId) {
      state.sending = false;
      state.turnId = null;
      render();
      scrollThreadToBottom(false);
      focusComposer();
      return;
    }
    state.turnId = res.turnId;
    render();
    scrollThreadToBottom(false);
    focusComposer();
    if (state.meta?.devLogin) kickDevWorker();
    subscribeTurn(res.turnId);
    if (wantsVoice) scheduleThinkingFiller();
  } catch (error) {
    if (!localUserAdded) {
      state.composerText = text;
      state.pendingAttachments = pendingAttachments;
    }
    state.sending = false;
    handleError(error);
    focusComposer();
  }
}

async function kickDevWorker(): Promise<void> {
  try {
    let guard = 0;
    while (guard++ < 10) {
      const res = await apiFetch<{ processed: boolean }>("/dev/tick", { method: "POST" });
      if (!res.processed) break;
    }
  } catch {
    /* worker may be disabled */
  }
}

function subscribeTurn(turnId: string): void {
  if (state.eventSource) state.eventSource.close();
  // R-11: no ?afterSeq=0 — the browser sends Last-Event-ID on automatic reconnect,
  // and the server resumes strictly after the last delivered event.
  const es = new EventSource(`${API_BASE}/chat/turns/${encodeURIComponent(turnId)}/stream`);
  state.eventSource = es;
  let lastSeq = 0;
  const isDuplicate = (ev: MessageEvent): boolean => {
    const seq = Number(ev.lastEventId || 0);
    if (Number.isFinite(seq) && seq > 0) {
      if (seq <= lastSeq) return true;
      lastSeq = seq;
      return false;
    }
    return false;
  };
  es.addEventListener("message.delta", (ev) => {
    if (isDuplicate(ev as MessageEvent)) return;
    const payload = JSON.parse((ev as MessageEvent).data) as { text?: string };
    if (fillerActive) {
      stopSpeech();
      fillerActive = false;
    }
    state.streamingText += payload.text ?? "";
    if (state.speakNextReply && payload.text) {
      state.ttsHadDelta = true;
      state.ttsBuffer += payload.text;
      flushTtsBuffer(false);
    }
    updateStreamingDOM();
  });
  // R-39: approval lifecycle in the live stream — the card appears without a reload.
  es.addEventListener("approval.required", (ev) => {
    if (isDuplicate(ev as MessageEvent)) return;
    let toolName = "";
    try {
      toolName = (JSON.parse((ev as MessageEvent).data) as { toolName?: string }).toolName ?? "";
    } catch {
      /* ignore malformed payloads */
    }
    state.activity = toolName ? `Нужно подтверждение: ${toolName}` : "Нужно подтверждение";
    void loadApprovals().then(() => {
      render();
      if (state.chatPinnedToBottom) scrollThreadToBottom(false);
    });
  });
  es.addEventListener("approval.resolved", (ev) => {
    if (isDuplicate(ev as MessageEvent)) return;
    let status = "";
    try {
      status = (JSON.parse((ev as MessageEvent).data) as { status?: string }).status ?? "";
    } catch {
      /* ignore */
    }
    state.activity = status === "rejected" ? "Действие отклонено" : "Подтверждение получено";
    void loadApprovals().then(() => updateStreamingDOM());
  });
  es.addEventListener("approval.expired", (ev) => {
    if (isDuplicate(ev as MessageEvent)) return;
    state.activity = "Подтверждение истекло";
    void loadApprovals().then(() => updateStreamingDOM());
  });
  es.addEventListener("message.completed", (ev) => {
    if (isDuplicate(ev as MessageEvent)) return;
    const payload = JSON.parse((ev as MessageEvent).data) as { content?: string };
    if (fillerActive) {
      stopSpeech();
      fillerActive = false;
    }
    state.streamingText = payload.content ?? state.streamingText;
    if (state.speakNextReply) {
      if (!state.ttsHadDelta && state.streamingText.trim()) queueSpeech(state.streamingText.trim());
      else flushTtsBuffer(true);
      state.speakNextReply = false;
      state.ttsHadDelta = false;
      state.ttsBuffer = "";
    }
    updateStreamingDOM();
  });
  es.addEventListener("tool.started", (ev) => {
    const payload = JSON.parse((ev as MessageEvent).data) as { name?: string };
    state.activity = payload.name ? `Инструмент: ${payload.name}…` : "Выполняю действие…";
    updateStreamingDOM();
  });
  es.addEventListener("tool.finished", (ev) => {
    const payload = JSON.parse((ev as MessageEvent).data) as { name?: string; ok?: boolean };
    state.activity = payload.ok === false ? `Ошибка инструмента: ${payload.name ?? ""}` : `Готово: ${payload.name ?? "действие"}`;
    updateStreamingDOM();
  });
  es.addEventListener("steer.consumed", () => {
    state.activity = "Уточнение принято";
    updateStreamingDOM();
  });
  es.addEventListener("turn.failed", (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as { error?: string };
      state.error = payload.error ?? "turn_failed";
    } catch {
      state.error = "turn_failed";
    }
  });
  es.addEventListener("done", () => {
    if (fillerActive) {
      stopSpeech();
      fillerActive = false;
    }
    if (state.speakNextReply) {
      flushTtsBuffer(true);
      state.speakNextReply = false;
      state.ttsHadDelta = false;
    }
    es.close();
    state.eventSource = null;
    state.sending = false;
    state.turnId = null;
    state.streamingText = "";
    state.activity = null;
    void finishTurnRefresh();
    if (state.continuousVoice) scheduleContinuousResume(400);
  });
  es.onerror = () => {
    // Let browser reconnect; if turn already completed, refresh on next poll.
    if (!state.sending) es.close();
  };
}

async function finishTurnRefresh(): Promise<void> {
  try {
    await loadMessages();
    if (state.roomThread) await loadRoomThread(state.roomThread.rootId);
  } catch {
    /* keep optimistic */
  }
  render();
  if (state.chatPinnedToBottom) scrollThreadToBottom(true);
}

async function cancelTurn(): Promise<void> {
  stopSpeech();
  state.speakNextReply = false;
  if (!state.turnId) return;
  const turnId = state.turnId;
  try {
    await apiFetch(`/chat/turns/${encodeURIComponent(turnId)}/cancel`, { method: "POST" });
  } catch {
    /* best effort */
  }
  state.eventSource?.close();
  state.eventSource = null;
  state.turnId = null;
  state.sending = false;
  state.streamingText = "";
  state.activity = null;
  await finishTurnRefresh();
}

function newChat(): void {
  stopSpeech();
  state.speakNextReply = false;
  cleanupVoice();
  state.eventSource?.close();
  state.eventSource = null;
  state.conversationEvents?.close();
  state.conversationEvents = null;
  state.replyTo = null;
  state.roomThread = null;
  state.conversationId = null;
  state.activeRoomId = null;
  state.activeRoom = null;
  state.roomAccess = null;
  state.roomMessages = [];
  state.messages = [];
  state.streamingText = "";
  state.activity = null;
  state.turnId = null;
  state.sending = false;
  state.chatPinnedToBottom = true;
  render();
  focusComposer();
}

// ---------- voice ----------
function formatVoiceDuration(startedAt: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function preferredAudioMime(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const candidates = ios
    ? ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

function microphoneErrorMessage(error: unknown): string {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Доступ к микрофону запрещён. Разрешите микрофон для mini.67coffee.ru в настройках Safari/PWA и перезагрузите приложение.";
  }
  if (name === "NotFoundError") return "Микрофон не найден на устройстве.";
  if (name === "NotReadableError" || name === "AbortError") return "Микрофон занят другим приложением. Закройте его и попробуйте снова.";
  return "Не удалось получить доступ к микрофону.";
}

function stopVoiceTimer(): void {
  if (state.voiceTimer !== null) {
    clearInterval(state.voiceTimer);
    state.voiceTimer = null;
  }
  state.voiceStartedAt = null;
  state.voiceTimerLabel = "0:00";
}

function startVoiceTimer(): void {
  stopVoiceTimer();
  state.voiceStartedAt = Date.now();
  state.voiceTimerLabel = "0:00";
  state.voiceTimer = window.setInterval(() => {
    if (!state.recording || state.voiceStartedAt === null) return;
    state.voiceTimerLabel = formatVoiceDuration(state.voiceStartedAt);
    const el = document.getElementById("voice-timer");
    if (el) el.textContent = state.voiceTimerLabel;
  }, 500);
}

let voiceVadTimer: number | null = null;
let voiceVadContext: AudioContext | null = null;
let voiceSpeechDetected = false;
let voiceLastSpeechAt = 0;
let voiceRecordStartedAt = 0;
let continuousRestartTimer: number | null = null;
let fillerTimer: number | null = null;
let fillerActive = false;

function stopVad(): void {
  if (voiceVadTimer !== null) {
    clearInterval(voiceVadTimer);
    voiceVadTimer = null;
  }
  voiceSpeechDetected = false;
  voiceLastSpeechAt = 0;
  if (voiceVadContext) {
    try { void voiceVadContext.close(); } catch { /* ignore */ }
    voiceVadContext = null;
  }
}

function clearContinuousResume(): void {
  if (continuousRestartTimer !== null) {
    clearTimeout(continuousRestartTimer);
    continuousRestartTimer = null;
  }
}

function cleanupVoice(): void {
  stopLiveVoice();
  const rec = state.recognition;
  state.recognition = null;
  try { rec?.stop(); } catch { /* ignore */ }
  stopVad();
  clearContinuousResume();
  const mediaRecorder = state.mediaRecorder;
  state.mediaRecorder = null;
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    mediaRecorder.onstop = null;
    try { mediaRecorder.stop(); } catch { /* ignore */ }
  }
  state.mediaStream?.getTracks().forEach((track) => track.stop());
  state.mediaStream = null;
  stopVoiceTimer();
  state.recording = false;
  state.voiceTranscribing = false;
  state.voiceActive = false;
}

let liveSocket: WebSocket | null = null;
let liveAudioContext: AudioContext | null = null;
let liveMediaStream: MediaStream | null = null;
let liveWorkletNode: AudioWorkletNode | null = null;
let liveSourceNode: MediaStreamAudioSourceNode | null = null;
let liveMuteNode: GainNode | null = null;
let liveAudioSources: AudioBufferSourceNode[] = [];
let liveNextAudioTime = 0;
let liveSeq = 0;
let liveSessionStarted = false;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

function base64ToBytes(raw: string): Uint8Array {
  const binary = atob(raw);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function stopLivePlayback(): void {
  for (const source of liveAudioSources) {
    try { source.stop(); } catch { /* ignore */ }
  }
  liveAudioSources = [];
  liveNextAudioTime = 0;
}

function stopLiveVoice(): void {
  const wasActive = state.liveVoice;
  const hadTurnState = state.sending || state.turnId !== null;
  state.liveVoice = false;
  liveSessionStarted = false;
  state.sending = false;
  state.turnId = null;
  state.streamingText = "";
  state.activity = null;
  if (liveWorkletNode) {
    liveWorkletNode.port.onmessage = null;
    try { liveWorkletNode.disconnect(); } catch { /* ignore */ }
    liveWorkletNode = null;
  }
  try { liveSourceNode?.disconnect(); } catch { /* ignore */ }
  liveSourceNode = null;
  try { liveMuteNode?.disconnect(); } catch { /* ignore */ }
  liveMuteNode = null;
  liveMediaStream?.getTracks().forEach((track) => track.stop());
  liveMediaStream = null;
  if (liveSocket) {
    const ws = liveSocket;
    liveSocket = null;
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "session.stop" }));
      ws.close();
    } catch { /* ignore */ }
  }
  stopLivePlayback();
  if (liveAudioContext) {
    const ctx = liveAudioContext;
    liveAudioContext = null;
    try { void ctx.close(); } catch { /* ignore */ }
  }
  if (wasActive || hadTurnState) {
    updateStreamingDOM();
    render();
  }
}

async function playLiveTts(audioBase64: string): Promise<void> {
  if (!liveAudioContext) return;
  try {
    const bytes = base64ToBytes(audioBase64);
    const copy = new Uint8Array(bytes).buffer;
    const buffer = await liveAudioContext.decodeAudioData(copy);
    if (!liveAudioContext) return;
    const source = liveAudioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(liveAudioContext.destination);
    liveAudioSources.push(source);
    source.onended = () => { liveAudioSources = liveAudioSources.filter((item) => item !== source); };
    const startAt = Math.max(liveAudioContext.currentTime + 0.01, liveNextAudioTime);
    source.start(startAt);
    liveNextAudioTime = startAt + buffer.duration;
  } catch {
    /* ignore malformed audio chunk */
  }
}

function handleLiveMessage(raw: string): void {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return; }
  if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return;
  const record = parsed as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "";
  if (type === "session.ready") {
    liveSessionStarted = true;
    state.liveVoice = true;
    state.activity = "Живой диалог: слушаю…";
    render();
    toast("Живой диалог включён");
    return;
  }
  if (type === "transcript.partial" && typeof record.text === "string") {
    state.activity = `Распознаю: ${record.text}`;
    updateStreamingDOM();
    return;
  }
  if (type === "transcript.final" && typeof record.text === "string") {
    state.activity = `Вы: ${record.text}`;
    updateStreamingDOM();
    return;
  }
  if (type === "assistant.filler" && typeof record.text === "string") {
    state.activity = record.text;
    if (!state.meta?.features.serverTts) queueSpeech(record.text);
    updateStreamingDOM();
    return;
  }
  if (type === "turn.created" && typeof record.turnId === "string") {
    state.turnId = record.turnId;
    state.sending = true;
    return;
  }
  if (type === "assistant.delta" && typeof record.text === "string") {
    state.streamingText += record.text;
    updateStreamingDOM();
    return;
  }
  if (type === "assistant.completed") {
    const text = typeof record.text === "string" ? record.text : "";
    if (state.liveVoice && !state.meta?.features.serverTts && text) queueSpeech(text);
    state.streamingText = "";
    state.sending = false;
    state.turnId = null;
    state.activity = state.liveVoice ? "Живой диалог: слушаю…" : null;
    void finishTurnRefresh();
    return;
  }
  if (type === "tts.chunk" && typeof record.audio === "string") {
    void playLiveTts(record.audio);
    return;
  }
  if (type === "tts.stop") {
    stopLivePlayback();
    return;
  }
  if (type === "error") {
    const message = typeof record.message === "string" ? record.message : typeof record.code === "string" ? record.code : "Ошибка живого диалога";
    toast(message, "error");
    return;
  }
  if (type === "session.closed") {
    stopLiveVoice();
  }
}

async function startLiveVoice(): Promise<void> {
  if (!state.meta?.features.realtimeVoice) {
    toast("Живой диалог выключен на сервере (GRIHA_SECRETARY_REALTIME=1)", "error");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !("AudioWorkletNode" in window) || !("WebSocket" in window)) {
    toast("Живой диалог не поддерживается этим браузером", "error");
    return;
  }
  cleanupVoice();
  try {
    const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const AudioCtor = w.AudioContext ?? w.webkitAudioContext;
    if (!AudioCtor) {
      toast("AudioContext недоступен", "error");
      return;
    }
    const ctx = new AudioCtor();
    liveAudioContext = ctx;
    void ctx.resume().catch(() => {});
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    liveMediaStream = stream;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${location.host}${API_BASE}/voice/live`);
    liveSocket = ws;
    liveSeq = 0;
    liveSessionStarted = false;
    const open = Promise.withResolvers<void>();
    const timeout = window.setTimeout(() => open.reject(new Error("Сервер живого голоса не ответил")), 5000);
    ws.addEventListener("open", () => {
      clearTimeout(timeout);
      ws.send(JSON.stringify({
        type: "session.start",
        ...(state.conversationId ? { conversationId: state.conversationId } : {}),
        dialogueMode: state.dialogueMode,
        audio: { format: "pcm_s16le", sampleRate: 16000, channels: 1, frameMs: 20 },
      }));
      open.resolve();
    }, { once: true });
    ws.addEventListener("error", () => {
      clearTimeout(timeout);
      open.reject(new Error("Ошибка соединения живого голоса"));
    }, { once: true });
    ws.onmessage = (event) => { if (typeof event.data === "string") handleLiveMessage(event.data); };
    ws.onclose = () => { if (state.liveVoice || liveSocket === ws) stopLiveVoice(); };
    await open.promise;
    const workletUrl = new URL("live-pcm-worklet.js", location.href).href;
    await ctx.audioWorklet.addModule(workletUrl);
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "live-pcm-processor", { processorOptions: { targetRate: 16000 } });
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
    liveSourceNode = source;
    liveWorkletNode = node;
    liveMuteNode = mute;
    node.port.onmessage = (event) => {
      const buffer = event.data as ArrayBuffer;
      if (!(buffer instanceof ArrayBuffer)) return;
      if (!liveSocket || liveSocket.readyState !== WebSocket.OPEN || !liveSessionStarted) return;
      liveSeq++;
      liveSocket.send(JSON.stringify({ type: "audio.chunk", seq: liveSeq, pcm: bytesToBase64(new Uint8Array(buffer)), sampleRate: 16000 }));
    };
    state.liveVoice = true;
    state.activity = "Живой диалог: подключаюсь…";
    render();
  } catch (error) {
    stopLiveVoice();
    toast(error instanceof Error ? error.message : "Не удалось запустить живой диалог", "error");
  }
}

function toggleLiveVoice(): void {
  if (state.liveVoice) {
    stopLiveVoice();
    toast("Живой диалог выключен");
    return;
  }
  void startLiveVoice();
}

function setComposerText(text: string): void {
  state.composerText = text;
  const el = document.getElementById("composer-input") as HTMLTextAreaElement | null;
  if (el) {
    el.value = text;
    autoGrowComposer(el);
    el.focus();
  }
  updateComposerControlsDOM();
}

function startBrowserRecognition(onUnavailable?: () => void): boolean {
  const w = window as unknown as {
    SpeechRecognition?: new () => {
      lang: string;
      continuous: boolean;
      interimResults: boolean;
      onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onend: (() => void) | null;
      onerror: ((ev?: { error?: string }) => void) | null;
      start: () => void;
      stop: () => void;
    };
    webkitSpeechRecognition?: new () => {
      lang: string;
      continuous: boolean;
      interimResults: boolean;
      onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onend: (() => void) | null;
      onerror: ((ev?: { error?: string }) => void) | null;
      start: () => void;
      stop: () => void;
    };
  };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Ctor) return false;
  const rec = new Ctor();
  rec.lang = "ru-RU";
  rec.continuous = false;
  rec.interimResults = false;
  state.recognition = rec;
  state.recording = true;
  startVoiceTimer();
  let settled = false;
  const reset = (): void => {
    stopVoiceTimer();
    state.recording = false;
    if (state.recognition === rec) state.recognition = null;
  };
  rec.onresult = (ev) => {
    if (settled) return;
    settled = true;
    const text = Array.from({ length: ev.results.length }, (_, i) => ev.results[i]?.[0]?.transcript ?? "").join(" ").trim();
    reset();
    if (text) {
      state.speakNextReply = true;
      setComposerText((state.composerText ? `${state.composerText} ` : "") + text);
      if (state.continuousVoice || state.dialogueMode === "chat") void sendMessage();
    }
    render();
  };
  rec.onend = () => {
    if (settled) return;
    settled = true;
    reset();
    render();
  };
  rec.onerror = (ev) => {
    if (settled) return;
    settled = true;
    reset();
    if (onUnavailable) {
      onUnavailable();
      return;
    }
    const code = ev?.error ?? "";
    toast(code === "not-allowed" || code === "service-not-allowed" ? "Разрешите микрофон и распознавание речи в браузере" : "Не удалось распознать голос", "error");
    render();
  };
  try {
    rec.start();
    return true;
  } catch {
    settled = true;
    reset();
    return false;
  }
}

function startVad(stream: MediaStream, rec: MediaRecorder): void {
  stopVad();
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const AudioCtor = w.AudioContext ?? w.webkitAudioContext;
  if (!AudioCtor) return;
  try {
    const ctx = new AudioCtor();
    voiceVadContext = ctx;
    void ctx.resume().catch(() => {});
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    voiceSpeechDetected = false;
    voiceLastSpeechAt = 0;
    voiceRecordStartedAt = Date.now();
    const data = new Uint8Array(analyser.fftSize);
    voiceVadTimer = window.setInterval(() => {
      if (!state.mediaRecorder || state.mediaRecorder.state === "inactive") {
        stopVad();
        return;
      }
      const now = Date.now();
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const x = (data[i]! - 128) / 128;
        sum += x * x;
      }
      const rms = Math.sqrt(sum / data.length);
      if (rms > 0.02) {
        voiceSpeechDetected = true;
        voiceLastSpeechAt = now;
      }
      const elapsed = now - voiceRecordStartedAt;
      if ((voiceSpeechDetected && now - voiceLastSpeechAt >= 900) || elapsed > 30_000) {
        if (voiceVadTimer !== null) {
          clearInterval(voiceVadTimer);
          voiceVadTimer = null;
        }
        try { rec.stop(); } catch { /* ignore */ }
      }
    }, 100);
  } catch {
    stopVad();
  }
}

function scheduleContinuousResume(delayMs = 350): void {
  if (!state.continuousVoice || !state.voiceActive || state.screen !== "chat") return;
  clearContinuousResume();
  continuousRestartTimer = window.setTimeout(() => {
    continuousRestartTimer = null;
    if (!state.continuousVoice || !state.voiceActive || state.screen !== "chat") return;
    if (state.sending || state.recording || state.voiceTranscribing) return;
    if (speechBusy || speechQueue.length > 0 || currentAudio) return;
    if (state.meta?.features.serverStt && typeof MediaRecorder !== "undefined") {
      void startMediaRecorder(true);
    }
  }, delayMs);
}

async function startMediaRecorder(continuousSession = false): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    toast("Микрофон недоступен в этом браузере", "error");
    return;
  }
  if (state.recording || state.voiceTranscribing) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    state.microphoneError = null;
    const chunks: Blob[] = [];
    const mime = preferredAudioMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    state.mediaRecorder = rec;
    state.mediaStream = stream;
    state.recording = true;
    state.voiceTranscribing = false;
    if (continuousSession) state.voiceActive = true;
    startVoiceTimer();
    if (state.voiceActive || continuousSession) startVad(stream, rec);
    render();
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    rec.onstop = async () => {
      const spoke = voiceSpeechDetected;
      stopVad();
      stopVoiceTimer();
      state.recording = false;
      state.mediaRecorder = null;
      stream.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
      const activeContinuous = state.voiceActive || continuousSession;
      const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
      if (activeContinuous && !spoke) {
        render();
        scheduleContinuousResume(250);
        return;
      }
      if (blob.size === 0) {
        render();
        if (activeContinuous) scheduleContinuousResume(250);
        return;
      }
      state.voiceTranscribing = true;
      render();
      let shouldAutoSend = false;
      try {
        const form = new FormData();
        const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("wav") ? "wav" : blob.type.includes("ogg") ? "ogg" : "webm";
        form.append("audio", blob, `voice.${ext}`);
        const res = await apiFetch<{ text: string }>("/voice/transcribe", { method: "POST", body: form });
        if (res.text) {
          state.speakNextReply = true;
          setComposerText((state.composerText ? `${state.composerText} ` : "") + res.text);
          shouldAutoSend = activeContinuous || state.voiceActive || state.dialogueMode === "chat";
        }
      } catch (error) {
        if (error instanceof ApiError && error.code === "stt_not_configured") {
          state.continuousVoice = false;
          state.voiceActive = false;
          toast("Голосовой ввод на сервере не настроен. Используйте Chrome или клавиатуру.", "error");
        } else {
          toast(errorText(error), "error");
        }
      } finally {
        state.voiceTranscribing = false;
        render();
        if (shouldAutoSend && state.composerText.trim()) void sendMessage();
        else if (activeContinuous && state.continuousVoice && state.voiceActive) scheduleContinuousResume(600);
      }
    };
    rec.start();
  } catch (error) {
    stopVad();
    stopVoiceTimer();
    state.recording = false;
    state.mediaRecorder = null;
    state.mediaStream?.getTracks().forEach((t) => t.stop());
    state.mediaStream = null;
    state.voiceActive = false;
    state.microphoneError = microphoneErrorMessage(error);
    toast(state.microphoneError, "error");
  }
}

function stopCurrentRecording(): void {
  if (state.recognition) {
    const rec = state.recognition;
    state.recognition = null;
    try { rec.stop(); } catch { /* ignore */ }
    stopVoiceTimer();
    state.recording = false;
    render();
    return;
  }
  if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
    stopVoiceTimer();
    state.recording = false;
    render();
    try { state.mediaRecorder.stop(); } catch { /* ignore */ }
  }
}

function toggleContinuousVoice(): void {
  if (!state.meta?.features.continuousVoice) {
    toast("Автоголос временно отключён", "error");
    return;
  }
  if (state.continuousVoice) {
    state.continuousVoice = false;
    state.voiceActive = false;
    localStorage.setItem("griha_continuous_voice", "0");
    cleanupVoice();
    toast("Автоголос выключен");
    render();
    return;
  }
  if (!state.meta?.features.serverStt || typeof MediaRecorder === "undefined") {
    toast("Автоголос доступен при включённом серверном STT", "error");
    return;
  }
  state.continuousVoice = true;
  state.voiceActive = true;
  localStorage.setItem("griha_continuous_voice", "1");
  stopSpeech();
  if (state.sending) void cancelTurn();
  render();
  void startMediaRecorder(true);
}

function toggleVoice(): void {
  if (state.voiceTranscribing) return;
  if (state.recording) {
    stopCurrentRecording();
    return;
  }
  if (state.continuousVoice) {
    if (state.sending) {
      stopSpeech();
      void cancelTurn();
    }
    state.voiceActive = true;
    render();
    if (state.meta?.features.serverStt && typeof MediaRecorder !== "undefined") void startMediaRecorder(true);
    return;
  }
  stopSpeech();
  state.speakNextReply = false;
  if (state.sending) void cancelTurn();
  if (
    startBrowserRecognition(() => {
      if (state.meta?.features.serverStt && typeof MediaRecorder !== "undefined") {
        void startMediaRecorder(false);
      } else {
        state.microphoneError = "Голосовой ввод недоступен: браузер не поддерживает распознавание речи, серверный STT не настроен.";
        toast(state.microphoneError, "error");
        render();
      }
    })
  ) {
    render();
    return;
  }
  if (state.meta?.features.serverStt && typeof MediaRecorder !== "undefined") {
    void startMediaRecorder(false);
    return;
  }
  state.microphoneError = "Голосовой ввод недоступен в этом браузере";
  toast(state.microphoneError, "error");
}

let speechQueue: string[] = [];
let speechBusy = false;
let speechGeneration = 0;
let currentAudio: HTMLAudioElement | null = null;

function stopSpeech(): void {
  if (fillerTimer !== null) {
    clearTimeout(fillerTimer);
    fillerTimer = null;
  }
  fillerActive = false;
  speechGeneration += 1;
  speechQueue = [];
  speechBusy = false;
  state.ttsBuffer = "";
  if (currentAudio) {
    try {
      currentAudio.pause();
      currentAudio.src = "";
    } catch {
      /* ignore */
    }
    currentAudio = null;
  }
  try {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

async function speakQueueNext(): Promise<void> {
  if (speechBusy) return;
  const next = speechQueue.shift();
  if (!next) {
    speechBusy = false;
    scheduleContinuousResume(300);
    return;
  }
  speechBusy = true;
  const generation = speechGeneration;
  if (state.meta?.features.serverTts) {
    try {
      const res = await fetch(`${API_BASE}/voice/tts`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: next.slice(0, 4000),
          format: "mp3",
          ...(state.voiceSettings.voice ? { voice: state.voiceSettings.voice } : {}),
          ...(state.voiceSettings.speed !== undefined ? { speed: state.voiceSettings.speed } : {}),
        }),
      });
      if (res.ok) {
        const blob = await res.blob();
        if (generation !== speechGeneration) {
          speechBusy = false;
          return;
        }
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        currentAudio = audio;
        const { promise, resolve } = Promise.withResolvers<void>();
        const done = () => {
          URL.revokeObjectURL(url);
          if (currentAudio === audio) currentAudio = null;
          resolve();
        };
        audio.onended = done;
        audio.onerror = done;
        void audio.play().catch(done);
        await promise;
        speechBusy = false;
        if (generation === speechGeneration) void speakQueueNext();
        return;
      }
    } catch {
      /* fallthrough to browser speechSynthesis */
    }
  }
  if (!("speechSynthesis" in window)) {
    speechBusy = false;
    scheduleContinuousResume(300);
    return;
  }
  try {
    const utterance = new SpeechSynthesisUtterance(next);
    utterance.onend = () => {
      speechBusy = false;
      if (generation === speechGeneration) void speakQueueNext();
    };
    utterance.onerror = () => {
      speechBusy = false;
      if (generation === speechGeneration) void speakQueueNext();
    };
    speechSynthesis.speak(utterance);
  } catch {
    speechBusy = false;
    scheduleContinuousResume(300);
  }
}

function scheduleThinkingFiller(): void {
  if (!(state.speakNextReply || state.voiceActive || state.continuousVoice)) return;
  // R-23: server TTS costs CPU/quota — never synthesize the filler phrase there.
  if (state.meta?.features?.serverTts) return;
  if (fillerTimer !== null) clearTimeout(fillerTimer);
  fillerTimer = window.setTimeout(() => {
    fillerTimer = null;
    if (!state.sending) return;
    fillerActive = true;
    queueSpeech("Ага, думаю, сейчас, подожди, надо подумать.");
  }, 250);
}

function queueSpeech(text: string): void {
  if (!text.trim()) return;
  if (!("speechSynthesis" in window) && !state.meta?.features.serverTts) return;
  speechQueue.push(text.trim());
  if (!speechBusy) void speakQueueNext();
}

function flushTtsBuffer(force: boolean): void {
  if (!state.speakNextReply) {
    state.ttsBuffer = "";
    return;
  }
  const buf = state.ttsBuffer;
  if (!buf.trim() && !force) return;
  let cut = -1;
  for (let i = 0; i < buf.length; i++) {
    if (/[.!?…\n]/.test(buf[i]!)) {
      cut = i;
      break;
    }
  }
  if (cut < 0 && !force) return;
  const chunk = force ? buf : buf.slice(0, cut + 1);
  state.ttsBuffer = force ? "" : buf.slice(cut + 1);
  queueSpeech(chunk);
}

function speak(text: string): void {
  if (!("speechSynthesis" in window) && !state.meta?.features.serverTts) {
    toast("Озвучивание недоступно", "error");
    return;
  }
  stopSpeech();
  queueSpeech(text);
}

// ---------- tasks/memory/providers/widgets ----------
async function loadSearch(): Promise<void> {
  const query = state.searchQuery.trim();
  if (!query) {
    state.searchResults = null;
    return;
  }
  const res = await apiFetch<{ query: string; total: number; groups: SearchGroups }>(`/search?q=${encodeURIComponent(query)}`);
  state.searchResults = { query: res.query, total: res.total, groups: res.groups };
}

async function loadDigest(): Promise<void> {
  state.digest = await apiFetch<DigestData>("/digest");
}

async function loadTasks(): Promise<void> {
  const [tasksRes, remRes] = await Promise.all([
    apiFetch<{ tasks: TaskItem[] }>("/tasks"),
    apiFetch<{ reminders: ReminderItem[] }>("/reminders"),
  ]);
  state.tasks = tasksRes.tasks;
  state.reminders = remRes.reminders;
}

async function loadMemory(): Promise<void> {
  const q = state.memoryQuery.trim();
  const res = await apiFetch<{ items: MemoryItem[] }>(`/memory${q ? `?query=${encodeURIComponent(q)}` : ""}`);
  state.memory = res.items;
}

async function loadProviders(): Promise<void> {
  const res = await apiFetch<{ providers: ProviderPublic[] }>("/providers");
  state.providers = res.providers;
}

async function loadApprovals(): Promise<void> {
  const res = await apiFetch<{ approvals: ApprovalItem[] }>("/approvals");
  state.approvals = res.approvals;
}

async function loadWidgets(): Promise<void> {
  const res = await apiFetch<{ widgets: WidgetSummary[] }>("/widgets");
  state.widgets = res.widgets;
}

function readValue(id: string): string {
  const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
  return el?.value?.trim() ?? "";
}

async function createTask(): Promise<void> {
  const title = readValue("task-title");
  if (!title) return;
  const dueRaw = readValue("task-due");
  try {
    await apiFetch("/tasks", {
      method: "POST",
      body: JSON.stringify({ title, ...(dueRaw ? { dueAt: new Date(dueRaw).toISOString() } : {}) }),
    });
    await loadTasks();
    render();
    toast("Задача создана");
  } catch (error) {
    toast(errorText(error), "error");
  }
}

async function createReminder(): Promise<void> {
  const text = readValue("reminder-text");
  const atRaw = readValue("reminder-at");
  if (!text || !atRaw) {
    toast("Укажите текст и время", "error");
    return;
  }
  try {
    await apiFetch("/reminders", {
      method: "POST",
      body: JSON.stringify({ text, schedule: { kind: "once", at: new Date(atRaw).toISOString() } }),
    });
    await loadTasks();
    render();
    toast("Напоминание создано");
  } catch (error) {
    toast(errorText(error), "error");
  }
}

async function addMemory(): Promise<void> {
  const text = readValue("memory-text");
  if (!text) return;
  try {
    await apiFetch("/memory", { method: "POST", body: JSON.stringify({ text, kind: "fact" }) });
    await loadMemory();
    render();
    toast("Сохранено в память");
  } catch (error) {
    toast(errorText(error), "error");
  }
}

async function createProvider(): Promise<void> {
  const kind = readValue("prov-kind") || "deepseek";
  const label = readValue("prov-label");
  const baseUrl = readValue("prov-baseurl");
  const defaultMain = kind === "mock" ? "mock" : kind === "deepseek" ? "deepseek-v4-pro" : "";
  const defaultFast = kind === "mock" ? "mock" : kind === "deepseek" ? "deepseek-flash" : "";
  const main = readValue("prov-main") || defaultMain;
  const fast = readValue("prov-fast") || (main === defaultMain ? defaultFast || main : main);
  const apiKey = readValue("prov-key");
  try {
    await apiFetch("/providers", {
      method: "POST",
      body: JSON.stringify({
        kind,
        ...(label ? { label } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(main ? { models: { main, ...(fast ? { fast } : {}) } } : {}),
        ...(apiKey ? { apiKey } : {}),
      }),
    });
    await loadProviders();
    render();
    toast("Провайдер добавлен");
  } catch (error) {
    toast(errorText(error), "error");
  }
}

async function openWidget(id: string): Promise<void> {
  try {
    const res = await apiFetch<{ widget: WidgetDetail }>(`/widgets/${encodeURIComponent(id)}`);
    state.widgetDoc = res.widget;
    render();
  } catch (error) {
    toast(errorText(error), "error");
  }
}

// ---------- rendering ----------
function icon(name: string): string {
  const paths: Record<string, string> = {
    chat: '<path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    tasks: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
    memory: '<path d="M12 3a6 6 0 0 0-6 6c0 2 1 3 2 4v4h8v-4c1-1 2-2 2-4a6 6 0 0 0-6-6z"/><path d="M9 21h6"/>',
    more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.4 1z"/>',
    send: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    speak: '<path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
    attach: '<path d="M21.4 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name] ?? ""}</svg>`;
}

/** R-33: role-UI — a screen is shown only when the user's effective capabilities allow it. */
function canUse(capability?: string): boolean {
  if (!capability) return true;
  const caps = state.me?.capabilities ?? [];
  return caps.includes("*") || caps.includes(capability);
}

const NAV: Array<{ screen: Screen; label: string; icon: string; capability?: string }> = [
  { screen: "chat", label: "Чат", icon: "chat", capability: "chat" },
  { screen: "rooms", label: "Комнаты", icon: "chat", capability: "chat" },
  { screen: "tasks", label: "Задачи", icon: "tasks", capability: "tasks" },
  { screen: "memory", label: "Память", icon: "memory", capability: "memory.read" },
  { screen: "more", label: "Ещё", icon: "more" },
  { screen: "settings", label: "Настройки", icon: "settings" },
];

function navButtonsHtml(): string {
  return NAV.filter((item) => canUse(item.capability))
    .map((item) => {
      const active =
        state.screen === item.screen ||
        (item.screen === "more" &&
          ["providers", "widgets", "approvals", "jobs", "connectors", "environments", "skills", "finance", "members", "assignments", "search", "digest", "traces"].includes(state.screen));
      return `<button class="${active ? "active" : ""}" data-action="nav" data-screen="${item.screen}">${icon(item.icon)}<span>${esc(item.label)}</span></button>`;
    })
    .join("");
}

function inspectorHtml(): string {
  const conversation = state.conversations.find((item) => item.id === state.conversationId);
  const approvalCount = state.approvals.filter((item) => item.status === "pending").length;
  return `<aside class="app-inspector" aria-label="Инспектор">
    <div class="inspector-section"><div class="section-title">Контекст</div>
      <div class="tiny">${conversation?.title ? esc(conversation.title) : "Текущий диалог"}</div>
      <div class="tiny">Сообщений: ${state.messages.length}</div>
      <div class="tiny">Режим: ${esc(state.dialogueMode)}</div>
    </div>
    <div class="inspector-section"><div class="section-title">Активность</div>
      <div class="tiny">${state.sending ? "Гриша отвечает..." : state.turnId ? `Turn: ${esc(state.turnId.slice(0, 16))}...` : "Ожидание"}</div>
      <div class="tiny">Ожидают подтверждения: ${approvalCount}</div>
    </div>
    <div class="inspector-section"><div class="section-title">Быстрые действия</div>
      <div class="btn-row"><button class="btn small sec" data-action="open-search">Поиск</button><button class="btn small sec" data-action="nav" data-screen="approvals">Подтверждения</button></div>
    </div>
  </aside>`;
}

function sidebarHtml(): string {
  return `<aside class="app-sidebar" aria-label="Навигация">
    <div class="sidebar-brand"><span class="sidebar-mark">✦</span><div><b>Гриша</b><small>${esc(state.meta?.version ?? "secretary")}</small></div></div>
    <nav class="side-nav">${navButtonsHtml()}</nav>
    <div class="sidebar-foot"><span class="connection-dot"></span><span>${state.meta?.name ?? "griha-secretary"}</span></div>
  </aside>`;
}

function screenTitle(): string {
  const map: Record<Screen, string> = {
    chat: "Гриша-Секретарь",
    rooms: "Комнаты",
    tasks: "Задачи и напоминания",
    memory: "Память",
    providers: "Провайдеры",
    widgets: "Виджеты",
    approvals: "Подтверждения",
    jobs: "Фоновые задачи",
    connectors: "Коннекторы",
    environments: "Окружения и MCP",
    skills: "Скиллы",
    finance: "Финансы",
    members: "Участники и права",
    assignments: "Поручения сотрудникам",
    search: "Поиск",
    digest: "Сводка дня",
    host: "Доступ к машине",
    devices: "Устройства",
    workflows: "Workflows",
    traces: "Рабочие чаты и трейсы",
    more: "Ещё",
    settings: "Настройки",
  };
  return map[state.screen];
}

function loginHtml(): string {
  const meta = state.meta;
  return `<div class="mini-shell login-shell">
    <div class="login-card">
      <div class="login-icon">✦</div>
      <h1>Гриша-Секретарь</h1>
      <div class="muted">Войдите через Telegram-бота или локальный вход разработчика. Новый пользователь: команда <b>/register</b> в приватном чате с ботом.</div>
      ${state.authError ? `<div class="error-banner">${esc(state.authError === "app_auth_required" ? "Требуется вход" : errorText(new ApiError(0, state.authError)))}</div>` : ""}
      <div class="login-form">
        <label class="field-label">Код из Telegram</label>
        <input id="pair-code" type="text" placeholder="ABCD-EFGH" autocomplete="one-time-code" />
        <button class="btn" data-action="pair-claim">Войти по коду</button>
        ${state.inviteCode ? `<div class="card" style="margin-top:12px"><div class="card-title">Вас пригласили</div><label class="field-label">Ваше имя</label><input id="invite-name" type="text" placeholder="Имя" /><button class="btn" style="margin-top:8px" data-action="claim-invite">Присоединиться по приглашению</button></div>` : ""}
${meta?.devLogin ? `<button class="btn sec" data-action="dev-login">Войти локально (dev)</button>
        <button class="btn sec" data-action="pair-request">Сгенерировать код (dev)</button>` : ""}
        ${state.devPairCode ? `<div class="card"><div class="tiny">Dev-код:</div><div style="font-size:20px;font-weight:600;letter-spacing:2px">${esc(state.devPairCode)}</div></div>` : ""}
        ${meta && !meta.ownerConfigured ? `<div class="tiny">На сервере не задан owner: укажите GRIHA_MINI_OWNER_IDS / config.ownerUserId.</div>` : ""}
      </div>
      ${meta ? `<div class="tiny" style="margin-top:12px">${esc(meta.name)} v${esc(meta.version)}</div>` : `<div class="tiny" style="margin-top:12px">Сервер недоступен</div>`}
    </div>
  </div>`;
}

function activeModelLabel(): string {
  const provider = state.providers.find((p) => p.enabled) ?? state.providers[0];
  if (!provider) return "Гриша · DeepSeek";
  const name = provider.label || (provider.kind === "deepseek" ? "DeepSeek" : provider.kind);
  const mainModel = provider.models?.main;
  const model = mainModel ? ` · ${mainModel}${provider.legacyModels?.includes(mainModel) ? " (устарела)" : ""}` : "";
  return `Гриша · ${name}${model}`;
}

function activeConversation(): Conversation | undefined {
  if (state.activeRoomId && state.activeRoom) {
    const room = state.activeRoom;
    return {
      id: room.id,
      title: room.title,
      channel: "pwa",
      kind: "group",
      visibility: room.visibility === "space" ? "shared" : "private",
      roomKey: room.id,
      roomIcon: room.icon ?? "💬",
      roomDescription: room.description ?? "",
      announcementsOnly: room.postingMode === "owners_only",
      aiMode: room.aiMode === "off" ? "silent" : room.aiMode,
      updatedAt: room.updatedAt,
    };
  }
  return state.conversations.find((c) => c.id === state.conversationId);
}

function roomsHtml(): string {
  const spaces = state.spaces;
  const rooms = [...state.rooms].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const activeSpace = spaces.find((space) => space.id === state.activeSpaceId);
  const canCreate = activeSpace?.role === "space_owner" || activeSpace?.role === "space_admin" || activeSpace?.role === "member";
  const canManageSpace = activeSpace?.role === "space_owner" || activeSpace?.role === "space_admin";
  const spaceOptions = spaces
    .map((space) => `<option value="${esc(space.id)}" ${space.id === state.activeSpaceId ? "selected" : ""}>${esc(space.icon || "🏠")} ${esc(space.name)}${space.role === "guest" ? " (гость)" : ""}</option>`)
    .join("");
  const cards = rooms.length
    ? rooms
        .map((room) => `<button class="room-card" type="button" data-action="open-room" data-id="${esc(room.id)}">
          <span class="room-card-icon">${esc(room.icon || "💬")}</span>
          <span class="room-card-body">
            <span class="room-card-title">${esc(room.title)}${room.type === "direct" ? ` <span class="chip">личная</span>` : ""}${room.postingMode === "owners_only" ? ` <span class="chip">объявления</span>` : ""}${room.unreadCount ? ` <span class="chip warn">${room.unreadCount}</span>` : ""}${room.role ? ` <span class="chip">${esc(room.role)}</span>` : ""}</span>
            <span class="room-card-desc">${esc(room.lastMessage?.preview || room.description || "Рабочая комната")}</span>
            <span class="room-card-meta">${esc(fmtDate(room.updatedAt))}</span>
          </span>
        </button>`)
        .join("")
    : `<div class="empty"><div class="tiny">Комнат пока нет</div></div>`;
  const memberOptions = state.spaceMembers
    .filter((member) => member.userId !== state.me?.user.id && member.role !== "guest")
    .map((member) => `<option value="${esc(member.userId)}">${esc(member.displayName || member.userId)}</option>`)
    .join("");
  return `<div class="rooms-page">
    <div class="rooms-intro">
      <div class="card-title">Пространства и комнаты</div>
      <div class="tiny">Пространство объединяет комнаты. Внутри комнаты можно отвечать в ветке, прикреплять файлы и звать Гришу через «Гриша, ...».</div>
      <div class="btn-row" style="margin-top:8px">
        <select id="space-select" data-change="select-space" aria-label="Пространство" ${spaces.length ? "" : "disabled"}>${spaceOptions || `<option value="">Нет пространств</option>`}</select>
      </div>
    </div>
    ${state.spacesLoading ? `<div class="skeleton short"></div>` : ""}
    <div class="rooms-grid">${cards}</div>
    ${canCreate ? `<div class="card">
      <div class="card-title">Новая комната</div>
      <div class="room-create-row">
        <input id="room-icon" type="text" maxlength="8" placeholder="💬" aria-label="Иконка" style="max-width:72px" />
        <input id="room-title" type="text" maxlength="80" placeholder="Название комнаты" aria-label="Название" />
      </div>
      <input id="room-description" type="text" maxlength="240" placeholder="Для чего эта комната" aria-label="Описание" style="margin-top:8px" />
      <div class="room-create-row" style="margin-top:8px">
        <select id="room-visibility" aria-label="Видимость"><option value="members">Только участники</option><option value="space">Всё пространство</option></select>
        <select id="room-posting" aria-label="Публикация"><option value="all_members">Все участники</option><option value="owners_only">Только владельцы</option></select>
        <select id="room-ai" aria-label="Гриша"><option value="mention_only">По упоминанию</option><option value="always">Всегда</option><option value="off">Выкл</option></select>
      </div>
      <div class="btn-row" style="margin-top:8px"><button class="btn small" type="button" data-action="create-room">Создать комнату</button></div>
    </div>` : ""}
    ${canCreate && memberOptions ? `<div class="card">
      <div class="card-title">Личная комната</div>
      <div class="room-create-row"><select id="direct-user" aria-label="Сотрудник">${memberOptions}</select><button class="btn small sec" type="button" data-action="create-direct">Написать</button></div>
    </div>` : ""}
    <div class="card">
      <div class="card-title">Новое пространство</div>
      <div class="room-create-row">
        <input id="space-icon" type="text" maxlength="8" placeholder="🏠" aria-label="Иконка" style="max-width:72px" />
        <input id="space-name" type="text" maxlength="80" placeholder="Название пространства" aria-label="Название" />
      </div>
      <div class="room-create-row" style="margin-top:8px">
        <select id="space-kind" aria-label="Тип"><option value="business">Бизнес</option><option value="family">Семья</option><option value="personal">Личное</option><option value="other">Другое</option></select>
        <label class="tiny" style="display:flex;align-items:center;gap:6px"><input id="space-default-rooms" type="checkbox" checked /> Создать базовые комнаты</label>
        <button class="btn small" type="button" data-action="create-space">Создать пространство</button>
      </div>
      ${canManageSpace && state.activeSpaceId ? `<div class="btn-row" style="margin-top:8px"><button class="btn small sec" type="button" data-action="create-room-templates">Добавить шаблонные комнаты</button></div>` : ""}
    </div>
  </div>`;
}

function threadAppBarHtml(): string {
  const conv = activeConversation();
  const group = conv?.kind === "group";
  const isRoom = Boolean(conv?.roomKey);
  const modeLabel = conv?.aiMode === "always" ? "Гриша: всегда" : conv?.aiMode === "silent" ? "Гриша: выкл" : "Гриша: по имени";
  const convOptions = state.conversations
    .map((c) => `<option value="${esc(c.id)}" ${c.id === state.conversationId ? "selected" : ""}>${c.roomKey ? `${c.roomIcon || "💬"} ` : c.visibility === "shared" ? "[общий] " : ""}${esc(c.title || `Чат от ${fmtDate(c.updatedAt)}`)}</option>`)
    .join("");
  const titleBlock = isRoom && conv
    ? `<div class="thread-title-wrap">
        <div class="room-title-line"><span class="room-title-icon">${esc(conv.roomIcon || "💬")}</span><b>${esc(conv.title || "Комната")}</b>${conv.announcementsOnly ? `<span class="chip">объявления</span>` : ""}</div>
        <div class="thread-subtitle">${esc(conv.roomDescription || activeModelLabel())}${group ? ` · ${esc(modeLabel)}` : ""}</div>
      </div>`
    : `<div class="thread-title-wrap">
        <select id="conv-select" class="thread-conv-select" data-change="select-conversation" aria-label="Диалог">
          ${state.conversations.length ? convOptions : `<option value="">Новый чат</option>`}
        </select>
        <div class="thread-subtitle">${esc(activeModelLabel())}${group ? ` · ${esc(modeLabel)}` : ""}</div>
      </div>`;
  return `<header class="thread-appbar">
    <button class="icon-btn" type="button" data-action="chat-back" aria-label="Назад">${icon("back")}</button>
    ${titleBlock}
    <button class="icon-btn" type="button" data-action="nav" data-screen="rooms" aria-label="Комнаты" title="Комнаты">${icon("chat")}</button>
    ${state.activeRoomId ? `<button class="icon-btn" type="button" data-action="room-members" aria-label="Участники" title="Участники">👥</button><button class="icon-btn" type="button" data-action="room-invite" aria-label="Приглашение" title="Приглашение">🔗</button><button class="icon-btn" type="button" data-action="room-telegram" aria-label="Telegram" title="Telegram">✈</button>` : ""}
    ${group ? `<button class="icon-btn" type="button" data-action="cycle-chat-ai-mode" aria-label="Режим Гриши" title="${esc(modeLabel)}">${icon("more")}</button>` : ""}
    ${state.conversationId ? `<button class="icon-btn thread-share-btn" type="button" data-action="share-chat" aria-label="Поделиться" title="Поделиться чатом">${icon("copy")}</button>` : ""}
    <button class="icon-btn" type="button" data-action="chat-menu" aria-label="Меню чата">${icon("more")}</button>
    <button class="icon-btn thread-search-btn" type="button" data-action="open-search" aria-label="Поиск">${icon("search")}</button>
    <button class="icon-btn thread-new-chat-btn" type="button" data-action="new-chat" aria-label="Новый чат">${icon("plus")}</button>
    ${deferredInstallPrompt ? `<button class="icon-btn" type="button" data-action="install-pwa" aria-label="Установить приложение" title="Установить приложение">⤓</button>` : ""}
    <button class="icon-btn thread-theme-btn" type="button" data-action="toggle-theme" aria-label="Тема">${state.theme === "dark" ? icon("sun") : icon("moon")}</button>
    ${state.chatMenuOpen ? `<div class="chat-menu" style="position:absolute;right:12px;top:54px;z-index:40;min-width:190px;background:var(--card);border:1px solid var(--border);border-radius:12px;padding:8px;box-shadow:0 8px 24px rgba(0,0,0,.15)">
      ${state.conversationId ? `<button class="btn sec" style="width:100%;margin-bottom:6px" type="button" data-action="rename-chat">Переименовать</button>
      <button class="btn sec" style="width:100%;margin-bottom:6px" type="button" data-action="toggle-pin-chat">${conv?.pinned ? "Открепить" : "Закрепить"}</button>
      <button class="btn sec" style="width:100%;margin-bottom:6px" type="button" data-action="archive-chat">Архивировать</button>` : ""}
      <button class="btn sec" style="width:100%;margin-bottom:6px" type="button" data-action="open-search">Поиск</button>
      <button class="btn sec" style="width:100%;margin-bottom:6px" type="button" data-action="new-chat">Новый чат</button>
      <button class="btn sec" style="width:100%" type="button" data-action="toggle-theme">Сменить тему</button>
    </div>` : ""}
  </header>`;
}

function composerSendDisabled(): boolean {
  const streaming = state.sending && Boolean(state.turnId);
  return !streaming && (state.recording || state.voiceTranscribing || (state.composerText.trim().length === 0 && state.pendingAttachments.length === 0));
}

function threadComposerHtml(): string {
  // R-33: tenant viewer is read-only — no composer, just a notice.
  if (state.me?.user.role === "viewer") {
    return `<div class="composer-dock" id="composer-dock"><div class="card flat"><div class="muted">Режим «только чтение»: вы можете просматривать чат, но не писать сообщения. Писать могут участники с ролью editor и выше.</div></div></div>`;
  }
  if (state.activeRoomId && (!state.roomAccess || !state.roomAccess.canReply)) {
    return `<div class="composer-dock" id="composer-dock"><div class="card flat"><div class="muted">${state.activeRoom?.archivedAt ? "Комната архивирована. Можно просматривать историю." : "В этой комнате вы можете только читать сообщения."}</div></div></div>`;
  }
  const streaming = state.sending && Boolean(state.turnId);
  const disabled = composerSendDisabled();
  const voiceStatus = state.liveVoice
    ? `<div class="recording-strip listening live"><span class="spinner-dot"></span>Живой диалог: ${state.sending ? "думаю…" : "слушаю…"}</div>`
    : state.recording
    ? `<div class="recording-strip"><span class="recording-dot"></span>Запись <span id="voice-timer">${esc(state.voiceTimerLabel)}</span>…</div>`
    : state.voiceTranscribing
      ? `<div class="recording-strip"><span class="spinner-dot"></span>Распознаю…</div>`
      : state.continuousVoice && state.voiceActive
        ? `<div class="recording-strip listening"><span class="spinner-dot"></span>${state.sending ? "Думаю…" : "Слушаю…"}</div>`
        : "";
  const active = activeConversation();
  const isGroup = active?.kind === "group";
  const isRoom = Boolean(active?.roomKey);
  return `<div class="composer-dock" id="composer-dock">
    ${state.shareInviteUrl ? `<div class="share-banner"><span>Приглашение:</span><code>${esc(state.shareInviteUrl)}</code>${state.shareTelegramUrl ? `<a class="btn small sec" href="${esc(state.shareTelegramUrl)}" target="_blank" rel="noopener">Telegram</a>` : ""}<button type="button" class="btn small" data-action="copy-share">Копировать</button><button type="button" class="icon-btn" data-action="dismiss-share" aria-label="Закрыть">×</button></div>` : ""}
    <form id="composer-form" class="composer-card" autocomplete="off" data-form="composer">
      ${state.replyTo ? `<div class="reply-banner"><span>${state.roomThread ? "Ответ в ветке" : "Ответ"}: «${esc(state.replyTo.preview)}»</span><button type="button" class="icon-btn" data-action="cancel-reply" aria-label="Отменить ответ">×</button></div>` : ""}
      ${state.pendingAttachments.length ? `<div class="attachment-chips">${state.pendingAttachments.map((a) => `<span class="attachment-chip">${esc(a.name)}<button type="button" data-action="remove-attachment" data-id="${esc(a.id)}" aria-label="Удалить вложение">×</button></span>`).join("")}</div>` : ""}
      ${state.slashHelp ? `<div class="slash-panel" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/task ">/task &lt;задача&gt;</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/remind ">/remind &lt;текст&gt; [через 10 минут | завтра в 10:00]</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/brief">/brief</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/why">/why</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/search ">/search &lt;запрос&gt;</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/help">/help</button>
      </div>` : ""}
      <textarea id="composer-input" rows="1" placeholder="${state.roomThread ? "Ответить в ветке..." : isRoom ? "Написать в комнату... (Гриша, ...)" : isGroup ? "Сообщение... (Гриша, ...)" : "Сообщение..."}" data-input="composer" aria-label="Сообщение">${esc(state.composerText)}</textarea>
      ${voiceStatus}
      ${state.microphoneError ? `<div class="error-banner" role="alert" style="margin-bottom:6px">${esc(state.microphoneError)} <button type="button" class="icon-btn" data-action="clear-microphone-error" aria-label="Скрыть">×</button></div>` : ""}
      <div class="composer-toolbar">
        <div class="composer-left">
          <label class="tool-btn attach-btn" role="button" aria-label="Вложение" title="Прикрепить файл"><input id="attachment-input" type="file" multiple aria-label="Прикрепить файл" />${icon("attach")}</label>
          <button class="tool-btn" type="button" data-action="slash-help" title="Быстрые команды" aria-label="Быстрые команды">/</button>
          ${isGroup ? `<button class="mode-chip" type="button" data-action="call-grisha" title="Обратиться к Грише">Гриша</button>` : ""}
          <button class="mode-chip ${state.dialogueMode}" type="button" data-action="cycle-dialogue-mode" title="Режим диалога" aria-label="Режим диалога">${state.dialogueMode === "chat" ? "Диалог" : state.dialogueMode === "agent" ? "Секретарь" : "Авто"}</button>
          ${state.meta?.features.realtimeVoice ? `<button class="mode-chip live ${state.liveVoice ? "active" : ""}" type="button" data-action="toggle-live" title="Живой диалог: говорить без нажатия микрофона" aria-label="Живой диалог">${state.liveVoice ? "Живой ✓" : "Живой"}</button>` : ""}
          ${state.meta?.features.continuousVoice ? `<button class="mode-chip continuous ${state.continuousVoice ? "active" : ""}" type="button" data-action="toggle-continuous" title="Автоголос: слушать и отвечать без нажатия микрофона" aria-label="Автоголос">${state.continuousVoice ? "Автоголос ✓" : "Автоголос"}</button>` : ""}
          ${streaming && state.composerText.trim() ? `<button class="mode-chip" type="button" data-action="send-message" title="Добавить уточнение к текущему ответу">Уточнить</button>` : ""}
          <span class="composer-model">${esc(activeModelLabel())}</span>
        </div>
        <div class="composer-right">
          <button class="record-btn ${state.recording ? "recording" : ""}" type="button" data-action="toggle-voice" aria-label="${state.recording ? "Остановить запись" : "Голосовой ввод"}" ${state.voiceTranscribing ? "disabled" : ""}>${icon("mic")}</button>
          <button class="send-btn ${streaming ? "stop" : ""}" id="send-btn" type="button" data-action="${streaming ? "cancel-turn" : "send-message"}" data-mode="${streaming ? "stop" : "send"}" aria-label="${streaming ? "Остановить ответ" : "Отправить"}" ${disabled ? "disabled" : ""}>${streaming ? icon("stop") : icon("send")}</button>
        </div>
      </div>
    </form>
  </div>`;
}

function threadTimelineHtml(): string {
  const active = activeConversation();
  const isRoom = Boolean(active?.roomKey);
  const messages = state.messages
    .map((m, idx) => {
      const role = m.role === "user" ? "user" : m.role === "assistant" ? "assistant" : "system";
      const attachments = (m.attachments ?? []).map((a) => `<a class="attachment-chip" href="${esc(a.url ?? `/api/app/attachments/${a.id}`)}" target="_blank" rel="noopener">${esc(a.name ?? a.kind ?? "Файл")}</a>`).join("");
      const authorLabel = role === "user" && (isRoom || (m.authorName && m.authorId !== state.me?.user.id)) ? `<div class="tiny" style="margin-bottom:4px;color:var(--muted-foreground)">${esc(m.authorName || (m.authorId === state.me?.user.id ? state.me?.user.displayName || "Вы" : "Сотрудник"))}</div>` : "";
      const quoted = m.replyToMessageId ? state.messages.find((candidate) => candidate.id === m.replyToMessageId) : undefined;
      const quote = m.replyToMessageId
        ? `<div class="reply-quote">↪ ${esc(quoted ? quoted.content.slice(0, 120) : "сообщение")}</div>`
        : "";
      const widget = m.ui ? `<div class="griha-ui-mount" data-griha-ui="${esc(JSON.stringify(m.ui))}"></div>` : "";
      const replyButton = isRoom || role === "user"
        ? `<button type="button" data-action="reply" data-index="${idx}" aria-label="Ответить в ветке" title="Ответить">↪</button>`
        : "";
      const feedbackRating = m.turnId ? state.turnFeedback[m.turnId] : undefined;
      const feedbackButtons = role === "assistant" && m.turnId
        ? `<button type="button" class="${feedbackRating === 1 ? "active" : ""}" data-action="turn-feedback" data-turn-id="${esc(m.turnId)}" data-rating="1" aria-label="Полезный ответ" title="Хороший ответ">👍</button><button type="button" class="${feedbackRating === -1 ? "active" : ""}" data-action="turn-feedback" data-turn-id="${esc(m.turnId)}" data-rating="-1" aria-label="Неполезный ответ" title="Плохой ответ">👎</button>`
        : "";
      const threadButton = isRoom && !m.threadRootId
        ? `<button type="button" class="thread-link" data-action="open-thread" data-id="${esc(m.id)}" aria-label="Открыть ветку">Ветка${m.replyCount ? ` · ${m.replyCount}` : ""}</button>`
        : "";
      return `<div class="msg ${role}${m.kind === "reminder" ? " reminder" : ""}" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}"><div class="msg-content">${authorLabel}${quote}${m.content ? esc(m.content) : ""}${widget}${attachments ? `<div class="msg-attachments">${attachments}</div>` : ""}</div>
        <div class="msg-meta"><span>${esc(fmtDate(m.createdAt))}</span><span class="msg-actions">${replyButton}${threadButton}${feedbackButtons}${role === "assistant" ? `<button type="button" data-action="copy" data-index="${idx}" aria-label="Копировать">${icon("copy")}</button><button type="button" data-action="speak" data-index="${idx}" aria-label="Озвучить">${icon("speak")}</button>${idx === state.messages.length - 1 && !state.sending ? `<button type="button" data-action="regenerate" data-id="${esc(m.id)}" aria-label="Повторить ответ">↻</button>` : ""}` : ""}</span></div></div>`;
    })
    .join("");
  const streaming = state.sending || state.streamingText
    ? `<div class="msg assistant streaming" id="streaming-bubble"><div class="msg-content"><span id="streaming-text">${esc(state.streamingText)}</span></div><div id="streaming-activity" class="thread-activity">${esc(state.activity ?? "")}</div><div class="msg-meta"><span>${state.streamingText ? "Гриша печатает…" : "Гриша думает…"}</span></div></div>`
    : "";
  const approvals = state.approvals
    .filter((a) => a.status === "pending")
    .map((a) => `<div class="thread-approval-card">
      <div class="row between"><b>${esc(a.toolName)}</b><span class="chip warn">${esc(a.risk)}</span></div>
      <div class="tiny">${esc(fmtDate(a.createdAt))}${a.argsRedacted ? ` · ${esc(JSON.stringify(a.argsRedacted))}` : ""}</div>
      <div class="row-actions">
        <button class="btn small" type="button" data-action="approval-approve" data-id="${esc(a.id)}">Разрешить</button>
        <button class="btn small sec" type="button" data-action="approval-reject" data-id="${esc(a.id)}">Отклонить</button>
      </div>
    </div>`)
    .join("");
  const empty = !state.messages.length && !streaming && !approvals
    ? isRoom
      ? `<div class="thread-empty">
          <div class="big">${esc(active?.roomIcon || "💬")} ${esc(active?.title || "Комната")}</div>
          <div class="muted">${esc(active?.roomDescription || "Начните обсуждение в этой комнате.")}</div>
          <div class="tiny">Напишите сообщение ниже. Чтобы обсудить детали — ответьте в ветке.</div>
        </div>`
      : `<div class="thread-empty">
          <div class="big">Гриша</div>
          <div class="muted">Спросите текстом или скажите голосом.</div>
          <div class="thread-suggestions">
            <button type="button" class="suggestion-chip" data-action="suggest" data-text="Напомни завтра в 10 позвонить Ивану">Напомни завтра в 10 позвонить Ивану</button>
            <button type="button" class="suggestion-chip" data-action="suggest" data-text="Что у меня в задачах?">Что у меня в задачах?</button>
          </div>
          ${state.onboardingDismissed ? "" : `<div class="thread-onboarding card flat">
            <div class="card-title">С чего начать</div>
            <div class="tiny">1. Спросите Гришу текстом или голосом. 2. Настройте пространства и skills в «Ещё». 3. Установите приложение на телефон из меню браузера.</div>
            <div class="btn-row" style="margin-top:8px">
              <button class="btn small" type="button" data-action="onboarding-dismiss">Понятно</button>
              <button class="btn small sec" type="button" data-action="go-screen" data-screen="settings">Настройки</button>
            </div>
          </div>`}
        </div>`
    : "";
  const error = state.error ? `<div class="error-banner"><span>${esc(state.error)}</span><button class="btn small sec" type="button" data-action="retry" style="margin-left:8px">Повторить</button></div>` : "";
  const older = isRoom && state.roomHasMore && state.roomBefore
    ? `<div class="row" style="justify-content:center;padding:8px"><button class="btn small sec" type="button" data-action="load-older-room">Загрузить ещё</button></div>`
    : "";
  return `<div id="message-list" class="message-list">${older}${error}${messages}${approvals}${streaming}${empty}</div>`;
}

function roomPanelHtml(): string {
  if (!state.activeRoomId || !state.roomPanel) return "";
  if (state.roomPanel === "members") {
    const canManage = state.roomAccess?.canManageMembers === true;
    const options = state.spaceMembers
      .filter((member) => !state.roomMembers.some((existing) => existing.userId === member.userId))
      .map((member) => `<option value="${esc(member.userId)}">${esc(member.displayName || member.userId)}</option>`)
      .join("");
    return `<section class="card" style="margin:8px 12px">
      <div class="row between"><b>Участники комнаты</b><button class="icon-btn" type="button" data-action="room-panel-close">×</button></div>
      ${state.roomMembers.map((member) => `<div class="kv-line"><span>${esc(member.displayName || member.userId)}</span><span>${esc(member.role)}${canManage && member.role !== "owner" ? ` <button class="btn small sec" data-action="room-member-remove" data-id="${esc(member.userId)}">Удалить</button>` : ""}</span></div>`).join("")}
      ${canManage && options ? `<div class="room-create-row" style="margin-top:8px"><select id="room-member-select">${options}</select><select id="room-member-role"><option value="editor">editor</option><option value="viewer">viewer</option></select><button class="btn small" type="button" data-action="room-member-add">Добавить</button></div>` : ""}
    </section>`;
  }
  if (state.roomPanel === "telegram") {
    const canManage = state.roomAccess?.canManageRoom === true;
    const telegram = state.roomTelegram;
    if (!telegram?.enabled) {
      return `<section class="card" style="margin:8px 12px">
        <div class="row between"><b>Telegram</b><button class="icon-btn" type="button" data-action="room-panel-close">×</button></div>
        <div class="muted" style="margin-top:8px">Интеграция с Telegram выключена на сервере (нужен GRIHA_ROOM_TELEGRAM_SYNC=1).</div>
      </section>`;
    }
    const binding = telegram.binding;
    return `<section class="card" style="margin:8px 12px">
      <div class="row between"><b>Telegram</b><button class="icon-btn" type="button" data-action="room-panel-close">×</button></div>
      ${binding ? `<div class="tiny" style="margin-top:6px">Привязан чат: ${esc(binding.chatId)} · режим: ${esc(binding.mode)}</div>` : `<div class="tiny" style="margin-top:6px">Комната пока не привязана к Telegram-чату.</div>`}
      ${canManage ? `<div class="room-create-row" style="margin-top:8px">
        <input id="room-telegram-chat" type="text" placeholder="-100123 или @group" value="${binding ? esc(binding.chatId) : ""}" aria-label="Telegram chat" />
        <select id="room-telegram-mode" aria-label="Режим синхронизации">
          <option value="inbound"${binding?.mode === "inbound" ? " selected" : ""}>Только из Telegram</option>
          <option value="outbound"${binding?.mode === "outbound" ? " selected" : ""}>Только в Telegram</option>
          <option value="both"${binding?.mode === "both" ? " selected" : ""}>В обе стороны</option>
        </select>
        <button class="btn small" type="button" data-action="room-telegram-save">Сохранить</button>
        ${binding ? `<button class="btn small sec" type="button" data-action="room-telegram-unbind">Отвязать</button>` : ""}
      </div>` : `<div class="tiny" style="margin-top:8px">Управлять привязкой может только владелец комнаты.</div>`}
    </section>`;
  }
  const canInvite = state.roomAccess?.canManageMembers === true;
  return `<section class="card" style="margin:8px 12px">
    <div class="row between"><b>Приглашения</b><button class="icon-btn" type="button" data-action="room-panel-close">×</button></div>
    ${canInvite ? `<div class="room-create-row" style="margin-top:8px"><select id="room-invite-role"><option value="editor">editor</option><option value="viewer">viewer</option></select><input id="room-invite-max" type="number" min="1" value="1" style="max-width:90px" /><button class="btn small" type="button" data-action="room-invite-create">Создать ссылку</button></div>` : ""}
    ${state.roomInvites.map((invite) => `<div class="kv-line"><span>${esc(invite.role)} · ${invite.usedCount}/${invite.maxUses} · до ${esc(fmtDate(invite.expiresAt))}${invite.revokedAt ? " · отозвано" : ""}</span><span>${invite.url ? `<code>${esc(invite.url)}</code>` : ""}${!invite.revokedAt ? ` <button class="btn small sec" data-action="room-invite-revoke" data-id="${esc(invite.id)}">Отозвать</button>` : ""}</span></div>`).join("")}
  </section>`;
}

function roomThreadHtml(): string {
  const thread = state.roomThread;
  if (!thread) return "";
  const renderMessage = (m: ChatMessage, root = false): string => {
    const attachments = (m.attachments ?? []).map((a) => `<a class="attachment-chip" href="${esc(a.url ?? `/api/app/attachments/${a.id}`)}" target="_blank" rel="noopener">${esc(a.name ?? a.kind ?? "Файл")}</a>`).join("");
    const author = m.authorName || (m.role === "assistant" ? "Гриша" : m.authorId === state.me?.user.id ? state.me?.user.displayName || "Вы" : "Сотрудник");
    return `<div class="thread-msg ${root ? "root" : ""}">
      <div class="tiny thread-author">${esc(author)} · ${esc(fmtDate(m.createdAt))}</div>
      <div class="thread-msg-content">${m.content ? esc(m.content) : ""}</div>
      ${attachments ? `<div class="msg-attachments">${attachments}</div>` : ""}
    </div>`;
  };
  const replies = thread.replies.length
    ? thread.replies.map((m) => renderMessage(m, false)).join("")
    : `<div class="tiny" style="padding:12px 0">Ответов пока нет. Напишите первый ответ ниже.</div>`;
  return `<section class="room-thread-panel" aria-label="Ветка обсуждения">
    <header class="room-thread-head">
      <div><b>Ветка</b><div class="tiny">${thread.replies.length} ${thread.replies.length === 1 ? "ответ" : "ответов"}</div></div>
      <button class="icon-btn" type="button" data-action="close-thread" aria-label="Закрыть ветку">×</button>
    </header>
    <div class="room-thread-body">
      ${thread.root ? renderMessage(thread.root, true) : ""}
      <div class="thread-replies">${replies}</div>
    </div>
  </section>`;
}

function isThreadPinnedToBottom(scroll: HTMLElement | null): boolean {
  if (!scroll) return true;
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48;
}

function updateThreadScrollButton(): void {
  const button = document.getElementById("scroll-bottom") as HTMLButtonElement | null;
  if (!button) return;
  const scroll = document.getElementById("thread-scroll");
  button.hidden = !scroll || state.chatPinnedToBottom || scroll.scrollHeight <= scroll.clientHeight + 4;
}

function scrollThreadToBottom(smooth = false): void {
  const scroll = document.getElementById("thread-scroll");
  if (!scroll) return;
  try {
    scroll.scrollTo({ top: scroll.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  } catch {
    scroll.scrollTop = scroll.scrollHeight;
  }
}

function autoGrowComposer(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  const max = 144;
  const next = Math.min(el.scrollHeight, max);
  el.style.height = `${Math.max(42, next)}px`;
  el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
}

function focusComposer(): void {
  const el = document.getElementById("composer-input") as HTMLTextAreaElement | null;
  if (!el) return;
  el.focus();
  try {
    el.setSelectionRange(el.value.length, el.value.length);
  } catch {
    /* ignore */
  }
}

function updateComposerControlsDOM(): void {
  const send = document.getElementById("send-btn") as HTMLButtonElement | null;
  if (!send) return;
  const streaming = state.sending && Boolean(state.turnId);
  const disabled = !streaming && (state.recording || state.voiceTranscribing || state.composerText.trim().length === 0);
  const mode = streaming ? "stop" : "send";
  if (send.dataset.mode !== mode) {
    send.dataset.mode = mode;
    send.innerHTML = streaming ? icon("stop") : icon("send");
    send.classList.toggle("stop", streaming);
  }
  send.dataset.action = streaming ? "cancel-turn" : "send-message";
  send.disabled = disabled;
  send.setAttribute("aria-label", streaming ? "Остановить ответ" : "Отправить");
  const record = document.querySelector<HTMLButtonElement>(".record-btn");
  if (record) {
    record.classList.toggle("recording", state.recording);
    record.disabled = state.voiceTranscribing;
    record.setAttribute("aria-label", state.recording ? "Остановить запись" : "Голосовой ввод");
  }
}

let streamingRaf: number | null = null;

/** R-26: coalesce streaming DOM updates to one per animation frame. */
function updateStreamingDOM(): void {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    updateStreamingDOMNow();
    return;
  }
  if (streamingRaf !== null) return;
  streamingRaf = window.requestAnimationFrame(() => {
    streamingRaf = null;
    updateStreamingDOMNow();
  });
}

function updateStreamingDOMNow(): void {
  const bubble = document.getElementById("streaming-bubble");
  if (!bubble) return;
  const textEl = document.getElementById("streaming-text");
  if (textEl) textEl.textContent = state.streamingText;
  const activityEl = document.getElementById("streaming-activity");
  if (activityEl) activityEl.textContent = state.activity ?? "";
  const status = bubble.querySelector<HTMLElement>(".msg-meta span");
  if (status) status.textContent = state.streamingText ? "Гриша печатает…" : "Гриша думает…";
  if (state.chatPinnedToBottom) scrollThreadToBottom(false);
}

function afterThreadRender(): void {
  const input = document.getElementById("composer-input") as HTMLTextAreaElement | null;
  if (input) {
    if (document.activeElement?.id !== "composer-input") input.value = state.composerText;
    autoGrowComposer(input);
  }
  const scroll = document.getElementById("thread-scroll");
  if (scroll) {
    scroll.addEventListener(
      "scroll",
      () => {
        state.chatPinnedToBottom = isThreadPinnedToBottom(scroll);
        updateThreadScrollButton();
      },
      { passive: true },
    );
    if (state.chatPinnedToBottom) scrollThreadToBottom(false);
  }
  updateComposerControlsDOM();
  updateThreadScrollButton();
  window.GrihaWidgets?.mountAll();
}

function offlineBannerHtml(): string {
  return state.online
    ? ""
    : `<div class="offline-banner" role="status">Нет соединения — показаны сохранённые данные. Отправка возобновится после восстановления сети.</div>`;
}

function renderThread(app: HTMLElement): void {
  const body = state.booting
    ? `<div class="skeleton"></div><div class="skeleton short"></div>`
    : threadTimelineHtml();
  app.innerHTML = `<div class="mini-shell app-shell thread-mode" id="app-shell">
    ${sidebarHtml()}
    <div class="app-main thread-main">
      ${threadAppBarHtml()}
      ${offlineBannerHtml()}
      ${roomPanelHtml()}
      <main id="thread-scroll" class="thread-scroll">${body}</main>
      ${roomThreadHtml()}
      <button class="scroll-bottom-btn" id="scroll-bottom" type="button" data-action="scroll-bottom" hidden aria-label="Вниз">↓</button>
      ${state.booting ? "" : threadComposerHtml()}
      ${state.toast ? `<div class="toast ${state.toast.kind === "error" ? "error" : ""}"><span>${esc(state.toast.text)}</span></div>` : ""}
    </div>
    ${inspectorHtml()}
  </div>`;
  afterThreadRender();
}

function tasksHtml(): string {
  const tasks = state.tasks.length
    ? state.tasks
        .map(
          (t) => `<div class="provider-item">
            <div class="row between"><b>${esc(t.title)}</b><span class="chip ${t.status === "done" ? "ok" : "warn"}">${esc(t.status)}</span></div>
            ${t.dueAt ? `<div class="tiny">Срок: ${esc(fmtDate(t.dueAt))}</div>` : ""}
            <div class="row-actions">
              ${t.status !== "done" ? `<button class="btn small sec" data-action="task-done" data-id="${esc(t.id)}">Готово</button>` : ""}
              <button class="btn small sec" data-action="task-delete" data-id="${esc(t.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Задач пока нет</div></div>`;
  const reminders = state.reminders.length
    ? state.reminders
        .map(
          (r) => `<div class="provider-item">
            <div class="row between"><b>${esc(r.text)}</b><span class="chip ${r.status === "active" ? "ok" : ""}">${esc(r.status)}</span></div>
            <div class="tiny">${r.nextRunAt ? esc(fmtDate(r.nextRunAt)) : ""} · ${esc(r.channel)}</div>
            <div class="row-actions">
              <button class="btn small sec" data-action="reminder-snooze" data-id="${esc(r.id)}">+15 мин</button>
              <button class="btn small sec" data-action="reminder-delete" data-id="${esc(r.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Напоминаний пока нет</div></div>`;
  return `
    <div class="card">
      <div class="card-title">Новая задача</div>
      <input id="task-title" type="text" placeholder="Что сделать?" />
      <div style="height:6px"></div>
      <input id="task-due" type="datetime-local" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="create-task">Добавить задачу</button></div>
    </div>
    <div class="card">
      <div class="card-title">Новое напоминание</div>
      <input id="reminder-text" type="text" placeholder="О чём напомнить?" />
      <div style="height:6px"></div>
      <input id="reminder-at" type="datetime-local" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="create-reminder">Добавить напоминание</button></div>
      <div class="tiny" style="margin-top:6px">Напоминания доставляются в Telegram/Web Push после настройки канала.</div>
    </div>
    <div class="section-title">Задачи (${state.tasks.length})</div>
    <div class="card">${tasks}</div>
    <div class="section-title">Напоминания (${state.reminders.length})</div>
    <div class="card">${reminders}</div>
  `;
}

function memoryHtml(): string {
  const items = state.memory.length
    ? state.memory
        .map(
          (m) => `<div class="provider-item">
            <div class="row between"><b>${esc(m.text)}</b><span class="chip">${esc(m.kind)}</span></div>
            <div class="tiny">${esc(m.status)} · ${esc(fmtDate(m.updatedAt))}</div>
            <div class="row-actions">
              ${m.sourceMessageId || m.sourceConversationId ? `<button class="btn small sec" data-action="memory-source" data-id="${esc(m.id)}">Источник</button>` : ""}
              <button class="btn small sec" data-action="memory-delete" data-id="${esc(m.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Память пуста</div></div>`;
  return `
    <div class="card">
      <div class="card-title">Добавить факт</div>
      <input id="memory-text" type="text" placeholder="Например: предпочитаю краткие ответы" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="memory-add">Запомнить</button></div>
    </div>
    <div class="card">
      <div class="row" style="gap:6px">
        <input id="memory-query" type="text" placeholder="Поиск по памяти" value="${esc(state.memoryQuery)}" data-input="memory-query" />
        <button class="btn small sec" data-action="memory-search">Найти</button>
      </div>
    </div>
    <div class="section-title">Записи (${state.memory.length})</div>
    <div class="card">${items}</div>
  `;
}

function providersHtml(): string {
  const list = state.providers.length
    ? state.providers
        .map(
          (p) => `<div class="provider-item">
            <div class="row between"><b>${esc(p.label || p.kind)}</b><span class="chip ${p.enabled ? "ok" : ""}">${p.enabled ? "активен" : "выкл"}</span></div>
            <div class="kv-line"><span>Тип</span><span>${esc(p.kind)}</span></div>
            <div class="kv-line"><span>Модель</span><span>${esc(p.models?.main ?? "")}${p.models?.main && p.legacyModels?.includes(p.models.main) ? " (устарела — выберите deepseek-flash / deepseek-v4-pro)" : ""}</span></div>
            <div class="kv-line"><span>Ключ</span><span>${p.hasApiKey ? esc(p.keyHint || "сохранён") : "не задан"}</span></div>
            <div class="row-actions">
              <button class="btn small sec" data-action="provider-test" data-id="${esc(p.id)}">Проверить</button>
              ${!p.enabled ? `<button class="btn small sec" data-action="provider-activate" data-id="${esc(p.id)}">Сделать активным</button>` : ""}
              <button class="btn small sec" data-action="provider-delete" data-id="${esc(p.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Провайдеры не добавлены</div></div>`;
  return `
    <div class="card flat"><div class="muted">BYOK: подключите DeepSeek или OpenAI-compatible провайдера. Ключ хранится зашифрованным на сервере и не возвращается в браузер.</div></div>
    <div class="section-title">Добавить провайдера</div>
    <div class="card">
      <label class="field-label">Тип</label>
      <select id="prov-kind">
        <option value="deepseek">DeepSeek</option>
        <option value="openai_compatible">OpenAI-compatible</option>
        <option value="openai">OpenAI</option>
        <option value="mock">Mock (dev)</option>
      </select>
      <label class="field-label" style="margin-top:8px">Название</label>
      <input id="prov-label" type="text" placeholder="DeepSeek основной" />
      <label class="field-label" style="margin-top:8px">Base URL (опционально)</label>
      <input id="prov-baseurl" type="url" placeholder="https://api.deepseek.com" />
      <label class="field-label" style="margin-top:8px">Модель main</label>
      <input id="prov-main" type="text" placeholder="deepseek-v4-pro" />
      <label class="field-label" style="margin-top:8px">Модель fast</label>
      <input id="prov-fast" type="text" placeholder="deepseek-flash" />
      <label class="field-label" style="margin-top:8px">API-ключ</label>
      <input id="prov-key" type="password" placeholder="sk-..." autocomplete="off" />
      <div class="btn-row" style="margin-top:10px"><button class="btn small" data-action="provider-create">Добавить</button></div>
    </div>
    <div class="section-title">Подключённые (${state.providers.length})</div>
    <div class="card">${list}</div>
  `;
}

/** R-33/R-40: month grid for "calendar" widget blocks (parity with the Mini App calendar). */
function calendarGridHtml(events: Array<{ date?: string; title?: string; hours?: number; status?: string }>): string {
  const byDate = new Map<string, Array<{ date?: string; title?: string; hours?: number; status?: string }>>();
  for (const ev of events) {
    const key = (ev.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const list = byDate.get(key) ?? [];
    list.push(ev);
    byDate.set(key, list);
  }
  const firstDate = [...byDate.keys()].sort()[0];
  const now = new Date();
  const anchor = firstDate ? new Date(`${firstDate}T00:00:00Z`) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth();
  const monthLabel = anchor.toLocaleDateString("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });
  const firstWeekday = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7; // Monday = 0
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const todayKey = new Date().toISOString().slice(0, 10);
  const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const cells: string[] = [];
  const total = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  for (let i = 0; i < total; i++) {
    const dayNum = i - firstWeekday + 1;
    const inMonth = dayNum >= 1 && dayNum <= daysInMonth;
    const date = inMonth ? `${year}-${String(month + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}` : "";
    const dayEvents = date ? byDate.get(date) ?? [] : [];
    const classes = ["calendar-cell", inMonth ? "" : "outside", date === todayKey ? "today" : ""].filter(Boolean).join(" ");
    cells.push(
      `<div class="${classes}"><span class="calendar-daynum">${inMonth ? dayNum : ""}</span>` +
        dayEvents
          .slice(0, 3)
          .map((ev) => `<span class="calendar-event"><b class="calendar-event-name">${esc(ev.title ?? "")}</b>${ev.hours !== undefined ? `<span class="calendar-event-hours">${esc(String(ev.hours))}ч</span>` : ev.status ? `<span class="calendar-event-sub">${esc(ev.status)}</span>` : ""}</span>`)
          .join("") +
        (dayEvents.length > 3 ? `<span class="calendar-more">+${dayEvents.length - 3}</span>` : "") +
        "</div>",
    );
  }
  const unscheduled = events.filter((ev) => !/^\d{4}-\d{2}-\d{2}/.test(ev.date ?? ""));
  return `<div class="calendar-card">
    <div class="calendar-head"><div class="calendar-title">${esc(monthLabel)}</div></div>
    <div class="calendar-grid">
      ${weekdays.map((day) => `<div class="calendar-weekday">${esc(day)}</div>`).join("")}
      ${cells.join("")}
    </div>
    ${unscheduled.length ? `<div>${unscheduled.map((ev) => `<div class="kv-line"><span>${esc(ev.date ?? "")} ${esc(ev.title ?? "")}</span><span>${esc(ev.status ?? "")}</span></div>`).join("")}</div>` : ""}
  </div>`;
}

function widgetBlocksHtml(blocks: WidgetBlock[]): string {
  return blocks
    .map((b) => {
      if (b.type === "heading") return `<h3>${esc(b.text ?? "")}</h3>`;
      if (b.type === "text") return `<p>${esc(b.text ?? "")}</p>`;
      if (b.type === "callout") return `<div class="banner">${esc(b.text ?? "")}</div>`;
      if (b.type === "divider") return `<hr />`;
      if (b.type === "metrics") {
        return `<div class="stat-grid">${(b.items ?? [])
          .map((item) => `<div class="stat"><div class="n">${esc(item.value)}</div><div class="l">${esc(item.label)}</div></div>`)
          .join("")}</div>`;
      }
      if (b.type === "table") {
        const cols = b.columns ?? [];
        const rows = b.rows ?? [];
        return `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((row) => `<tr>${cols.map((c) => `<td>${esc(row[c.key] ?? "")}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`;
      }
      if (b.type === "calendar") {
        const events = b.events ?? [];
        if (events.length === 0) return `<div class="empty"><div class="tiny">Событий нет</div></div>`;
        return calendarGridHtml(events);
      }
      if (b.type === "tabs") {
        return (b.tabs ?? []).map((tab) => `<div><div class="tiny">${esc(tab.label)}</div>${widgetBlocksHtml(tab.blocks ?? [])}</div>`).join("");
      }
      return "";
    })
    .join("");
}

function widgetsHtml(): string {
  const list = state.widgets.length
    ? state.widgets
        .map(
          (w) => `<div class="provider-item">
            <div class="row between"><b>${esc(w.title)}</b><span class="chip">${esc(w.kind)}</span></div>
            ${w.description ? `<div class="tiny">${esc(w.description)}</div>` : ""}
            <div class="tiny">v${w.version} · ${esc(fmtDate(w.updatedAt))}</div>
            <div class="row-actions">
              <button class="btn small sec" data-action="widget-open" data-id="${esc(w.id)}">Открыть</button>
              <button class="btn small sec" data-action="widget-delete" data-id="${esc(w.id)}">Удалить</button>
            </div>
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Виджетов пока нет. Попросите агента создать виджет.</div></div>`;
  const doc = state.widgetDoc
    ? `<div class="section-title">${esc(state.widgetDoc.title)}</div><div class="widget-doc">${widgetBlocksHtml(state.widgetDoc.document.blocks ?? [])}</div>
       <div class="btn-row" style="margin-top:8px"><button class="btn small sec" data-action="widget-close">Закрыть</button></div>`
    : "";
  return `
    <div class="card">
      <div class="card-title">Новый виджет</div>
      <input id="widget-title" type="text" placeholder="Название виджета" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="widget-create">Создать</button></div>
    </div>
    <div class="section-title">Виджеты (${state.widgets.length})</div>
    <div class="card">${list}</div>
    ${doc}
  `;
}

function approvalsHtml(): string {
  const list = state.approvals.length
    ? state.approvals
        .map(
          (a) => `<div class="provider-item">
            <div class="row between"><b>${esc(a.toolName)}</b><span class="chip ${a.status === "approved" ? "ok" : a.status === "rejected" ? "danger" : "warn"}">${esc(a.status)}</span></div>
            <div class="tiny">риск: ${esc(a.risk)} · ${esc(fmtDate(a.createdAt))}</div>
            ${a.argsRedacted ? `<div class="tiny">${esc(JSON.stringify(a.argsRedacted))}</div>` : ""}
            ${a.reason ? `<div class="tiny">Причина: ${esc(a.reason)}</div>` : ""}
            ${a.status === "pending" ? `<div class="row-actions">
              <button class="btn small" data-action="approval-approve" data-id="${esc(a.id)}">Разрешить</button>
              <button class="btn small sec" data-action="approval-reject" data-id="${esc(a.id)}">Отклонить</button>
            </div>` : ""}
          </div>`,
        )
        .join("")
    : `<div class="empty"><div class="tiny">Ожидающих подтверждений нет</div></div>`;
  return `<div class="card flat"><div class="muted">Действия агента, которым нужно ваше подтверждение. Решение привязано к конкретному вызову инструмента.</div></div>
    <div class="section-title">Запросы (${state.approvals.length})</div><div class="card">${list}</div>`;
}

async function loadJobs(): Promise<void> {
  const res = await apiFetch<{ jobs: BackgroundJob[] }>("/jobs");
  state.jobs = res.jobs;
}

function jobsHtml(): string {
  const list = state.jobs.length
    ? state.jobs.map((job) => `<div class="provider-item">
        <div class="row between"><b>${esc(job.kind)}</b><span class="chip ${job.status === "completed" ? "ok" : job.status === "failed" ? "danger" : job.status === "cancelled" ? "" : "warn"}">${esc(job.status)}</span></div>
        <div class="tiny">${esc(fmtDate(job.createdAt))} · попыток: ${job.attempts}</div>
        ${job.error ? `<div class="tiny">Ошибка: ${esc(job.error)}</div>` : ""}
        ${job.result !== undefined ? `<details><summary>Результат</summary><pre class="tiny" style="white-space:pre-wrap">${esc(JSON.stringify(job.result, null, 2))}</pre></details>` : ""}
        ${job.status === "queued" || job.status === "running" ? `<div class="row-actions"><button class="btn small sec" data-action="job-cancel" data-id="${esc(job.id)}">Отменить</button></div>` : ""}
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Фоновых задач нет</div></div>`;
  return `
    <div class="card">
      <div class="card-title">Запустить фоновую задачу</div>
      <label class="field-label">Тип</label>
      <select id="job-kind">
        <option value="digest">Дайджест задач и напоминаний</option>
        <option value="reminder_dispatch">Отправить напоминания</option>
        <option value="subagent">Subagent (поручение)</option>
        <option value="noop">Проверка очереди</option>
      </select>
      <label class="field-label" style="margin-top:8px">Поручение (для subagent)</label>
      <input id="job-prompt" type="text" placeholder="Например: собери краткий план" />
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="job-create">Запустить</button>
        <button class="btn small sec" data-action="job-refresh">Обновить</button>
      </div>
    </div>
    <div class="section-title">Задачи (${state.jobs.length})</div>
    <div class="card">${list}</div>
  `;
}

function searchHtml(): string {
  const q = state.searchQuery.trim();
  const res = state.searchResults;
  const item = (label: string, sub: string, action: string, attrs: string): string =>
    `<button class="btn sec" style="width:100%;text-align:left;margin-bottom:6px" data-action="${action}" ${attrs}><b>${esc(label)}</b>${sub ? `<div class="tiny">${esc(sub)}</div>` : ""}</button>`;
  let results = "";
  if (res) {
    const g = res.groups;
    const convs = g.conversations.length
      ? `<div class="section-title">Чаты</div>${g.conversations.map((c) => item(c.title || `Чат от ${fmtDate(c.updatedAt)}`, c.kind === "group" ? "общий чат" : "личный чат", "search-open", `data-kind="conversation" data-id="${esc(c.id)}"`)).join("")}`
      : "";
    const msgs = g.messages.length
      ? `<div class="section-title">Сообщения</div>${g.messages.map((m) => item(m.content.slice(0, 140), `${m.conversationTitle || "чат"} · ${fmtDate(m.createdAt)}`, "search-open", `data-kind="message" data-id="${esc(m.conversationId)}"`)).join("")}`
      : "";
    const tasks = g.tasks.length
      ? `<div class="section-title">Задачи</div>${g.tasks.map((t) => item(t.title, t.details || t.status, "search-open", `data-kind="task" data-id="${esc(t.id)}"`)).join("")}`
      : "";
    const memory = g.memory.length
      ? `<div class="section-title">Память</div>${g.memory.map((m) => item(m.text.slice(0, 160), m.kind, "search-open", `data-kind="memory" data-id="${esc(m.id)}"`)).join("")}`
      : "";
    const widgets = g.widgets.length
      ? `<div class="section-title">Виджеты</div>${g.widgets.map((w) => item(w.title, w.description || w.kind, "search-open", `data-kind="widget" data-id="${esc(w.id)}"`)).join("")}`
      : "";
    results = res.total === 0
      ? `<div class="card flat"><div class="muted">Ничего не найдено по запросу «${esc(res.query)}».</div></div>`
      : `<div class="card">${convs}${msgs}${tasks}${memory}${widgets}</div>`;
  } else if (q) {
    results = `<div class="card flat"><div class="muted">Поиск…</div></div>`;
  }
  return `<div class="card">
    <div class="card-title">Поиск по всему</div>
    <div class="row" style="gap:6px">
      <input id="search-input" type="text" placeholder="Чаты, задачи, память, виджеты" value="${esc(q)}" data-input="search-query" />
      <button class="btn small" type="button" data-action="search-run">Найти</button>
    </div>
  </div>${results}`;
}

function digestHtml(): string {
  const d = state.digest;
  if (!d) {
    return `<div class="card"><div class="card-title">Сводка дня</div><div class="muted">Загрузка…</div><div class="btn-row" style="margin-top:8px"><button class="btn small sec" type="button" data-action="digest-refresh">Обновить</button></div></div>`;
  }
  const taskRow = (t: TaskItem): string => `<div class="provider-item"><div class="row between"><b>${esc(t.title)}</b><span class="chip warn">${esc(t.status)}</span></div>${t.dueAt ? `<div class="tiny">${esc(fmtDate(t.dueAt))}</div>` : ""}</div>`;
  const overdue = d.tasks.overdue.length ? d.tasks.overdue.map(taskRow).join("") : `<div class="empty"><div class="tiny">Просроченных задач нет</div></div>`;
  const dueSoon = d.tasks.dueSoon.length ? d.tasks.dueSoon.map(taskRow).join("") : `<div class="empty"><div class="tiny">Задач на 24 часа нет</div></div>`;
  const reminders = d.reminders.length
    ? d.reminders.map((r) => `<div class="provider-item"><b>${esc(r.text)}</b><div class="tiny">${r.nextRunAt ? esc(fmtDate(r.nextRunAt)) : ""}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Напоминаний на 24 часа нет</div></div>`;
  const conversations = d.conversations.length
    ? d.conversations.map((c) => `<button class="btn sec" style="width:100%;text-align:left;margin-bottom:6px" type="button" data-action="search-open" data-kind="conversation" data-id="${esc(c.id)}"><b>${esc(c.title || `Чат от ${fmtDate(c.updatedAt)}`)}</b><div class="tiny">${esc(fmtDate(c.updatedAt))}</div></button>`).join("")
    : `<div class="empty"><div class="tiny">Чатов нет</div></div>`;
  return `<div class="card">
    <div class="row between"><div class="card-title">Сводка дня</div><button class="btn small sec" type="button" data-action="digest-refresh">Обновить</button></div>
    <div class="tiny">${esc(fmtDate(d.generatedAt))} · открытых задач: ${d.tasks.openCount} · токенов сегодня: ${d.usage.today.totalTokens}</div>
  </div>
  <div class="section-title">Просрочено</div><div class="card">${overdue}</div>
  <div class="section-title">На 24 часа</div><div class="card">${dueSoon}</div>
  <div class="section-title">Напоминания</div><div class="card">${reminders}</div>
  <div class="section-title">Последние чаты</div><div class="card">${conversations}</div>`;
}

async function loadDevices(): Promise<void> {
  const res = await apiFetch<{ devices: typeof state.devices }>("/devices");
  state.devices = res.devices;
}

async function loadWorkingChats(): Promise<void> {
  const res = await apiFetch<{ chats: WorkingChatSummary[] }>("/observability/chats");
  state.workingChats = res.chats;
}

async function loadTrace(traceId: string): Promise<void> {
  const res = await apiFetch<{ trace: WorkingTrace }>(`/observability/traces/${encodeURIComponent(traceId)}`);
  state.selectedTrace = res.trace;
}

async function loadWorkflows(): Promise<void> {
  const res = await apiFetch<{ workflows: typeof workflowRuns }>("/workflows");
  workflowRuns = res.workflows;
}

function devicesHtml(): string {
  const rows = state.devices.length
    ? state.devices.map((device) => `<div class="provider-item"><div class="row between"><b>${esc(device.name)}</b><span class="chip ${device.revokedAt ? "warn" : "ok"}">${device.revokedAt ? "revoked" : "active"}</span></div><div class="tiny">${esc(device.platform ?? "device")} · ${esc(device.scopes.join(", "))} · ${esc(fmtDate(device.createdAt))}</div>${device.revokedAt ? "" : `<div class="row-actions"><button class="btn small sec" data-action="device-revoke" data-id="${esc(device.id)}">Отозвать</button></div>`}</div>`).join("")
    : `<div class="empty"><div class="tiny">Устройств пока нет</div></div>`;
  return `<div class="section-title">Устройства</div>
    <div class="card"><button class="btn" data-action="device-pair-create">Создать code для нового устройства</button>${state.devicesPairCode ? `<div class="tiny" style="margin-top:10px">Pair code:</div><div style="font-size:20px;font-weight:600;letter-spacing:2px">${esc(state.devicesPairCode)}</div>` : ""}</div>
    <div class="card">${rows}</div>`;
}

function workflowsHtml(): string {
  const rows = workflowRuns.length
    ? workflowRuns.map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.name)}</b><span class="chip ${item.status === "completed" ? "ok" : item.status === "failed" ? "warn" : ""}">${esc(item.status)}</span></div><div class="tiny">${esc(item.id)} · ${esc(fmtDate(item.createdAt))}</div>${item.currentStep ? `<div class="tiny">Шаг: ${esc(item.currentStep)}</div>` : ""}${item.errorMessage ? `<div class="tiny">${esc(item.errorMessage)}</div>` : ""}${item.status === "queued" || item.status === "running" ? `<div class="row-actions"><button class="btn small sec" data-action="workflow-cancel" data-id="${esc(item.id)}">Отменить</button></div>` : ""}</div>`).join("")
    : `<div class="empty"><div class="tiny">Workflow пока не запускались</div></div>`;
  return `<div class="section-title">Workflows</div><div class="card">${rows}</div>`;
}

async function loadHost(): Promise<void> {
  const [ops, proposals, workflows] = await Promise.all([
    apiFetch<{ operations: typeof hostOperations }>("/host/operations"),
    apiFetch<{ proposals: typeof hostProposals }>("/host/proposals"),
    apiFetch<{ workflows: typeof workflowRuns }>("/workflows"),
  ]);
  hostOperations = ops.operations;
  hostProposals = proposals.proposals;
  workflowRuns = workflows.workflows;
}

function hostHtml(): string {
  const proposals = hostProposals.length
    ? hostProposals.map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.title)}</b><span class="chip ${item.status === "proposed" ? "warn" : "ok"}">${esc(item.status)}</span></div><div class="tiny">${esc(item.goal)}</div><div class="tiny">${esc(item.branch)} · риск ${esc(item.riskLevel)} · ${esc(fmtDate(item.createdAt))}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Предложений изменений пока нет</div></div>`;
  const operations = hostOperations.length
    ? hostOperations.slice(0, 30).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.kind)}</b><span class="chip ${item.status === "failed" ? "warn" : "ok"}">${esc(item.status)}</span></div><div class="tiny">${esc(item.cwd ?? "")} · риск ${esc(item.riskLevel)} · ${esc(fmtDate(item.createdAt))}</div>${item.errorMessage ? `<div class="tiny">${esc(item.errorMessage)}</div>` : ""}</div>`).join("")
    : `<div class="empty"><div class="tiny">Операций на машине пока нет</div></div>`;
  const workflows = workflowRuns.length
    ? workflowRuns.slice(0, 30).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.name)}</b><span class="chip ${item.status === "completed" ? "ok" : item.status === "failed" ? "warn" : ""}">${esc(item.status)}</span></div><div class="tiny">${esc(item.id)} · ${esc(fmtDate(item.createdAt))}</div>${item.currentStep ? `<div class="tiny">Шаг: ${esc(item.currentStep)}</div>` : ""}${item.errorMessage ? `<div class="tiny">${esc(item.errorMessage)}</div>` : ""}${item.status === "queued" || item.status === "running" ? `<div class="row-actions"><button class="btn small sec" data-action="workflow-cancel" data-id="${esc(item.id)}">Отменить</button></div>` : ""}</div>`).join("")
    : `<div class="empty"><div class="tiny">Workflow пока не запускались</div></div>`;
  return `<div class="section-title">Workflows</div><div class="card">${workflows}</div><div class="section-title">Self-changes</div><div class="card">${proposals}</div><div class="section-title">Операции на машине</div><div class="card">${operations}</div>`;
}

function tracesHtml(): string {
  const rows = state.workingChats
    .map((chat) => {
      const title = chat.title || chat.chatId || chat.sessionId;
      const openChat = chat.conversationId
        ? `<button class="btn small sec" type="button" data-action="open-working-chat" data-id="${esc(chat.conversationId)}">Открыть чат</button>`
        : "";
      return `<div class="card flat" style="margin-bottom:8px">
        <div class="row between"><b>${esc(title)}</b><span class="chip ${chat.lastStatus === "failed" ? "warn" : "ok"}">${esc(chat.lastStatus)}</span></div>
        <div class="tiny">${esc(chat.channel)} · ${esc(chat.chatId || chat.sessionId)} · трейсов: ${chat.traceCount}</div>
        <div class="tiny">${esc(fmtDate(chat.lastStartedAt))}${chat.lastErrorCode ? ` · ${esc(chat.lastErrorCode)}` : ""}</div>
        <div class="row-actions" style="margin-top:8px">${openChat}<button class="btn small sec" type="button" data-action="open-trace" data-id="${esc(chat.lastTraceId)}">Открыть трейс</button></div>
      </div>`;
    })
    .join("");
  const trace = state.selectedTrace;
  const detail = trace
    ? `<div class="card"><div class="card-title">Трейс ${esc(trace.traceId)}</div>
        <div class="kv-line"><span>Чат / сессия</span><span>${esc(trace.chatId || trace.sessionId)}</span></div>
        <div class="kv-line"><span>Статус</span><span>${esc(trace.status)}</span></div>
        <div class="kv-line"><span>Повторов</span><span>${trace.retryCount}${trace.agentVersion ? ` · ${esc(trace.agentVersion)}` : ""}</span></div>
        <div class="kv-line"><span>Шагов</span><span>${trace.stepCount}${trace.durationMs !== undefined ? ` · ${trace.durationMs} ms` : ""}</span></div>
        ${trace.errorCode ? `<div class="kv-line"><span>Ошибка</span><span>${esc(trace.errorCode)}</span></div>` : ""}
        ${trace.taskOutcome ? `<div class="kv-line"><span>Итог</span><span>${esc(trace.taskOutcome)}</span></div>` : ""}
        <div class="section-title" style="margin-top:10px">Шаги</div>
        ${trace.steps.map((step) => {
          const metadata = step.metadata && Object.keys(step.metadata).length > 0
            ? `<details class="trace-step-meta"><summary>metadata</summary><pre>${esc(JSON.stringify(step.metadata, null, 2))}</pre></details>`
            : "";
          return `<div class="trace-step"><div class="kv-line"><span>${esc(step.type)} · ${esc(step.status)}</span><span>${step.durationMs !== undefined ? `${step.durationMs} ms` : esc(fmtDate(step.startedAt))}</span></div>${metadata}</div>`;
        }).join("") || `<div class="tiny">Шаги не записаны</div>`}
      </div>`
    : "";
  return `<div class="card flat"><div class="tiny">Трейсы рабочих чатов: каждый AI-ход из Telegram и PWA. Нажмите «Открыть трейс», чтобы увидеть шаги хода.</div></div>${detail}<div class="section-title">Рабочие чаты</div>${rows || `<div class="empty"><div class="tiny">Трейсов пока нет — напишите Грише в Telegram или PWA.</div></div>`}`;
}

function moreHtml(): string {
  // R-33: hide sections the role cannot use.
  const button = (capability: string | undefined, attrs: string, label: string): string =>
    canUse(capability) ? `<button class="btn sec" style="width:100%;margin-bottom:8px" ${attrs}>${label}</button>` : "";
  return `
    <div class="card">
      ${button("providers.read", 'data-action="go-screen" data-screen="providers"', "Провайдеры и API-ключи")}
      ${button("approvals.read", 'data-action="go-screen" data-screen="approvals"', "Подтверждения")}
      ${button("chat", 'data-action="open-search"', "Поиск по всему (Ctrl+K)")}
      ${button("tasks", 'data-action="go-screen" data-screen="digest"', "Сводка дня")}
      ${button("widgets.read", 'data-action="go-screen" data-screen="widgets"', "Виджеты")}
      ${button("jobs.read", 'data-action="go-screen" data-screen="jobs"', "Фоновые задачи")}
      ${button("usage.read", 'data-action="go-screen" data-screen="traces"', "Рабочие чаты и трейсы")}
      ${button("finance.read", 'data-action="go-screen" data-screen="finance"', "Финансы")}
      ${button("integrations", 'data-action="go-screen" data-screen="connectors"', "Коннекторы (календарь/почта)")}
      ${button("remote.control", 'data-action="go-screen" data-screen="environments"', "Окружения и MCP")}
      ${button("chat", 'data-action="go-screen" data-screen="skills"', "Скиллы")}
      ${button("chat", 'data-action="go-screen" data-screen="workflows"', "Workflows")}
      ${button("chat", 'data-action="go-screen" data-screen="devices"', "Устройства и pairing")}
      ${state.me?.user.role === "owner" ? button("chat", 'data-action="go-screen" data-screen="host"', "Доступ к машине / self-changes") : ""}
      ${button("remote.control", 'data-action="go-screen" data-screen="members"', "Участники и права")}
      ${button("assignments.read", 'data-action="go-screen" data-screen="assignments"', "Поручения сотрудникам")}
      ${button("chat", 'data-action="new-shared-chat"', "Создать общий чат")}
      <button class="btn sec" style="width:100%" data-action="go-screen" data-screen="settings">Настройки</button>
    </div>
    <div class="card flat"><div class="muted">Гриша-Секретарь: чат, голос, задачи, память, BYOK. Тот же агент, что в Telegram.</div></div>
  `;
}

async function uploadAttachmentFiles(files: FileList | null): Promise<void> {
  if (!files || files.length === 0) return;
  for (const file of Array.from(files)) {
    if (state.pendingAttachments.length >= 5) {
      toast("Максимум 5 вложений", "error");
      break;
    }
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const res = await apiFetch<{ attachment: AttachmentMeta }>("/attachments", { method: "POST", body: form });
      state.pendingAttachments.push(res.attachment);
      render();
    } catch (error) {
      handleError(error);
    }
  }
}

async function loadSkills(): Promise<void> {
  if (state.spaces.length === 0) {
    const spacesRes = await apiFetch<{ spaces: SpaceItem[] }>("/spaces").catch(() => ({ spaces: [] }));
    state.spaces = spacesRes.spaces;
  }
  if (state.skillSpaceId) {
    const roomsRes = await apiFetch<{ rooms: RoomItem[] }>(`/spaces/${encodeURIComponent(state.skillSpaceId)}/rooms`).catch(() => ({ rooms: [] }));
    state.skillRooms = roomsRes.rooms;
    if (state.skillRoomId && !state.skillRooms.some((room) => room.id === state.skillRoomId)) state.skillRoomId = null;
  } else {
    state.skillRooms = [];
    state.skillRoomId = null;
  }
  const params = new URLSearchParams();
  if (state.skillSpaceId) params.set("spaceId", state.skillSpaceId);
  if (state.skillSpaceId && state.skillRoomId) params.set("roomId", state.skillRoomId);
  const query = params.toString() ? `?${params.toString()}` : "";
  const [res, packsRes] = await Promise.all([
    apiFetch<{ skills: SkillSummary[] }>(`/skills${query}`),
    apiFetch<{ packs: SkillPack[] }>("/skills/packs").catch(() => ({ packs: [] })),
  ]);
  state.skills = res.skills;
  state.skillPacks = packsRes.packs;
}

async function loadFinance(): Promise<void> {
  const [summary, expenses, invoices] = await Promise.all([
    apiFetch<{ byCurrency: FinanceCurrencySummary[]; mixedCurrencies: boolean }>("/finance/summary"),
    apiFetch<{ items: FinanceExpenseItem[] }>("/finance/expenses"),
    apiFetch<{ invoices: FinanceInvoiceItem[] }>("/finance/invoices"),
  ]);
  state.financeSummary = summary.byCurrency;
  state.financeMixed = summary.mixedCurrencies;
  state.financeExpenses = expenses.items;
  state.financeInvoices = invoices.invoices;
}

function financeHtml(): string {
  const summary = state.financeSummary.length
    ? state.financeSummary.map((bucket) => `<div class="kv-line"><span>${esc(bucket.currency)} · ${bucket.count} операций</span><span><b>${esc(bucket.total)}</b></span></div>`).join("")
    : `<div class="muted">Расходов пока нет.</div>`;
  const expenses = state.financeExpenses.length
    ? state.financeExpenses.slice(0, 20).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.vendor)}</b><span>${esc(item.amount)} ${esc(item.currency)}</span></div><div class="tiny">${esc(item.date)}${item.category ? ` · ${esc(item.category)}` : ""}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Записей нет</div></div>`;
  const invoices = state.financeInvoices.length
    ? state.financeInvoices.slice(0, 20).map((item) => `<div class="provider-item"><div class="row between"><b>${esc(item.number)}</b><span class="chip">${esc(item.status)}</span></div><div class="tiny">${esc(item.vendor ?? "")} ${esc(item.amount)} ${esc(item.currency)}${item.dueDate ? ` · до ${esc(item.dueDate.slice(0, 10))}` : ""}</div></div>`).join("")
    : `<div class="empty"><div class="tiny">Счетов нет</div></div>`;
  return `<div class="card">
    <div class="row between"><div class="card-title">Финансы</div><button class="btn small sec" type="button" data-action="finance-refresh">Обновить</button></div>
    ${state.financeMixed ? `<div class="tiny warn">Валюты показываются раздельно</div>` : ""}
    ${summary}
  </div>
  <div class="card">
    <div class="card-title">Новый расход</div>
    <div class="row" style="gap:6px;flex-wrap:wrap">
      <input id="fin-date" type="date" value="${new Date().toISOString().slice(0, 10)}" />
      <input id="fin-vendor" type="text" placeholder="Поставщик" />
      <input id="fin-amount" type="number" min="0.01" step="0.01" placeholder="Сумма" />
      <input id="fin-currency" type="text" value="RUB" maxlength="3" style="width:70px" />
      <input id="fin-category" type="text" placeholder="Категория" />
      <button class="btn small" type="button" data-action="finance-add-expense">Записать</button>
    </div>
  </div>
  <div class="section-title">Расходы</div><div class="card">${expenses}</div>
  <div class="section-title">Счета</div><div class="card">${invoices}</div>`;
}

function skillsHtml(): string {
  const owner = state.me?.user.role === "owner";
  const spaceOptions = state.spaces.map((space) => `<option value="${esc(space.id)}"${state.skillSpaceId === space.id ? " selected" : ""}>${esc(space.icon || "🏠")} ${esc(space.name)}</option>`).join("");
  const roomOptions = state.skillRooms.map((room) => `<option value="${esc(room.id)}"${state.skillRoomId === room.id ? " selected" : ""}>${esc(room.icon || "💬")} ${esc(room.title)}</option>`).join("");
  const spacePolicy = `<div class="card" style="margin-bottom:8px">
    <div class="card-title">Политика skill для пространства</div>
    <div class="tiny">Если выбрать пространство, можно включить или выключить skill для всех его комнат. Явное действие пользователя имеет приоритет.</div>
    <select id="skill-space-select" data-change="skill-space" style="margin-top:8px" aria-label="Пространство skill-политики">
      <option value="">Не ограничено</option>${spaceOptions}
    </select>
    ${state.skillSpaceId ? `<div class="card-title" style="margin-top:12px">Политика skill для комнаты</div>
    <div class="tiny">Комната может уточнить политику пространства: выключить skill в конкретной комнате или включить его там, где пространство не задаёт запрет.</div>
    <select id="skill-room-select" data-change="skill-room" style="margin-top:8px" aria-label="Комната skill-политики">
      <option value="">Не ограничено</option>${roomOptions}
    </select>` : ""}
  </div>`;
  const packCards = state.skillPacks.map((pack) => {
    const packSkills = pack.skills
      .map((name) => state.skills.find((skill) => skill.name === name))
      .filter((skill): skill is SkillSummary => Boolean(skill));
    const enabledCount = packSkills.filter((skill) => skill.spaceEnabled === true).length;
    const disabledCount = packSkills.filter((skill) => skill.spaceEnabled === false).length;
    return `<div class="card flat" style="margin-bottom:8px">
      <div class="row between"><b>${esc(pack.name)}</b><span class="tiny">${enabledCount} вкл · ${disabledCount} выкл из ${packSkills.length}</span></div>
      <div class="tiny">${esc(pack.description)}</div>
      <div class="tiny" style="margin-top:4px">${esc(pack.skills.join(", "))}</div>
      ${pack.missing?.length ? `<div class="tiny warn">Нет в каталоге: ${esc(pack.missing.join(", "))}</div>` : ""}
      <div class="btn-row" style="margin-top:6px">
        <button class="btn small" type="button" data-action="skill-pack-apply" data-pack="${esc(pack.id)}" data-mode="enable">Включить в пространстве</button>
        <button class="btn small sec" type="button" data-action="skill-pack-apply" data-pack="${esc(pack.id)}" data-mode="disable">Выключить в пространстве</button>
      </div>
    </div>`;
  }).join("");
  const packsCard = state.skillSpaceId
    ? `<div class="card" style="margin-bottom:8px">
    <div class="card-title">Наборы skills для пространства</div>
    <div class="tiny">Одним действием включите или выключите набор skills для выбранного пространства.</div>
    <div style="margin-top:10px">${packCards || `<div class="tiny">Наборы недоступны</div>`}</div>
  </div>`
    : "";
  const cards = state.skills.map((skill) => `<div class="card flat" style="margin-bottom:8px">
    <div class="row between"><b>${esc(skill.name)}</b><span class="row" style="gap:6px;align-items:center">${skill.trustTier ? `<span class="chip ${skill.trustTier === "unreviewed" ? "warn" : ""}">${esc(skill.trustTier)}</span>` : ""}<span class="chip ${skill.enabled === false ? "warn" : "ok"}">${skill.enabled === false ? "выключен" : "включён"}</span>${state.skillSpaceId ? `<span class="chip ${skill.spaceEnabled === false ? "warn" : skill.spaceEnabled === true ? "ok" : ""}">пространство: ${skill.spaceEnabled === false ? "выкл" : skill.spaceEnabled === true ? "вкл" : "по умолчанию"}</span><button class="btn small sec" type="button" data-action="toggle-space-skill" data-name="${esc(skill.name)}">${skill.spaceEnabled === false ? "Включить в пространстве" : "Выключить в пространстве"}</button>` : ""}${state.skillRoomId ? `<span class="chip ${skill.roomEnabled === false ? "warn" : skill.roomEnabled === true ? "ok" : ""}">комната: ${skill.roomEnabled === false ? "выкл" : skill.roomEnabled === true ? "вкл" : "по умолчанию"}</span><button class="btn small sec" type="button" data-action="toggle-room-skill" data-name="${esc(skill.name)}">${skill.roomEnabled === false ? "Включить в комнате" : "Выключить в комнате"}</button>` : ""}<button class="btn small ${skill.enabled === false ? "" : "sec"}" type="button" data-action="toggle-skill" data-name="${esc(skill.name)}">${skill.enabled === false ? "Включить" : "Выключить"}</button>${skill.version ? `<span class="chip">v${esc(skill.version)}</span>` : ""}${owner && skill.trustTier && skill.trustTier !== "bundled" ? `<button class="btn small sec" type="button" data-action="skill-delete" data-name="${esc(skill.name)}">Удалить</button>` : ""}</span></div>
    <div class="tiny">${esc(skill.description)}</div>
    ${skill.provenance?.repo ? `<div class="tiny" style="margin-top:4px">${esc(skill.provenance.repo)}${skill.provenance.commit ? ` @ ${esc(skill.provenance.commit.slice(0, 8))}` : ""}${skill.provenance.importedAt ? ` · ${esc(fmtDate(skill.provenance.importedAt))}` : ""}</div>` : ""}
    ${skill.requiredCapabilities?.length ? `<div class="tiny" style="margin-top:4px">Нужны capabilities: ${esc(skill.requiredCapabilities.join(", "))}</div>` : ""}
    ${skill.allowedTools?.length ? `<div class="tiny" style="margin-top:4px">Только инструменты: ${esc(skill.allowedTools.join(", "))}</div>` : ""}
    ${skill.scripts?.length ? `<div class="tiny warn" style="margin-top:4px">Содержит scripts: ${esc(skill.scripts.join(", "))}</div>` : ""}
    ${skill.commands?.length ? `<div class="tiny" style="margin-top:6px">Команды: ${esc(skill.commands.join(", "))}</div>` : ""}
    ${skill.tags?.length ? `<div class="chips" style="margin-top:6px">${skill.tags.map((tag) => `<span class="chip">${esc(tag)}</span>`).join("")}</div>` : ""}
  </div>`).join("");
  const preview = state.skillImportPreview;
  const importForm = owner ? `<div class="card">
    <div class="card-title">Импорт скилла из GitHub</div>
    <div class="tiny">Только owner. Импорт привязывается к commit SHA, проходит approval и по умолчанию не копирует scripts.</div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">
      <input id="skill-import-repo" type="text" placeholder="owner/repo" />
      <input id="skill-import-path" type="text" placeholder="skills/my-skill" />
      <input id="skill-import-ref" type="text" placeholder="main (optional)" />
      <button class="btn small" type="button" data-action="skill-import-preview">Preview</button>
    </div>
    ${preview ? `<div class="card flat" style="margin-top:8px">
      <div><b>${esc(preview.name)}</b> <span class="chip">${esc(preview.trustTier)}</span> <span class="tiny">${esc(preview.repo)} @ ${esc(preview.commit.slice(0, 8))}</span></div>
      <div class="tiny">Файлы: ${esc(preview.files.map((file) => file.path).join(", "))}</div>
      ${preview.scripts.length ? `<div class="tiny warn">scripts: ${esc(preview.scripts.join(", "))} (копировать только с явным разрешением)</div>` : ""}
      ${preview.requiredCapabilities.length ? `<div class="tiny">capabilities: ${esc(preview.requiredCapabilities.join(", "))}</div>` : ""}
      ${preview.allowedTools.length ? `<div class="tiny">allowedTools: ${esc(preview.allowedTools.join(", "))}</div>` : ""}
      ${preview.warnings.length ? `<div class="tiny warn">${esc(preview.warnings.join("; "))}</div>` : ""}
      <label class="tiny" style="display:block;margin-top:6px"><input id="skill-import-allow-scripts" type="checkbox" /> Разрешить scripts</label>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" type="button" data-action="skill-import-request">Запросить approval</button>
        ${state.skillImportApprovalId ? `<button class="btn small" type="button" data-action="skill-import-apply">Применить</button>` : ""}
      </div>
      ${state.skillImportApprovalId ? `<div class="tiny">Approval создан. Подтвердите его в «Подтверждения», затем нажмите «Применить».</div>` : ""}
    </div>` : ""}
  </div>` : "";
  return `${spacePolicy}${packsCard}${importForm}<div class="card">
    <div class="card-title">Доступные скиллы</div>
    <div class="tiny">Bundled-скиллы включены; unreviewed включаются только явно и требуют нужных capabilities.</div>
    <div style="margin-top:10px">${cards || `<div class="tiny">Скиллы не найдены</div>`}</div>
  </div>`;
}

async function loadConnectors(): Promise<void> {
  const res = await apiFetch<{ connectors: ConnectorSummary[] }>("/connectors");
  state.connectors = res.connectors;
}

function connectorsHtml(): string {
  const cards = state.connectors.map((item) => {
    const status = !item.configured ? "Не настроен на сервере" : item.connected ? "Подключён" : "Не подключён";
    const actions: string[] = [];
    if (!item.connected) {
      actions.push(`<button class="btn small" data-action="connector-connect" data-provider="${esc(item.provider)}">Подключить</button>`);
    } else {
      actions.push(`<button class="btn small sec" data-action="connector-disconnect" data-provider="${esc(item.provider)}">Отключить</button>`);
      if (item.supportsCalendar) {
        actions.push(`<button class="btn small sec" data-action="connector-calendar" data-provider="${esc(item.provider)}">События</button>`);
      }
      if (item.supportsEmail) {
        actions.push(`<button class="btn small sec" data-action="connector-email" data-provider="${esc(item.provider)}">Письма</button>`);
      }
    }
    return `<div class="card flat" style="margin-bottom:8px">
      <div class="card-title">${esc(item.title)}</div>
      <div class="tiny">${esc(item.description)}</div>
      <div class="kv-line"><span>Статус</span><span>${esc(status)}</span></div>
      ${item.accountLabel ? `<div class="kv-line"><span>Аккаунт</span><span>${esc(item.accountLabel)}</span></div>` : ""}
      <div class="btn-row" style="margin-top:8px">${actions.join("")}</div>
    </div>`;
  }).join("");
  return `<div class="card">
      <div class="card-title">OAuth-коннекторы</div>
      <div class="tiny">Календарь и почта подключаются с OAuth; токены хранятся зашифрованно, доступ только на чтение.</div>
      <div style="margin-top:10px">${cards || `<div class="empty"><div class="tiny">Коннекторы недоступны</div></div>`}</div>
    </div>
    ${state.connectorResult ? `<div class="card"><div class="card-title">${esc(state.connectorResult.title)}</div>${state.connectorResult.lines.map((line) => `<div class="kv-line"><span>${esc(line)}</span></div>`).join("")}</div>` : ""}`;
}

async function loadEnvironments(): Promise<void> {
  const [envRes, mcpRes] = await Promise.allSettled([
    apiFetch<{ environments: EnvironmentSummary[] }>("/environments"),
    apiFetch<{ tools: McpToolSummary[] }>("/mcp"),
  ]);
  if (envRes.status === "fulfilled") state.environments = envRes.value.environments;
  if (mcpRes.status === "fulfilled") state.mcpTools = mcpRes.value.tools;
}

function environmentsHtml(): string {
  const envs = state.environments.length
    ? state.environments.map((env) => `<div class="card flat" style="margin-bottom:8px">
        <div class="row between"><b>${esc(env.name)}</b><span class="chip ok">${esc(env.modeCeiling)}</span></div>
        <div class="tiny">${esc(env.baseUrl)}</div>
        <div class="kv-line"><span>Scopes</span><span>${esc(env.scopes.join(", "))}</span></div>
        <div class="row-actions"><button class="btn small sec" data-action="environment-revoke" data-id="${esc(env.id)}">Отключить</button></div>
      </div>`).join("")
    : `<div class="empty"><div class="tiny">Linked environments не добавлены</div></div>`;
  const tools = state.mcpTools.length
    ? state.mcpTools.map((tool) => `<div class="kv-line"><span>${esc(tool.name)}</span><span class="tiny">${esc(tool.description)}</span></div>`).join("")
    : `<div class="tiny">MCP-каталог недоступен</div>`;
  return `<div class="card">
      <div class="card-title">Linked environments</div>
      <div class="tiny">Другие инсталляции Гриши: связь по scoped-token и mode ceiling, токен хранится на сервере.</div>
      <div style="margin-top:10px">${envs}</div>
    </div>
    <div class="card">
      <label class="field-label">Название окружения</label><input id="env-name" type="text" placeholder="office-vps" />
      <label class="field-label" style="margin-top:8px">Base URL</label><input id="env-url" type="url" placeholder="https://griha.example.com" />
      <label class="field-label" style="margin-top:8px">Scoped token</label><input id="env-token" type="password" placeholder="token" autocomplete="off" />
      <label class="field-label" style="margin-top:8px">Mode ceiling</label>
      <select id="env-mode"><option value="standard">standard</option><option value="read">read</option><option value="supervised">supervised</option><option value="full">full</option></select>
      <div class="btn-row" style="margin-top:10px"><button class="btn small" data-action="environment-add">Добавить окружение</button></div>
    </div>
    <div class="card">
      <div class="card-title">MCP-инструменты</div>
      <div class="tiny">JSON-RPC endpoint: <code>/mcp</code> · доступ по scoped OAuth/API key</div>
      <div style="margin-top:8px">${tools}</div>
    </div>`;
}

async function loadUsage(): Promise<void> {
  const res = await apiFetch<{ usage: UsageSummary; dailyTokenBudget: number }>("/usage");
  state.usage = res.usage;
  state.dailyTokenBudget = res.dailyTokenBudget;
}

async function loadVoiceSettings(): Promise<void> {
  try {
    const res = await apiFetch<{
      settings: { voice?: string; speed?: number };
      providerId?: string | null;
      defaultVoice?: string | null;
      voices: string[];
    }>("/voice/settings");
    state.voiceSettings = {
      voices: res.voices ?? [],
      ...(res.settings.voice ? { voice: res.settings.voice } : {}),
      ...(res.settings.speed !== undefined ? { speed: res.settings.speed } : {}),
      ...(res.defaultVoice ? { defaultVoice: res.defaultVoice } : {}),
      ...(res.providerId !== undefined ? { providerId: res.providerId } : {}),
    };
  } catch {
    state.voiceSettings = { voices: [] };
  }
}

async function loadPushState(): Promise<void> {
  const [subs, notes] = await Promise.all([
    apiFetch<{ subscriptions: Array<{ id: string }> }>("/push/subscriptions"),
    apiFetch<{ notifications: AppNotification[] }>("/push/notifications"),
  ]);
  state.pushSubscribed = subs.subscriptions.length > 0;
  state.notifications = notes.notifications;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

async function enablePush(): Promise<void> {
  if (!state.meta?.features.push) {
    toast("Push не настроен на сервере (нужен VAPID)", "error");
    return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    toast("Браузер не поддерживает Web Push", "error");
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    toast("Разрешите уведомления в браузере", "error");
    return;
  }
  const registration = await navigator.serviceWorker.ready;
  const keyRes = await apiFetch<{ publicKey: string }>("/push/vapid-public-key");
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing ?? (await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey),
  }));
  const json = subscription.toJSON();
  const keys = json.keys;
  if (!json.endpoint || !keys?.p256dh || !keys.auth) throw new Error("push_subscription_invalid");
  await apiFetch("/push/subscriptions", {
    method: "POST",
    body: JSON.stringify({ endpoint: json.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, userAgent: navigator.userAgent }),
  });
  await loadPushState();
  render();
  toast("Push подключён");
}

async function disablePush(): Promise<void> {
  if ("serviceWorker" in navigator && "PushManager" in window) {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await subscription.unsubscribe();
  }
  const res = await apiFetch<{ subscriptions: Array<{ id: string }> }>("/push/subscriptions");
  for (const item of res.subscriptions) {
    await apiFetch(`/push/subscriptions/${encodeURIComponent(item.id)}`, { method: "DELETE" });
  }
  await loadPushState();
  render();
  toast("Push отключён");
}

async function loadMembers(): Promise<void> {
  const res = await apiFetch<{ members: MemberSummary[] }>("/members");
  state.members = res.members;
}

function membersHtml(): string {
  const rows = state.members.map((m) => `<div class="card flat" style="margin-bottom:8px">
    <div class="row between"><b>${esc(m.displayName ?? m.id)}</b><span class="chip">${esc(m.role)}</span></div>
    <div class="tiny">${m.telegramId ? `Telegram: ${esc(m.telegramId)}` : "вход по приглашению"}</div>
    ${m.usageToday ? `<div class="kv-line"><span>Сегодня</span><span>${m.usageToday.totalTokens} ток. · $${m.usageToday.costUsd.toFixed(4)}</span></div>` : ""}
    ${m.usageMonth ? `<div class="kv-line"><span>За месяц</span><span>${m.usageMonth.totalTokens} ток. · $${m.usageMonth.costUsd.toFixed(4)}</span></div>` : ""}
    <div class="kv-line"><span>Дневной лимит</span><span>${m.dailyTokenBudget && m.dailyTokenBudget > 0 ? `${m.dailyTokenBudget} ток.` : "без лимита"}</span></div>
    ${m.role !== "owner" ? `<div class="row" style="margin-top:8px;gap:8px">
      <select id="member-role-${esc(m.id)}" class="search" style="margin:0;flex:1">
        ${["admin", "employee", "member", "viewer"].map((role) => `<option value="${role}" ${m.role === role ? "selected" : ""}>${role}</option>`).join("")}
      </select>
      <input id="member-budget-${esc(m.id)}" class="search" style="margin:0;flex:1" type="number" min="0" step="1000" placeholder="дневной лимит" value="${esc(m.dailyTokenBudget && m.dailyTokenBudget > 0 ? m.dailyTokenBudget : 0)}" />
      <button class="btn small" data-action="member-save" data-id="${esc(m.id)}">Сохранить</button>
    </div>` : ""}
  </div>`).join("");
  return `<div class="card"><div class="card-title">Участники</div><div class="tiny">Роль определяет доступ к функциям: owner - всё, admin - управление, member - чат/задачи/память/голос, viewer - только чтение.</div></div>${rows || `<div class="empty">Участников пока нет</div>`}`;
}

async function loadAssignments(): Promise<void> {
  const role = state.me?.user.role;
  const [res] = await Promise.all([
    apiFetch<{ assignments: AssignmentSummary[] }>("/assignments"),
    role === "owner" || role === "admin" ? loadMembers() : Promise.resolve(),
  ]);
  state.assignments = res.assignments;
}

function assignmentsHtml(): string {
  const canManage = state.me?.user.role === "owner" || state.me?.user.role === "admin";
  const membersOptions = state.members.filter((m) => m.role === "employee" || m.role === "member" || m.role === "viewer").map((m) => `<option value="${esc(m.id)}">${esc(m.displayName ?? m.id)} (${esc(m.role)})</option>`).join("");
  const createForm = canManage ? `<div class="card">
    <div class="card-title">Новое поручение</div>
    <label class="field-label">Сотрудник</label>
    <select id="assignment-assignee" class="search">${membersOptions || `<option value="">Нет сотрудников - сначала пригласите</option>`}</select>
    <label class="field-label" style="margin-top:8px">Название</label>
    <input id="assignment-title" type="text" placeholder="Например: подготовить табель" />
    <label class="field-label" style="margin-top:8px">Инструкция</label>
    <textarea id="assignment-instructions" rows="3" placeholder="Что должен сделать сотрудник и в каких рамках"></textarea>
    <label class="field-label" style="margin-top:8px">Разрешённые инструменты (через запятую)</label>
    <input id="assignment-tools" type="text" placeholder="task_list, memory_search, calendar_list" />
    <button class="btn" style="margin-top:8px" data-action="assignment-create">Создать поручение</button>
  </div>` : "";
  const inviteButton = `<div class="card flat" style="margin-bottom:8px"><div class="row between"><div><b>Сотрудники</b><div class="tiny">Пригласите сотрудника отдельно от общих чатов - он получит личный чат с Гришей и только назначенные поручения.</div></div><button class="btn small" data-action="invite-employee">Пригласить</button></div>${state.shareInviteUrl ? `<div class="share-banner" style="margin:8px 0 0"><code>${esc(state.shareInviteUrl)}</code>${state.shareTelegramUrl ? `<a class="btn small sec" href="${esc(state.shareTelegramUrl)}" target="_blank" rel="noopener">Telegram</a>` : ""}<button class="btn small" data-action="copy-share">Копировать</button></div>` : ""}</div>`;
  const cards = state.assignments.map((a) => `<div class="card flat" style="margin-bottom:8px">
    <div class="row between"><b>${esc(a.title)}</b><span class="chip ${a.status === "done" ? "ok" : a.status === "paused" ? "warn" : ""}">${esc(a.status)}</span></div>
    <div class="tiny">Кому: ${esc(a.assigneeName ?? a.assigneeUserId)}</div>
    <div class="tiny" style="margin-top:6px">${esc(a.instructions)}</div>
    ${a.allowedTools.length ? `<div class="chips" style="margin-top:6px">${a.allowedTools.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}</div>` : `<div class="tiny" style="margin-top:6px">Инструменты не выданы</div>`}
    <div class="row-actions" style="margin-top:8px">
      <button class="btn small sec" data-action="assignment-events" data-id="${esc(a.id)}" data-title="${esc(a.title)}">Прогресс</button>
      ${canManage ? `<button class="btn small sec" data-action="assignment-status" data-id="${esc(a.id)}" data-status="${a.status === "active" ? "paused" : "active"}">${a.status === "active" ? "Пауза" : "Возобновить"}</button>
      <button class="btn small sec" data-action="assignment-status" data-id="${esc(a.id)}" data-status="done">Завершить</button>` : ""}
    </div>
  </div>`).join("");
  const events = state.assignmentEvents ? `<div class="card"><div class="card-title">Прогресс: ${esc(state.assignmentEventsTitle)}</div>${state.assignmentEvents.length ? state.assignmentEvents.map((e) => `<div class="kv-line"><span>${esc(e.type)}</span><span>${esc(fmtDate(e.createdAt))}</span></div>`).join("") : `<div class="tiny">Событий пока нет</div>`}</div>` : "";
  return `${canManage ? inviteButton + createForm : `<div class="card"><div class="card-title">Мои поручения</div><div class="tiny">Выполняйте назначенные задачи в личном чате с Гришей.</div></div>`}${events}${cards || `<div class="empty">Поручений пока нет</div>`}`;
}

function settingsHtml(): string {
  const user = state.me?.user;
  return `
    <div class="card">
      <div class="card-title">Профиль</div>
      <div class="kv-line"><span>Имя</span><span>${esc(user?.displayName || "—")}</span></div>
      <div class="kv-line"><span>Telegram ID</span><span>${esc(user?.telegramId || "—")}</span></div>
      <div class="kv-line"><span>Роль</span><span>${esc(user?.role || "—")}</span></div>
      <div class="kv-line"><span>Часовой пояс</span><span>${esc(user?.timezone || "Europe/Moscow")}</span></div>
      <div style="margin-top:8px"><label class="field-label">Имя</label><input id="profile-name" type="text" value="${esc(user?.displayName || "")}" /></div>
      <div style="margin-top:8px"><label class="field-label">Часовой пояс</label><input id="profile-tz" type="text" value="${esc(user?.timezone || "Europe/Moscow")}" /></div>
      <div style="margin-top:8px"><label class="field-label">Режим разрешений</label>
        <select id="perm-mode">
          <option value="default" ${state.permissionMode === "default" ? "selected" : ""}>Обычный — опасные действия спрашивать</option>
          <option value="auto_safe" ${state.permissionMode === "auto_safe" ? "selected" : ""}>Авто-безопасный — спрашивать только высокий риск</option>
          <option value="strict" ${state.permissionMode === "strict" ? "selected" : ""}>Строгий — спрашивать всё рискованное</option>
          <option value="readonly" ${state.permissionMode === "readonly" ? "selected" : ""}>Только чтение</option>
        </select>
      </div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="profile-save">Сохранить профиль</button>
        <button class="btn small sec" data-action="save-permission-mode">Сохранить режим</button>
      </div>
    </div>
    <div class="card">
      <div class="card-title">Расход токенов (экономный диалог)</div>
      ${state.usage ? `<div class="kv-line"><span>Сегодня</span><span>${state.usage.today.totalTokens} ток. (${state.usage.today.calls} вызовов)${state.dailyTokenBudget > 0 ? ` · остаток ${Math.max(0, state.dailyTokenBudget - state.usage.today.totalTokens)} из ${state.dailyTokenBudget}` : ""}</span></div>
      <div class="kv-line"><span>За месяц</span><span>${state.usage.month.totalTokens} ток. · $${state.usage.month.costUsd.toFixed(4)} <span class="tiny">(оценка по прайсу peak)</span></span></div>
      <div class="kv-line"><span>Сегодня: контекст/сводка/память/инструменты/кэш</span><span>${state.usage.breakdown.contextTokens}/${state.usage.breakdown.summaryTokens}/${state.usage.breakdown.memoryTokens}/${state.usage.breakdown.toolSchemaTokens}/${state.usage.breakdown.cacheHitTokens}</span></div>${state.usage.breakdownMonth ? `<div class="kv-line"><span>За месяц: контекст/сводка/память/инструменты/кэш</span><span>${state.usage.breakdownMonth.contextTokens}/${state.usage.breakdownMonth.summaryTokens}/${state.usage.breakdownMonth.memoryTokens}/${state.usage.breakdownMonth.toolSchemaTokens}/${state.usage.breakdownMonth.cacheHitTokens}</span></div>` : ""}` : `<div class="tiny">Нет данных расхода</div>`}
      ${user?.role === "owner" || user?.role === "admin" ? `<label class="field-label" style="margin-top:8px">Дневной лимит токенов (0 — без лимита)</label>
      <input id="daily-budget" type="number" min="0" step="1000" value="${esc(state.dailyTokenBudget || 0)}" />
      <div class="btn-row" style="margin-top:8px"><button class="btn small" data-action="save-budget">Сохранить лимит</button></div>` : `<div class="tiny" style="margin-top:8px">Дневной лимит задаётся администратором: ${esc(state.dailyTokenBudget || 0)} ток.</div>`}
    </div>
    <div class="card">
      <div class="card-title">Голос</div>
      <div class="kv-line"><span>Серверный TTS</span><span>${state.meta?.features.serverTts ? "доступен" : "не настроен"}</span></div>
      ${state.voiceSettings.voices.length > 0 ? `<div style="margin-top:8px"><label class="field-label">Голос</label><select id="tts-voice"><option value="">По умолчанию${state.voiceSettings.defaultVoice ? ` (${esc(state.voiceSettings.defaultVoice)})` : ""}</option>${state.voiceSettings.voices.map((voice) => `<option value="${esc(voice)}" ${state.voiceSettings.voice === voice ? "selected" : ""}>${esc(voice)}</option>`).join("")}</select></div>` : `<div class="tiny" style="margin-top:8px">Список голосов недоступен для текущего TTS-провайдера.</div>`}
      <div style="margin-top:8px"><label class="field-label">Скорость (0.5–2.0)</label><input id="tts-speed" type="number" min="0.5" max="2" step="0.1" value="${esc(state.voiceSettings.speed ?? 1)}" /></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="save-voice-settings">Сохранить голос</button>
      </div>
    </div>
    <div class="card">
      <div class="card-title">Уведомления</div>
      <div class="kv-line"><span>Web Push</span><span>${!state.meta?.features.push ? "не настроен на сервере" : state.pushSubscribed ? "подключён" : "не подключён"}</span></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small" data-action="push-enable" ${!state.meta?.features.push ? "disabled" : ""}>${state.pushSubscribed ? "Переподключить" : "Включить push"}</button>
        ${state.pushSubscribed ? `<button class="btn small sec" data-action="push-disable">Отключить</button>` : ""}
      </div>
      ${state.notifications.length ? `<div class="tiny" style="margin-top:8px">Последние уведомления</div>${state.notifications.slice(0, 5).map((n) => `<div class="kv-line"><span>${esc(n.payload.title)}</span><span>${esc(n.status)}</span></div>`).join("")}` : ""}
    </div>
    <div class="card">
      <div class="card-title">Приложение</div>
      <div class="kv-line"><span>Версия</span><span>${esc(state.meta?.version ?? "")}</span></div>
      <div class="kv-line"><span>PWA</span><span>установите через меню браузера «Добавить на экран Домой»</span></div>
      <div class="btn-row" style="margin-top:8px">
        <button class="btn small sec" data-action="toggle-theme">Сменить тему</button>
        <button class="btn small sec" data-action="logout">Выйти</button>
      </div>
    </div>
    <div class="card flat"><div class="tiny">Данные: ${esc(state.meta?.appBaseUrl || location.origin)} · сессия PWA</div></div>
  `;
}

function screenHtml(): string {
  if (state.error) {
    return `<div class="error-banner">${esc(state.error)} <button class="btn small sec" data-action="retry" style="margin-left:8px">Повторить</button></div>${screenBodyHtml()}`;
  }
  return screenBodyHtml();
}

function screenBodyHtml(): string {
  switch (state.screen) {
    case "chat": return threadTimelineHtml();
    case "rooms": return roomsHtml();
    case "tasks": return tasksHtml();
    case "memory": return memoryHtml();
    case "providers": return providersHtml();
    case "widgets": return widgetsHtml();
    case "approvals": return approvalsHtml();
    case "jobs": return jobsHtml();
    case "connectors": return connectorsHtml();
    case "environments": return environmentsHtml();
    case "skills": return skillsHtml();
    case "finance": return financeHtml();
    case "members": return membersHtml();
    case "assignments": return assignmentsHtml();
    case "search": return searchHtml();
  case "digest": return digestHtml();
  case "host": return hostHtml();
  case "devices": return devicesHtml();
    case "workflows": return workflowsHtml();
    case "traces": return tracesHtml();
    case "settings": return settingsHtml();
    case "more": return moreHtml();
  }
}

function render(): void {
  const app = document.getElementById("app");
  if (!app) return;
  if (!state.me) {
    app.innerHTML = loginHtml();
    return;
  }
  if (state.screen === "chat") {
    renderThread(app);
    return;
  }
  const nav = navButtonsHtml();
  app.innerHTML = `<div class="mini-shell app-shell">
    ${sidebarHtml()}
    <div class="app-main">
      <header class="topbar">
        <div class="title">${esc(screenTitle())}</div>
        ${deferredInstallPrompt ? `<button class="icon-btn" type="button" data-action="install-pwa" aria-label="Установить приложение" title="Установить приложение">⤓</button>` : ""}
        <button class="icon-btn" data-action="toggle-theme" aria-label="Тема">${state.theme === "dark" ? icon("sun") : icon("moon")}</button>
      </header>
      ${offlineBannerHtml()}
      <main class="content" id="content">
        ${state.booting ? `<div class="skeleton"></div><div class="skeleton short"></div>` : screenHtml()}
        ${state.toast ? `<div class="toast ${state.toast.kind === "error" ? "error" : ""}"><span>${esc(state.toast.text)}</span></div>` : ""}
      </main>
      <nav class="bottomnav">${nav}</nav>
    </div>
  </div>`;
  const input = document.getElementById("composer-input") as HTMLTextAreaElement | null;
  if (input && document.activeElement?.id !== "composer-input") input.value = state.composerText;
}

// ---------- events ----------
async function handleAction(action: string, el: HTMLElement): Promise<void> {
  try {
    switch (action) {
      case "install-pwa": {
        if (!deferredInstallPrompt) return;
        const prompt = deferredInstallPrompt;
        deferredInstallPrompt = null;
        await prompt.prompt();
        const choice = await prompt.userChoice;
        toast(choice?.outcome === "accepted" ? "Приложение устанавливается" : "Установка отложена");
        return;
      }
      case "onboarding-dismiss": {
        state.onboardingDismissed = true;
        localStorage.setItem("griha_secretary_onboarding_v1", "1");
        render();
        return;
      }
      case "toggle-theme": {
        state.theme = state.theme === "dark" ? "light" : "dark";
        localStorage.setItem("griha_secretary_theme", state.theme);
        document.body.classList.toggle("dark", state.theme === "dark");
        render();
        return;
      }
      case "nav": {
        const screen = el.dataset.screen as Screen | undefined;
        if (screen) await openScreen(screen);
        return;
      }
      case "job-create": {
        const kind = readValue("job-kind") || "digest";
        const prompt = readValue("job-prompt");
        await apiFetch("/jobs", { method: "POST", body: JSON.stringify({ kind, ...(kind === "subagent" ? { input: { prompt } } : {}) }) });
        toast("Задача поставлена");
        if (state.meta?.devLogin) kickDevWorker();
        await loadJobs();
        render();
        return;
      }
      case "job-refresh": {
        await loadJobs();
        render();
        return;
      }
      case "job-cancel": {
        const id = el.dataset.id;
        if (!id) return;
        await apiFetch(`/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
        toast("Отменено");
        await loadJobs();
        render();
        return;
      }
      case "device-pair-create": {
        const res = await apiFetch<{ code: string }>("/auth/pair/create", { method: "POST", body: "{}" });
        state.devicesPairCode = res.code;
        await loadDevices();
        render();
        return;
      }
      case "device-revoke": {
        const id = el.dataset.id;
        if (!id) return;
        await apiFetch(`/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
        await loadDevices();
        render();
        toast("Устройство отозвано");
        return;
      }
      case "workflow-cancel": {
        const id = el.dataset.id;
        if (!id) return;
        await apiFetch(`/workflows/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
        await loadHost();
        render();
        toast("Workflow отменён");
        return;
      }
      case "connector-connect": {
        const provider = el.dataset.provider ?? "";
        const res = await apiFetch<{ url: string }>(`/connectors/${encodeURIComponent(provider)}/connect`, { method: "POST", body: "{}" });
        window.location.href = res.url;
        return;
      }
      case "connector-disconnect": {
        const provider = el.dataset.provider ?? "";
        await apiFetch(`/connectors/${encodeURIComponent(provider)}/disconnect`, { method: "POST", body: "{}" });
        await loadConnectors();
        render();
        toast("Коннектор отключён");
        return;
      }
      case "connector-calendar": {
        const provider = el.dataset.provider ?? "";
        const res = await apiFetch<{ events: Array<{ title: string; start: string; end: string; location?: string }> }>(`/connectors/${encodeURIComponent(provider)}/calendar/events`);
        state.connectorResult = {
          title: "События календаря",
          lines: res.events.length ? res.events.map((event) => `${event.title} · ${event.start}${event.location ? ` · ${event.location}` : ""}`) : ["Событий нет"],
        };
        render();
        return;
      }
      case "connector-email": {
        const provider = el.dataset.provider ?? "";
        const res = await apiFetch<{ messages: Array<{ subject: string; from: string; date: string }> }>(`/connectors/${encodeURIComponent(provider)}/email/summary`);
        state.connectorResult = {
          title: "Последние письма",
          lines: res.messages.length ? res.messages.map((message) => `${message.subject} · ${message.from}`) : ["Писем нет"],
        };
        render();
        return;
      }
      case "environment-add": {
        const name = readValue("env-name");
        const baseUrl = readValue("env-url");
        const token = readValue("env-token");
        const modeCeiling = readValue("env-mode") || "standard";
        if (!name || !baseUrl || !token) {
          toast("Заполните название, URL и token", "error");
          return;
        }
        await apiFetch("/environments", { method: "POST", body: JSON.stringify({ name, baseUrl, token, modeCeiling }) });
        await loadEnvironments();
        render();
        toast("Окружение добавлено");
        return;
      }
      case "environment-revoke": {
        await apiFetch(`/environments/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
        await loadEnvironments();
        render();
        toast("Окружение отключено");
        return;
      }
      case "skill-delete": {
        await apiFetch(`/skills/${encodeURIComponent(el.dataset.name ?? "")}`, { method: "DELETE" });
        await loadSkills();
        render();
        toast("Скилл удалён");
        return;
      }
      case "skill-import-preview": {
        const repo = readValue("skill-import-repo");
        const skillPath = readValue("skill-import-path");
        const ref = readValue("skill-import-ref");
        const res = await apiFetch<{ plan: SkillImportPreview }>("/skills/import/preview", {
          method: "POST",
          body: JSON.stringify({ source: "github", repo, path: skillPath, ...(ref ? { ref } : {}) }),
        });
        state.skillImportPreview = res.plan;
        state.skillImportApprovalId = null;
        render();
        return;
      }
      case "skill-import-request": {
        const preview = state.skillImportPreview;
        if (!preview) return;
        const allowScripts = Boolean((document.getElementById("skill-import-allow-scripts") as HTMLInputElement | null)?.checked);
        const res = await apiFetch<{ approval: { id: string } }>("/skills/import/approvals", {
          method: "POST",
          body: JSON.stringify({ planId: preview.planId, planHash: preview.planHash, allowScripts }),
        });
        state.skillImportApprovalId = res.approval.id;
        render();
        toast("Approval создан — подтвердите в «Подтверждения»");
        return;
      }
      case "skill-import-apply": {
        const preview = state.skillImportPreview;
        if (!preview || !state.skillImportApprovalId) return;
        const allowScripts = Boolean((document.getElementById("skill-import-allow-scripts") as HTMLInputElement | null)?.checked);
        await apiFetch("/skills/import/apply", {
          method: "POST",
          body: JSON.stringify({ planId: preview.planId, planHash: preview.planHash, allowScripts, approvalId: state.skillImportApprovalId }),
        });
        state.skillImportPreview = null;
        state.skillImportApprovalId = null;
        await loadSkills();
        render();
        toast("Скилл импортирован");
        return;
      }
      case "skill-pack-apply": {
        if (!state.skillSpaceId) return;
        const packId = el.dataset.pack ?? "";
        const enabled = el.dataset.mode === "enable";
        const res = await apiFetch<{ pack: { id: string; skills: string[] } }>(`/skills/packs/${encodeURIComponent(packId)}/apply`, {
          method: "POST",
          body: JSON.stringify({ spaceId: state.skillSpaceId, enabled }),
        });
        await loadSkills();
        render();
        toast(`${enabled ? "Набор включён" : "Набор выключен"}: ${res.pack.skills.length} skills`);
        return;
      }
      case "toggle-space-skill": {
        if (!state.skillSpaceId) return;
        const name = el.dataset.name ?? "";
        const current = state.skills.find((skill) => skill.name === name);
        if (!current) return;
        const nextEnabled = current.spaceEnabled !== false;
        await apiFetch(`/skills/${encodeURIComponent(name)}/space`, {
          method: "PATCH",
          body: JSON.stringify({ spaceId: state.skillSpaceId, enabled: !nextEnabled }),
        });
        await loadSkills();
        render();
        toast(!nextEnabled ? "Skill включён для пространства" : "Skill выключен для пространства");
        return;
      }
      case "toggle-room-skill": {
        if (!state.skillRoomId) return;
        const name = el.dataset.name ?? "";
        const current = state.skills.find((skill) => skill.name === name);
        if (!current) return;
        const nextEnabled = current.roomEnabled !== false;
        await apiFetch(`/skills/${encodeURIComponent(name)}/room`, {
          method: "PATCH",
          body: JSON.stringify({ roomId: state.skillRoomId, enabled: !nextEnabled }),
        });
        await loadSkills();
        render();
        toast(!nextEnabled ? "Skill включён для комнаты" : "Skill выключен для комнаты");
        return;
      }
      case "toggle-skill": {
        const name = el.dataset.name ?? "";
        const current = state.skills.find((skill) => skill.name === name);
        if (!current) return;
        const res = await apiFetch<{ skill: { name: string; enabled: boolean } }>(`/skills/${encodeURIComponent(name)}`, {
          method: "PATCH",
          body: JSON.stringify({ enabled: !(current.enabled !== false) }),
        });
        const item = state.skills.find((skill) => skill.name === res.skill.name);
        if (item) item.enabled = res.skill.enabled;
        render();
        toast(res.skill.enabled ? "Скилл включён" : "Скилл выключен");
        return;
      }
      case "go-screen": {
        const screen = el.dataset.screen as Screen | undefined;
        if (screen) await openScreen(screen);
        return;
      }
      case "open-trace": {
        const id = el.dataset.id;
        if (!id) return;
        await loadTrace(id);
        render();
        return;
      }
      case "open-working-chat": {
        const id = el.dataset.id;
        if (!id) return;
        state.chatReturnScreen = "traces";
        const room = await apiFetch<{ room: RoomItem }>(`/rooms/${encodeURIComponent(id)}`).catch(() => null);
        if (room) {
          await openRoom(id);
        } else {
          state.activeRoomId = null;
          state.conversationId = id;
          await openScreen("chat");
        }
        return;
      }
      case "turn-feedback": {
        const turnId = el.dataset.turnId ?? "";
        const ratingRaw = Number(el.dataset.rating);
        const rating = ratingRaw === 1 ? 1 : ratingRaw === -1 ? -1 : 0;
        if (!turnId) return;
        const nextRating = state.turnFeedback[turnId] === rating ? 0 : rating;
        await apiFetch(`/chat/turns/${encodeURIComponent(turnId)}/feedback`, {
          method: "POST",
          body: JSON.stringify({ rating: nextRating }),
        });
        state.turnFeedback[turnId] = nextRating;
        render();
        toast(nextRating === 1 ? "Спасибо за оценку" : nextRating === -1 ? "Спасибо, разберёмся" : "Оценка снята");
        return;
      }
      case "retry": {
        state.error = null;
        await loadCurrent();
        render();
        return;
      }
      case "pair-claim": {
        const code = readValue("pair-code");
        if (!code) return;
        await apiFetch("/auth/pair/claim", { method: "POST", body: JSON.stringify({ code }) });
        await boot();
        return;
      }
      case "dev-login": {
        await apiFetch("/auth/dev-login", { method: "POST", body: "{}" });
        await boot();
        return;
      }
      case "pair-request": {
        const res = await apiFetch<{ code: string }>("/auth/pair/request", { method: "POST", body: "{}" });
        state.devPairCode = res.code;
        render();
        return;
      }
      case "approval-approve": {
        await apiFetch(`/approvals/${encodeURIComponent(el.dataset.id ?? "")}/decide`, { method: "POST", body: JSON.stringify({ decision: "approve" }) });
        await loadApprovals();
        render();
        toast("Подтверждено");
        return;
      }
      case "approval-reject": {
        await apiFetch(`/approvals/${encodeURIComponent(el.dataset.id ?? "")}/decide`, { method: "POST", body: JSON.stringify({ decision: "reject" }) });
        await loadApprovals();
        render();
        toast("Отклонено");
        return;
      }
      case "cycle-dialogue-mode": {
        const next: DialogueMode = state.dialogueMode === "auto" ? "chat" : state.dialogueMode === "chat" ? "agent" : "auto";
        state.dialogueMode = next;
        localStorage.setItem("griha_dialogue_mode", next);
        render();
        toast(next === "chat" ? "Режим: Диалог — короткие ответы, голос" : next === "agent" ? "Режим: Секретарь — инструменты" : "Режим: Авто — по запросу");
        return;
      }
      case "save-budget": {
        const budget = Number(readValue("daily-budget") || "0");
        const res = await apiFetch<{ dailyTokenBudget: number }>("/me", { method: "PATCH", body: JSON.stringify({ dailyTokenBudget: Number.isFinite(budget) ? budget : 0 }) });
        state.dailyTokenBudget = res.dailyTokenBudget;
        await loadUsage();
        render();
        toast("Лимит сохранён");
        return;
      }
      case "save-voice-settings": {
        const voice = readValue("tts-voice");
        const speedRaw = Number(readValue("tts-speed") || "1");
        const speed = Number.isFinite(speedRaw) ? Math.min(2, Math.max(0.5, speedRaw)) : 1;
        const res = await apiFetch<{ settings: { voice?: string; speed?: number } }>("/voice/settings", {
          method: "PATCH",
          body: JSON.stringify({ ...(voice ? { voice } : {}), speed }),
        });
        state.voiceSettings = { ...state.voiceSettings, ...res.settings };
        render();
        toast("Голос сохранён");
        return;
      }
      case "save-permission-mode": {
        const mode = readValue("perm-mode") || "default";
        const res = await apiFetch<{ permissionMode: PermissionMode }>("/me", { method: "PATCH", body: JSON.stringify({ permissionMode: mode }) });
        state.permissionMode = res.permissionMode;
        render();
        toast("Режим сохранён");
        return;
      }
      case "send-message": {
        await sendMessage();
        return;
      }
      case "cancel-turn": {
        await cancelTurn();
        return;
      }
      case "open-search": {
        await openScreen("search");
        return;
      }
      case "search-run": {
        state.searchQuery = readValue("search-input");
        await loadSearch();
        render();
        return;
      }
      case "search-open": {
        const kind = el.dataset.kind ?? "";
        const id = el.dataset.id ?? "";
        if (kind === "conversation" || kind === "message") {
          state.conversationId = id;
          await openScreen("chat");
        } else if (kind === "task") {
          await openScreen("tasks");
        } else if (kind === "memory") {
          await openScreen("memory");
        } else if (kind === "widget") {
          await openScreen("widgets");
        }
        return;
      }
      case "digest-refresh": {
        await loadDigest();
        render();
        return;
      }
      case "chat-menu": {
        state.chatMenuOpen = !state.chatMenuOpen;
        render();
        return;
      }
      case "rename-chat": {
        if (!state.conversationId) return;
        const title = window.prompt("Название чата", activeConversation()?.title ?? "");
        if (!title || !title.trim()) return;
        const res = await apiFetch<{ conversation: Conversation }>(`/chat/${encodeURIComponent(state.conversationId)}/settings`, { method: "PATCH", body: JSON.stringify({ title: title.trim().slice(0, 120) }) });
        const idx = state.conversations.findIndex((item) => item.id === res.conversation.id);
        if (idx >= 0) state.conversations[idx] = res.conversation;
        state.chatMenuOpen = false;
        render();
        toast("Чат переименован");
        return;
      }
      case "toggle-pin-chat": {
        if (!state.conversationId) return;
        const current = activeConversation();
        const res = await apiFetch<{ conversation: Conversation }>(`/chat/${encodeURIComponent(state.conversationId)}/settings`, { method: "PATCH", body: JSON.stringify({ pinned: !current?.pinned }) });
        const idx = state.conversations.findIndex((item) => item.id === res.conversation.id);
        if (idx >= 0) state.conversations[idx] = res.conversation;
        state.conversations.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        state.chatMenuOpen = false;
        render();
        toast(res.conversation.pinned ? "Чат закреплён" : "Чат откреплён");
        return;
      }
      case "archive-chat": {
        if (!state.conversationId) return;
        if (!window.confirm("Архивировать этот чат?")) return;
        const id = state.conversationId;
        await apiFetch(`/chat/${encodeURIComponent(id)}`, { method: "DELETE" });
        state.conversations = state.conversations.filter((item) => item.id !== id);
        state.conversationId = state.conversations[0]?.id ?? null;
        state.messages = [];
        state.chatMenuOpen = false;
        render();
        toast("Чат архивирован");
        return;
      }
      case "finance-refresh": {
        await loadFinance();
        render();
        return;
      }
      case "finance-add-expense": {
        const date = (document.getElementById("fin-date") as HTMLInputElement | null)?.value ?? "";
        const vendor = (document.getElementById("fin-vendor") as HTMLInputElement | null)?.value.trim() ?? "";
        const amount = Number((document.getElementById("fin-amount") as HTMLInputElement | null)?.value ?? "");
        const currency = (document.getElementById("fin-currency") as HTMLInputElement | null)?.value.trim() || "RUB";
        const category = (document.getElementById("fin-category") as HTMLInputElement | null)?.value.trim();
        if (!vendor || !Number.isFinite(amount) || amount <= 0) {
          toast("Укажите поставщика и положительную сумму", "error");
          return;
        }
        await apiFetch("/finance/expenses", { method: "POST", body: JSON.stringify({ date, vendor, amount, currency, ...(category ? { category } : {}) }) });
        await loadFinance();
        render();
        toast("Расход записан");
        return;
      }
      case "slash-help": {
        state.slashHelp = !state.slashHelp;
        render();
        return;
      }
      case "slash-insert": {
        setComposerText(el.dataset.text ?? "/");
        state.slashHelp = false;
        render();
        focusComposer();
        return;
      }
      case "regenerate": {
        const messageId = el.dataset.id ?? "";
        if (!state.conversationId || !messageId) return;
        const res = await apiFetch<{ turnId: string }>(`/chat/${encodeURIComponent(state.conversationId)}/messages/${encodeURIComponent(messageId)}/regenerate`, { method: "POST", body: JSON.stringify({ dialogueMode: state.dialogueMode }) });
        state.messages = state.messages.filter((item) => item.id !== messageId);
        state.sending = true;
        state.turnId = res.turnId;
        state.streamingText = "";
        state.activity = null;
        state.chatPinnedToBottom = true;
        render();
        scrollThreadToBottom(false);
        if (state.meta?.devLogin) kickDevWorker();
        subscribeTurn(res.turnId);
        return;
      }
      case "chat-back": {
        if (state.activeRoomId) {
          state.activeRoomId = null;
          state.activeRoom = null;
          state.roomAccess = null;
          state.roomMessages = [];
          state.roomMembers = [];
          state.conversationEvents?.close();
          state.conversationEvents = null;
          await openScreen("rooms");
          return;
        }
        if (activeConversation()?.roomKey) {
          await openScreen("rooms");
          return;
        }
        await openScreen(state.chatReturnScreen || "more");
        return;
      }
      case "open-room": {
        const id = el.dataset.id;
        if (!id) return;
        state.chatReturnScreen = "rooms";
        await openRoom(id);
        return;
      }
      case "load-older-room": {
        await loadOlderRoomMessages();
        return;
      }
      case "create-room": {
        const title = readValue("room-title").trim();
        if (!title) {
          toast("Укажите название комнаты", "error");
          return;
        }
        if (!state.activeSpaceId) {
          toast("Сначала создайте пространство", "error");
          return;
        }
        const icon = readValue("room-icon").trim() || "💬";
        const description = readValue("room-description").trim();
        const visibility = (document.getElementById("room-visibility") as HTMLSelectElement | null)?.value || "members";
        const postingMode = (document.getElementById("room-posting") as HTMLSelectElement | null)?.value || "all_members";
        const aiMode = (document.getElementById("room-ai") as HTMLSelectElement | null)?.value || "mention_only";
        await createRoom({ title, icon, ...(description ? { description } : {}), visibility, postingMode, aiMode });
        toast("Комната создана");
        return;
      }
      case "create-direct": {
        const userId = (document.getElementById("direct-user") as HTMLSelectElement | null)?.value ?? "";
        if (!userId) return;
        await openDirectRoom(userId);
        return;
      }
      case "create-space": {
        const name = readValue("space-name").trim();
        if (!name) {
          toast("Укажите название пространства", "error");
          return;
        }
        const icon = readValue("space-icon").trim() || "🏠";
        const kind = (document.getElementById("space-kind") as HTMLSelectElement | null)?.value || "other";
        const withDefaultRooms = Boolean((document.getElementById("space-default-rooms") as HTMLInputElement | null)?.checked);
        await createSpace({ name, kind, icon, withDefaultRooms });
        toast("Пространство создано");
        return;
      }
      case "create-room-templates": {
        if (!state.activeSpaceId) return;
        await apiFetch(`/spaces/${encodeURIComponent(state.activeSpaceId)}/room-templates`, { method: "POST", body: JSON.stringify({ template: "business" }) });
        await loadRooms();
        render();
        toast("Базовые комнаты добавлены");
        return;
      }
      case "room-members": {
        if (!state.activeRoomId) return;
        const activeSpaceId = state.activeRoom?.spaceId;
        const [membersRes, spaceRes] = await Promise.all([
          apiFetch<{ members: RoomMemberItem[] }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/members`),
          activeSpaceId
            ? apiFetch<{ members: SpaceMemberItem[] }>(`/spaces/${encodeURIComponent(activeSpaceId)}/members`).catch(() => null)
            : Promise.resolve(null),
        ]);
        state.roomMembers = membersRes.members;
        if (spaceRes) state.spaceMembers = spaceRes.members;
        state.roomPanel = "members";
        render();
        return;
      }
      case "room-invite": {
        if (!state.activeRoomId) return;
        const invitesRes = await apiFetch<{ invites: RoomInviteItem[] }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/invites`);
        state.roomInvites = invitesRes.invites;
        state.roomPanel = "invite";
        render();
        return;
      }
      case "room-telegram": {
        if (!state.activeRoomId) return;
        const telegramRes = await apiFetch<RoomTelegramState>(`/rooms/${encodeURIComponent(state.activeRoomId)}/telegram`);
        state.roomTelegram = telegramRes;
        state.roomPanel = "telegram";
        render();
        return;
      }
      case "room-telegram-save": {
        if (!state.activeRoomId) return;
        const chatId = readValue("room-telegram-chat").trim();
        const mode = (document.getElementById("room-telegram-mode") as HTMLSelectElement | null)?.value ?? "inbound";
        if (!chatId) {
          toast("Укажите Telegram chat", "error");
          return;
        }
        const res = await apiFetch<{ binding: RoomTelegramBindingItem }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/telegram`, {
          method: "PATCH",
          body: JSON.stringify({ chatId, mode }),
        });
        state.roomTelegram = { enabled: true, binding: res.binding };
        render();
        toast("Telegram-чат привязан");
        return;
      }
      case "room-telegram-unbind": {
        if (!state.activeRoomId) return;
        await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/telegram`, { method: "DELETE" });
        state.roomTelegram = { enabled: true, binding: null };
        render();
        toast("Telegram-чат отвязан");
        return;
      }
      case "room-panel-close": {
        state.roomPanel = null;
        render();
        return;
      }
      case "room-member-add": {
        if (!state.activeRoomId) return;
        const userId = (document.getElementById("room-member-select") as HTMLSelectElement | null)?.value ?? "";
        const role = (document.getElementById("room-member-role") as HTMLSelectElement | null)?.value ?? "editor";
        if (!userId) return;
        await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/members`, { method: "POST", body: JSON.stringify({ userId, role }) });
        const membersRes = await apiFetch<{ members: RoomMemberItem[] }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/members`);
        state.roomMembers = membersRes.members;
        render();
        toast("Участник добавлен");
        return;
      }
      case "room-member-remove": {
        if (!state.activeRoomId) return;
        const userId = el.dataset.id ?? "";
        if (!userId) return;
        await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
        state.roomMembers = state.roomMembers.filter((member) => member.userId !== userId);
        render();
        toast("Участник удалён");
        return;
      }
      case "room-invite-create": {
        if (!state.activeRoomId) return;
        const role = (document.getElementById("room-invite-role") as HTMLSelectElement | null)?.value ?? "editor";
        const maxUses = Number((document.getElementById("room-invite-max") as HTMLInputElement | null)?.value ?? "1") || 1;
        const res = await apiFetch<{ invite: RoomInviteItem; url: string; token: string }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/invites`, { method: "POST", body: JSON.stringify({ role, maxUses }) });
        state.roomInvites.unshift({ ...res.invite, url: res.url, token: res.token });
        state.shareInviteUrl = `${location.origin}${res.url}`;
        render();
        toast("Ссылка-приглашение создана");
        return;
      }
      case "room-invite-revoke": {
        if (!state.activeRoomId) return;
        const inviteId = el.dataset.id ?? "";
        if (!inviteId) return;
        await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" });
        state.roomInvites = state.roomInvites.map((invite) => invite.id === inviteId ? { ...invite, revokedAt: new Date().toISOString() } : invite);
        render();
        return;
      }
      case "open-thread": {
        const id = el.dataset.id;
        if (!id) return;
        await loadRoomThread(id);
        const root = state.roomThread?.root;
        if (root) {
          state.replyTo = { id: root.id, preview: root.content.slice(0, 80) };
          render();
          focusComposer();
        }
        return;
      }
      case "close-thread": {
        state.roomThread = null;
        if (state.replyTo) state.replyTo = null;
        render();
        return;
      }
      case "scroll-bottom": {
        state.chatPinnedToBottom = true;
        scrollThreadToBottom(true);
        updateThreadScrollButton();
        return;
      }
      case "suggest": {
        setComposerText(el.dataset.text ?? "");
        return;
      }
      case "reply": {
        const idx = Number(el.dataset.index ?? "-1");
        const msg = state.messages[idx];
        if (!msg) return;
        if (!activeConversation()?.roomKey && msg.role !== "user") return;
        state.replyTo = { id: msg.id, preview: msg.content.slice(0, 80) };
        if (activeConversation()?.roomKey) {
          if (!state.roomThread || state.roomThread.rootId !== msg.id) {
            try { await loadRoomThread(msg.id); } catch { /* ignore */ }
          }
        }
        render();
        focusComposer();
        return;
      }
      case "cancel-reply": {
        state.replyTo = null;
        render();
        focusComposer();
        return;
      }
      case "copy": {
        const idx = Number(el.dataset.index ?? "-1");
        const msg = state.messages[idx];
        if (!msg) return;
        try {
          await navigator.clipboard.writeText(msg.content);
          toast("Скопировано");
        } catch {
          toast("Не удалось скопировать", "error");
        }
        return;
      }
      case "attach": {
        const input = document.getElementById("attachment-input") as HTMLInputElement | null;
        input?.click();
        return;
      }
      case "remove-attachment": {
        const id = el.dataset.id ?? "";
        state.pendingAttachments = state.pendingAttachments.filter((item) => item.id !== id);
        render();
        return;
      }
      case "new-chat": {
        newChat();
        return;
      }
      case "new-shared-chat": {
        const res = await apiFetch<{ conversation: Conversation }>("/chat", { method: "POST", body: JSON.stringify({ title: "Общий чат", kind: "group", aiMode: "mention_only", proactiveReminders: true }) });
        state.conversations.unshift(res.conversation);
        state.conversationId = res.conversation.id;
        await openScreen("chat");
        return;
      }
      case "cycle-chat-ai-mode": {
        if (!state.conversationId) return;
        const current = activeConversation();
        if (!current || current.kind !== "group") return;
        const next = current.aiMode === "mention_only" ? "always" : current.aiMode === "always" ? "silent" : "mention_only";
        try {
          const res = await apiFetch<{ conversation: Conversation }>(`/chat/${encodeURIComponent(state.conversationId)}/settings`, { method: "PATCH", body: JSON.stringify({ aiMode: next }) });
          const idx = state.conversations.findIndex((c) => c.id === res.conversation.id);
          if (idx >= 0) state.conversations[idx] = res.conversation;
          toast(next === "always" ? "Гриша отвечает на всё" : next === "silent" ? "Гриша выключен" : "Гриша отвечает по имени");
          render();
        } catch (error) {
          handleError(error);
        }
        return;
      }
      case "call-grisha": {
        const current = state.composerText.trim();
        setComposerText(current ? `Гриша, ${current}` : "Гриша, ");
        const input = document.getElementById("composer-input") as HTMLTextAreaElement | null;
        input?.focus();
        return;
      }
      case "share-chat": {
        if (!state.conversationId) return;
        const res = await apiFetch<{ invite: { code: string } }>("/invites", { method: "POST", body: JSON.stringify({ conversationId: state.conversationId, role: "member", conversationRole: "editor", ttlHours: 24 }) });
        state.shareInviteUrl = `${location.origin}/app/?invite=${res.invite.code}`;
        state.shareTelegramUrl = state.meta?.botUsername ? `https://t.me/${state.meta.botUsername}?start=inv_${res.invite.code}` : null;
        try { await navigator.clipboard.writeText(state.shareInviteUrl); toast("Ссылка-приглашение скопирована"); } catch { toast("Ссылка готова"); }
        render();
        return;
      }
      case "copy-share": {
        if (!state.shareInviteUrl) return;
        try { await navigator.clipboard.writeText(state.shareInviteUrl); toast("Ссылка скопирована"); } catch { toast("Не удалось скопировать", "error"); }
        return;
      }
      case "dismiss-share": {
        state.shareInviteUrl = null;
        state.shareTelegramUrl = null;
        render();
        return;
      }
      case "member-save": {
        const id = el.dataset.id ?? "";
        const select = document.getElementById(`member-role-${id}`) as HTMLSelectElement | null;
        if (!id || !select) return;
        const budgetInput = document.getElementById(`member-budget-${id}`) as HTMLInputElement | null;
        const budget = budgetInput ? Number(budgetInput.value) : Number.NaN;
        await apiFetch(`/members/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ role: select.value, ...(Number.isFinite(budget) && budget >= 0 ? { dailyTokenBudget: Math.floor(budget) } : {}) }),
        });
        await loadMembers();
        render();
        toast("Права обновлены");
        return;
      }
      case "invite-employee": {
        const res = await apiFetch<{ invite: { code: string } }>("/invites", { method: "POST", body: JSON.stringify({ role: "employee", ttlHours: 168 }) });
        state.shareInviteUrl = `${location.origin}/app/?invite=${res.invite.code}`;
        state.shareTelegramUrl = state.meta?.botUsername ? `https://t.me/${state.meta.botUsername}?start=inv_${res.invite.code}` : null;
        try { await navigator.clipboard.writeText(state.shareInviteUrl); toast("Приглашение сотруднику скопировано"); } catch { toast("Приглашение готово"); }
        render();
        return;
      }
      case "assignment-create": {
        const assignee = (document.getElementById("assignment-assignee") as HTMLSelectElement | null)?.value ?? "";
        const title = (document.getElementById("assignment-title") as HTMLInputElement | null)?.value.trim() ?? "";
        const instructions = (document.getElementById("assignment-instructions") as HTMLTextAreaElement | null)?.value.trim() ?? "";
        const toolsRaw = (document.getElementById("assignment-tools") as HTMLInputElement | null)?.value ?? "";
        if (!assignee || !title || !instructions) { toast("Заполните сотрудника, название и инструкцию", "error"); return; }
        const allowedTools = toolsRaw.split(",").map((s) => s.trim()).filter(Boolean);
        await apiFetch("/assignments", { method: "POST", body: JSON.stringify({ assigneeUserId: assignee, title, instructions, allowedTools }) });
        await loadAssignments();
        render();
        toast("Поручение создано");
        return;
      }
      case "assignment-status": {
        const id = el.dataset.id ?? "";
        const status = el.dataset.status ?? "active";
        await apiFetch(`/assignments/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
        await loadAssignments();
        render();
        toast("Статус обновлён");
        return;
      }
      case "assignment-events": {
        const id = el.dataset.id ?? "";
        const res = await apiFetch<{ events: AssignmentEvent[] }>(`/assignments/${encodeURIComponent(id)}/events`);
        state.assignmentEvents = res.events;
        state.assignmentEventsTitle = el.dataset.title ?? "";
        render();
        return;
      }
      case "claim-invite": {
        const nameInput = document.getElementById("invite-name") as HTMLInputElement | null;
        await apiFetch("/auth/invite/claim", { method: "POST", body: JSON.stringify({ code: state.inviteCode, displayName: nameInput?.value.trim() || "User" }) });
        state.inviteCode = "";
        await boot();
        return;
      }
      case "toggle-voice": {
        toggleVoice();
        return;
      }
      case "toggle-continuous": {
        toggleContinuousVoice();
        return;
      }
      case "toggle-live": {
        toggleLiveVoice();
        return;
      }
      case "clear-microphone-error": {
        state.microphoneError = null;
        render();
        return;
      }
      case "speak": {
        const idx = Number(el.dataset.index ?? "-1");
        const msg = state.messages[idx];
        if (msg) speak(msg.content);
        return;
      }
      case "task-done": {
        await apiFetch(`/tasks/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
        await loadTasks();
        render();
        return;
      }
      case "task-delete": {
        await apiFetch(`/tasks/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
        await loadTasks();
        render();
        return;
      }
      case "create-task": {
        await createTask();
        return;
      }
      case "create-reminder": {
        await createReminder();
        return;
      }
      case "reminder-snooze": {
        await apiFetch(`/reminders/${encodeURIComponent(el.dataset.id ?? "")}/snooze`, { method: "POST", body: JSON.stringify({ minutes: 15 }) });
        await loadTasks();
        render();
        return;
      }
      case "reminder-delete": {
        await apiFetch(`/reminders/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
        await loadTasks();
        render();
        return;
      }
      case "memory-add": {
        await addMemory();
        return;
      }
      case "memory-source": {
        const id = el.dataset.id ?? "";
        const res = await apiFetch<{
          ok: boolean;
          source: { conversationId: string; messageId?: string; title?: string; channel?: string } | null;
        }>(`/memory/${encodeURIComponent(id)}/source`);
        if (!res.source) {
          toast("Исходное сообщение недоступно", "error");
          return;
        }
        state.conversationId = res.source.conversationId;
        state.chatPinnedToBottom = false;
        await openScreen("chat");
        if (res.source.messageId) {
          const target = document.getElementById(`msg-${res.source.messageId}`);
          if (target) {
            target.scrollIntoView({ behavior: "smooth", block: "center" });
            target.style.outline = "2px solid var(--primary)";
            window.setTimeout(() => {
              target.style.outline = "";
            }, 2500);
          }
        }
        return;
      }
      case "memory-delete": {
        await apiFetch(`/memory/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
        await loadMemory();
        render();
        return;
      }
      case "memory-search": {
        state.memoryQuery = readValue("memory-query");
        await loadMemory();
        render();
        return;
      }
      case "provider-create": {
        await createProvider();
        return;
      }
      case "provider-test": {
        const id = el.dataset.id ?? "";
        const res = await apiFetch<{ ok: boolean; message?: string }>(`/providers/${encodeURIComponent(id)}/test`, { method: "POST" });
        toast(res.ok ? "Подключение работает" : `Ошибка: ${res.message ?? "test_failed"}`, res.ok ? "ok" : "error");
        return;
      }
      case "provider-activate": {
        await apiFetch(`/providers/${encodeURIComponent(el.dataset.id ?? "")}/activate`, { method: "POST" });
        await loadProviders();
        render();
        return;
      }
      case "provider-delete": {
        await apiFetch(`/providers/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
        await loadProviders();
        render();
        return;
      }
      case "widget-create": {
        const title = readValue("widget-title");
        if (!title) return;
        await apiFetch("/widgets", { method: "POST", body: JSON.stringify({ title }) });
        await loadWidgets();
        render();
        toast("Виджет создан");
        return;
      }
      case "widget-open": {
        await openWidget(el.dataset.id ?? "");
        return;
      }
      case "widget-close": {
        state.widgetDoc = null;
        render();
        return;
      }
      case "widget-delete": {
        await apiFetch(`/widgets/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
        if (state.widgetDoc?.id === el.dataset.id) state.widgetDoc = null;
        await loadWidgets();
        render();
        return;
      }
      case "profile-save": {
        const displayName = readValue("profile-name");
        const timezone = readValue("profile-tz");
        const res = await apiFetch<{ user: AppUser }>("/me", { method: "PATCH", body: JSON.stringify({ displayName, timezone }) });
        if (state.me) state.me = { ...state.me, user: res.user };
        render();
        toast("Профиль сохранён");
        return;
      }
      case "push-enable": {
        await enablePush();
        return;
      }
      case "push-disable": {
        await disablePush();
        return;
      }
      case "logout": {
        await apiFetch("/auth/logout", { method: "POST", body: "{}" });
        state.me = null;
        render();
        return;
      }
      default:
        return;
    }
  } catch (error) {
    handleError(error);
  }
}

function handleChange(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
  if (el instanceof HTMLInputElement && el.id === "attachment-input") {
    void uploadAttachmentFiles(el.files);
    el.value = "";
    return;
  }
  const kind = el.dataset.change;
  if (kind === "select-space" && el instanceof HTMLSelectElement) {
    if (el.value) void selectSpace(el.value).catch(handleError);
    return;
  }
  if (kind === "skill-space" && el instanceof HTMLSelectElement) {
    state.skillSpaceId = el.value || null;
    state.skillRoomId = null;
    state.skillRooms = [];
    void loadSkills()
      .then(() => render())
      .catch(handleError);
    return;
  }
  if (kind === "skill-room" && el instanceof HTMLSelectElement) {
    state.skillRoomId = el.value || null;
    void loadSkills()
      .then(() => render())
      .catch(handleError);
    return;
  }
  if (kind === "select-conversation" && el instanceof HTMLSelectElement) {
    const id = el.value;
    if (id) {
      state.activeRoomId = null;
      state.activeRoom = null;
      state.roomAccess = null;
      state.conversationId = id;
      state.chatPinnedToBottom = true;
      state.roomThread = null;
      state.replyTo = null;
      subscribeConversation(id);
      void loadMessages()
        .then(() => {
          render();
          scrollThreadToBottom(false);
        })
        .catch(handleError);
    } else {
      newChat();
    }
  }
}

function handleInput(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
  const kind = el.dataset.input;
  if (kind === "composer") {
    state.composerText = el.value;
    if (el instanceof HTMLTextAreaElement) autoGrowComposer(el);
    updateComposerControlsDOM();
  } else if (kind === "memory-query") {
    state.memoryQuery = el.value;
  } else if (kind === "search-query") {
    state.searchQuery = el.value;
  }
}

function handleKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.id === "composer-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void sendMessage();
  }
  if (target?.id === "memory-query" && event.key === "Enter") {
    event.preventDefault();
    state.memoryQuery = (target as HTMLTextAreaElement).value;
    void loadMemory().then(render).catch(handleError);
  }
  if (target?.id === "search-input" && event.key === "Enter") {
    event.preventDefault();
    state.searchQuery = (target as HTMLInputElement).value;
    void loadSearch().then(render).catch(handleError);
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    void openScreen("search").then(() => {
      const input = document.getElementById("search-input") as HTMLInputElement | null;
      input?.focus();
    });
  }
  if (event.key === "Escape" && (state.chatMenuOpen || state.slashHelp)) {
    state.chatMenuOpen = false;
    state.slashHelp = false;
    render();
  }
}

document.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (!action) return;
  event.preventDefault();
  void handleAction(action, target);
});
document.addEventListener("change", (event) => {
  const el = event.target;
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) handleChange(el);
});
document.addEventListener("input", (event) => {
  const el = event.target;
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) handleInput(el);
});
document.addEventListener("keydown", handleKeydown);
document.addEventListener("submit", (event) => {
  const form = event.target;
  if (form instanceof HTMLFormElement && form.dataset.form === "composer") {
    event.preventDefault();
    void sendMessage();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && state.recording) toggleVoice();
});

window.addEventListener("offline", () => {
  state.online = false;
  render();
});
window.addEventListener("online", () => {
  state.online = true;
  render();
});
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event as InstallPromptEvent;
  render();
});
window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  toast("Приложение установлено");
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      /* SW unsupported/offline */
    });
  });
}

function initViewport(): void {
  const vv = window.visualViewport;
  const sync = () => {
    const height = vv ? vv.height : window.innerHeight;
    const offsetTop = vv ? vv.offsetTop : 0;
    document.documentElement.style.setProperty("--app-height", `${Math.max(320, Math.round(height))}px`);
    document.documentElement.style.setProperty("--app-offset-top", `${Math.max(0, Math.round(offsetTop))}px`);
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    if (state.screen === "chat" && state.chatPinnedToBottom) {
      requestAnimationFrame(() => scrollThreadToBottom(false));
    }
  };
  if (vv) {
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
  }
  window.addEventListener("resize", sync);
  window.addEventListener("orientationchange", sync);
  document.addEventListener("focusin", () => {
    requestAnimationFrame(sync);
    window.setTimeout(sync, 120);
    window.setTimeout(sync, 320);
  });
  document.addEventListener("focusout", () => {
    window.setTimeout(sync, 120);
  });
  sync();
}

initViewport();
void boot();
