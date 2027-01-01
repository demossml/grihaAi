/**
 * Гриша-Секретарь PWA (vanilla TypeScript + shadcn-style CSS).
 * Chat, voice input, tasks/reminders, memory, BYOK providers, widgets, settings.
 */
import type { ConversationSnapshot, GrihaSyncClient, JoinEvent, SyncTransport } from "@griha/client-runtime";
import { esc, icon, setInnerHtml } from "./lib/html.js";
import type {
  AppNotification,
  AppState,
  AppUser,
  ApprovalItem,
  AssistantStyle,
  AssignmentSummary,
  AttachmentMeta,
  BackgroundJob,
  ChatMessage,
  ConnectorSummary,
  Conversation,
  DigestData,
  EnvironmentSummary,
  FinanceCurrencySummary,
  FinanceExpenseItem,
  FinanceInvoiceItem,
  McpToolSummary,
  MemberSummary,
  MemoryItem,
  MetaInfo,
  PeopleCandidate,
  PeopleData,
  PermissionMode,
  ProviderPublic,
  ReminderItem,
  RoomItem,
  RoomMemberItem,
  Screen,
  SearchGroups,
  SearchResults,
  SkillPack,
  SkillSummary,
  SpaceItem,
  SpaceMemberItem,
  TaskItem,
  Toast,
  UsageSummary,
  WidgetDetail,
  WidgetSummary,
  WorkingChatSummary,
  WorkingTrace,
} from "./types.js";
import {
  base64ToBytes,
  bytesToBase64,
  createImageThumbnail,
  formatVoiceDuration,
  makeIdempotencyKey,
  microphoneErrorMessage,
  parseQuickReminder,
  preferredAudioMime,
} from "./lib/helpers.js";
import { readOutbox, setOutboxUser, writeOutbox } from "./pwa/outbox.js";
import { encodeLiveAudioFrame } from "./voice/frames.js";
import { LivePlayback } from "./voice/playback.js";
import { NoteRecorder, noteRecorderErrorMessage, type NoteDraft } from "./media/note-recorder.js";
import { state } from "./state.js";
import { draftKey, readDraft, setDraftsUser, writeDraft } from "./pwa/drafts.js";
import { handleAdminAction } from "./events/admin.js";
import { handleControlAction } from "./events/control.js";
import { handlePeopleAction } from "./events/people.js";
import { handleRoomsAction } from "./events/rooms.js";
import { handleWorkspaceAction } from "./events/workspace.js";
import { handleChangeElement, handleInputElement, handleKeydownEvent } from "./events/input.js";
import { tracesScreenHtml } from "./screens/traces.js";
import { calendarScreenHtml } from "./screens/calendar.js";
import { filterRooms, roomsListHtml } from "./screens/rooms.js";
import { EMPTY_CALENDAR_SOURCES, calendarSourcesHtml, parseCalendarSources } from "./ui/calendar-sources.js";
import { calendarDetailHtml, calendarEventModalHtml, emptyEventForm } from "./ui/calendar-event.js";
import { inspectorHtml as inspectorViewHtml } from "./ui/inspector.js";
import { roomPanelHtml } from "./ui/room-panel.js";
import { confirmDialogHtml } from "./ui/confirm-dialog.js";
import { taskDetailHtml } from "./ui/task-detail.js";
import { shiftDate } from "./ui/calendar-view.js";
import { shellClasses } from "./ui/shell.js";
import { chatRowsHtml, chatsColumnHtml } from "./ui/chats-column.js";
import { buildChatListEntries } from "./lib/chat-list.js";
import { agendaHtml, calendarDockHtml, chatListHtml, formatTime, mobileNavHtml, newMessagesPillHtml, type CalendarDayView, type CalendarItemView, type ChatListEntry } from "./ui/calendar-view.js";
import { calendarStats } from "./ui/calendar-stats.js";
import { appHeightPx, isKeyboardOpen, mobileNavVisibility } from "./ui/mobile-nav-state.js";
import { caldockPopReducer } from "./ui/caldock-pop.js";
import { calendarRangeFor, parseAppLink, resolveChatOpen } from "./lib/app-links.js";
import { skillsScreenHtml } from "./screens/skills.js";
import { tasksScreenHtml } from "./screens/tasks.js";
import { financeScreenHtml } from "./screens/finance.js";
import { hostScreenHtml, workflowsScreenHtml } from "./screens/host.js";
import { moreScreenHtml } from "./screens/more.js";
import { designGalleryScreenHtml } from "./screens/design.js";
import { inboxScreenHtml } from "./screens/inbox.js";
import { memoryScreenHtml } from "./screens/memory.js";
import { approvalsScreenHtml, devicesScreenHtml, jobsScreenHtml } from "./screens/ops.js";
import { actionCenterScreenHtml, artifactPreviewHtml } from "./screens/action-center.js";
import { runDetailScreenHtml } from "./screens/run-detail.js";
import { artifactsScreenHtml } from "./screens/artifacts.js";
import { ActionCenterClient } from "./lib/run-stream.js";
import { digestScreenHtml, searchScreenHtml } from "./screens/search.js";
import { providersScreenHtml, widgetsScreenHtml } from "./screens/providers.js";
import { connectorsScreenHtml, environmentsScreenHtml } from "./screens/connectors.js";
import { assignmentsScreenHtml, membersScreenHtml } from "./screens/members.js";
import { settingsScreenHtml, type SettingsModel } from "./screens/settings.js";
import { roomsScreenHtml } from "./screens/rooms.js";
import { chatBulkModalHtml, intentsModalHtml, type ChatBulkModalModel, type IntentsModalModel } from "./screens/panels.js";
import type { PeopleScreenModel } from "./screens/people.js";
import type { CliSkillExecutionItem, CliSkillItem } from "./screens/cli-skills.js";
import { automationsScreenHtml, governanceScreenHtml, plansScreenHtml, workspaceOpsScreenHtml } from "./screens/control.js";
import {
  roomAgentModalHtml,
  roomPanelScreenHtml,
  roomThreadScreenHtml,
  threadAppBarScreenHtml,
  threadComposerScreenHtml,
  threadTimelineScreenHtml,
  type RoomAgentModalModel,
  type RoomPanelModel,
  type RoomThreadModel,
  type ThreadComposerModel,
  type ThreadTimelineModel,
} from "./screens/thread.js";
import {
  createInstallPromptController,
  dismissOnboarding,
  isOnboardingDismissed,
  registerConnectivity,
  type InstallPromptController,
} from "./pwa/lifecycle.js";
import { transitionDirection, withViewTransition } from "./ui/view-transition.js";
import { isFlagEnabled, setFlagOverride } from "./lib/flags.js";
import { installTrustedTypesPolicy, toTrustedScriptUrl } from "./lib/trusted-types.js";
import { yieldToMain } from "./lib/scheduler.js";
import { createNavigationAdapter, navigationApiEnabled, resolveBootScreen, routeToUrl, screenFromUrl } from "./lib/router.js";
import { applyDesignAttr, applyTheme as applyDocumentTheme, readThemePreference, THEME_STORAGE_KEY, watchSystemTheme, type ThemePreference } from "./ui/theme.js";
import { openOverlay, closeOverlay } from "./ui/overlay.js";
import { filterPaletteCommands, movePaletteIndex, navigationPaletteCommands, paletteContentHtml, paletteRowsHtml, resolvePaletteSelection, type PaletteCommand } from "./ui/command-palette.js";
import { setupServiceWorkerUpdates, type ServiceWorkerUpdateHandle } from "./pwa/update.js";
import { installViewportLock } from "./pwa/viewport-lock.js";
import { parseShareTarget, protocolTextFromSearch, sharePayloadToText, shortcutFromSearch } from "./pwa/share-target.js";
import { registerLaunchQueue } from "./pwa/launch.js";
import { reportPushTelemetry, setAppBadge } from "./pwa/push.js";
import { shareOutbound } from "./pwa/share.js";
import { clearLoginTokenHref, readLoginToken } from "./lib/login-link.js";
import { roomEventsUrl } from "./lib/room-stream.js";
import { parseDeepLink } from "./pwa/deep-link.js";
import { followDeepRoomLink } from "./lib/deep-link.js";
import { parseAutomationDeepLink, type AutomationDeepLink } from "./lib/automation-deeplink.js";
import { captureThreadScroll, restoreThreadScrollTop, planScrollAfterMutation, shouldShowNewMessagesPill } from "./lib/thread-scroll.js";
import { observeWebVitals, type PerfSample } from "./pwa/perf.js";
import { requestOutboxSync } from "./pwa/sync.js";
import { detectBuiltinAi, localSummarize } from "./ui/builtin-ai.js";
import { LiveDiagnostics } from "./voice/live-diagnostics.js";

const API_BASE = (() => {
  const p = location.pathname;
  if (p.startsWith("/pult/app")) return "/pult/api/app";
  return "/api/app";
})();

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

let installPrompt: InstallPromptController | null = null;
let swUpdates: ServiceWorkerUpdateHandle | null = null;
let swUpdateAvailable = false;
let paletteCommands: PaletteCommand[] = [];
let paletteQuery = "";
let pendingInviteShortcut = false;
let notificationEvents: EventSource | null = null;
let automationDeepLinkDraft: AutomationDeepLink | null = null;
let readBroadcast: BroadcastChannel | null = null;
let roomReadObserver: IntersectionObserver | null = null;
let pendingReadRoomId: string | null = null;
let pendingReadMessageIds: Set<string> = new Set();
let pendingReadTimer: number | null = null;
let lastThreadReadKey = "";

function applyTheme(): void {
  state.theme = applyDocumentTheme(readThemePreference());
}

function isTenantAdminUser(): boolean {
  return state.me?.user.role === "owner" || state.me?.user.role === "admin";
}

let paletteActiveIndex = -1;

function paletteRowsFor(query: string): PaletteCommand[] {
  const needle = query.trim();
  return needle
    ? [{ id: "ai:ask", label: `Спросить Гришу: ${needle}`, hint: "Отправить в чат", group: "ai" as const }, ...filterPaletteCommands(paletteCommands, needle)]
    : filterPaletteCommands(paletteCommands, "");
}

function renderPaletteRows(): void {
  const list = document.querySelector<HTMLElement>(".ui-palette-list");
  const input = document.getElementById("command-palette-input") as HTMLInputElement | null;
  const rows = paletteRowsFor(paletteQuery);
  if (list) setInnerHtml(list, paletteRowsHtml(rows, paletteActiveIndex));
  if (input) input.setAttribute("aria-activedescendant", paletteActiveIndex >= 0 && rows.length > 0 ? `palette-opt-${paletteActiveIndex}` : "");
  list?.querySelector<HTMLElement>(".ui-palette-item.active")?.scrollIntoView({ block: "nearest" });
}

function openCommandPalette(): void {
  paletteCommands = navigationPaletteCommands(canUse, { people: isTenantAdminUser() });
  paletteQuery = "";
  paletteActiveIndex = 0;
  openOverlay({ id: "command-palette", title: "Команды и поиск", kind: "dialog", content: paletteContentHtml(filterPaletteCommands(paletteCommands, ""), "", 0) });
  const input = document.getElementById("command-palette-input") as HTMLInputElement | null;
  input?.addEventListener("input", () => {
    paletteQuery = input.value;
    paletteActiveIndex = 0;
    renderPaletteRows();
  });
  input?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const total = paletteRowsFor(paletteQuery).length;
      paletteActiveIndex = movePaletteIndex(paletteActiveIndex, event.key, total);
      renderPaletteRows();
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    const query = paletteQuery.trim();
    const rows = paletteRowsFor(query);
    if (rows.length === 0) return;
    closeOverlay("command-palette");
    const outcome = resolvePaletteSelection(paletteCommands, rows, paletteActiveIndex, query);
    if (outcome.kind === "people") {
      state.roomsTab = "people";
      void openScreen("rooms").then(() => {
        if (!isTenantAdminUser()) toast("Недоступно для вашей роли", "error");
      });
      return;
    }
    if (outcome.kind === "rooms") {
      state.roomsTab = "rooms";
      void openScreen("rooms");
      return;
    }
    if (outcome.kind === "screen") {
      void openScreen(outcome.screen);
      return;
    }
    if (!query) return;
    void openScreen("chat").then(() => {
      state.composerText = query;
      setComposerText(query);
      focusComposer();
    });
  });
  input?.focus();
}

function setupViewportTracking(): void {
  const sync = (): void => {
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    const offsetTop = viewport?.offsetTop ?? 0;
    const keyboard = Math.max(0, window.innerHeight - height - offsetTop);
    const root = document.documentElement.style;
    // Без клавиатуры — высота layout-viewport (включает safe-area): нижний бар у самого края.
    root.setProperty("--app-height", `${Math.round(appHeightPx(window.innerHeight, viewport?.height))}px`);
    root.setProperty("--app-offset-top", `${Math.round(offsetTop)}px`);
    root.setProperty("--keyboard-inset", `${Math.round(keyboard)}px`);
  };
  sync();
  window.addEventListener("resize", sync, { passive: true });
  window.visualViewport?.addEventListener("resize", sync, { passive: true });
  window.visualViewport?.addEventListener("scroll", sync, { passive: true });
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
    replay: async (conversationId, afterSeq, limit = 200) => {
      const res = await apiFetch<{ events: Array<JoinEvent> }>(`/sync/events/${encodeURIComponent(conversationId)}?afterSeq=${afterSeq}&limit=${limit}`);
      return res.events.map((event) => ({ ...event, conversationId, eventLogId: event.eventLogId || conversationId }));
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
  if (kind === "ok") {
    const at = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    state.recentActions = [{ text, at }, ...state.recentActions].slice(0, 5);
  }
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
      reentry_invalid: "Ссылка для входа недействительна, истекла или уже использована",
      reentry_forbidden: "Недостаточно прав для создания ссылки входа",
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
      space_manage_forbidden: "Недостаточно прав для управления пространством",
      room_manage_forbidden: "Недостаточно прав для управления комнатой",
      space_not_found: "Пространство не найдено",
      invalid_room: "Комната недоступна",
      last_space_owner: "Нельзя удалить последнего владельца пространства",
      space_member_owns_rooms: "Сначала передайте комнаты, которыми владеет участник",
      last_room_owner: "Нельзя удалить последнего владельца комнаты",
      invite_not_found: "Приглашение не найдено",
      user_not_in_space: "Пользователь не состоит в пространстве",
      conversation_share_forbidden: "Поделиться чатом может только владелец или администратор",
      conversation_not_found: "Чат или комната не найдены",
      room_announcements_only: "В этой комнате новые сообщения могут публиковать только владелец и админы. Ответы в ветках доступны.",
      message_not_found: "Сообщение не найдено",
      reply_message_not_found: "Сообщение для ответа не найдено",
      turn_not_active: "Ход уже завершён",
      turn_not_found: "Ход не найден",
      attachment_not_found: "Вложение не найдено или недоступно",
      attachment_too_large: "Файл слишком большой",
      attachment_quota_exceeded: "Превышен лимит хранилища вложений",
      attachment_file_required: "Выберите файл",
      audio_too_large: "Аудио слишком большое",
      audio_empty: "Пустая запись",
      unsupported_audio_mime: "Этот формат аудио не поддерживается",
      unsupported_video_mime: "Этот формат видео не поддерживается",
      media_notes_unavailable: "Обработка медиа недоступна на сервере",
      voice_notes_unavailable: "Голосовые сообщения временно недоступны",
      video_notes_unavailable: "Видео-кружки временно недоступны",
      note_must_be_exclusive: "Голосовое сообщение или кружок отправляются отдельно, без текста и других файлов",
      transcription_failed: "Не удалось распознать запись",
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
    setDraftsUser("");
    setOutboxUser("");
    state.outbox = [];
    state.authError = "app_auth_required";
    state.booting = false;
    render();
    return;
  }
  state.error = errorText(error);
  render();
}

// ---------- boot/auth ----------
const navigationAdapter = createNavigationAdapter();
let routeNavigationDepth = 0;

function syncRouteForScreen(screen: Screen, opts: { fromHistory?: boolean } = {}): void {
  if (isFlagEnabled("historyRouting")) {
    const url = routeToUrl({ name: screen, params: {} });
    if (typeof history !== "undefined") {
      const entry = { screen, scrollY: 0 };
      if (opts.fromHistory) history.replaceState(entry, "", url);
      else history.pushState(entry, "", url);
    }
    return;
  }
  if (!navigationApiEnabled(navigationAdapter) || routeNavigationDepth > 0) return;
  const url = routeToUrl({ name: screen, params: {} });
  routeNavigationDepth += 1;
  void navigationAdapter
    .navigate({ name: screen, params: {}, url }, { replace: true })
    .finally(() => {
      routeNavigationDepth -= 1;
    });
}

/** F1: аппаратная/жестовая «Назад» возвращает на предыдущий экран, а не выходит из PWA. */
function setupHistoryRouting(): void {
  if (!isFlagEnabled("historyRouting")) return;
  if (typeof window === "undefined") return;
  window.addEventListener("popstate", (event) => {
    const target = screenFromUrl(`${location.pathname}${location.search}`, location.origin);
    if (!target || target === state.screen) return;
    void openScreen(target, { fromHistory: true }).then(() => {
      const saved = (event.state as { scrollY?: number } | null)?.scrollY;
      if (typeof saved === "number" && saved > 0) window.scrollTo(0, saved);
    });
  });
}

let scrollIdleTimer: number | null = null;

/** PERF (scroll jank): на время скролла отключаем backdrop-filter у плавающих слоёв — blur пересчитывается каждый кадр. */
function setupScrollPerf(): void {
  if (typeof window === "undefined") return;
  window.addEventListener(
    "scroll",
    () => {
      const root = document.documentElement;
      if (!root.classList.contains("is-scrolling")) root.classList.add("is-scrolling");
      if (scrollIdleTimer !== null) window.clearTimeout(scrollIdleTimer);
      scrollIdleTimer = window.setTimeout(() => {
        scrollIdleTimer = null;
        root.classList.remove("is-scrolling");
      }, 140);
    },
    { passive: true, capture: true },
  );
}

/** F16: компактная плотность на широких экранах (≥1280) за флагом. */
function setupDensity(): void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  const mq = window.matchMedia("(min-width: 1280px)");
  const apply = (): void => {
    if (isFlagEnabled("densityCompact") && mq.matches) document.documentElement.dataset.density = "compact";
    else delete document.documentElement.dataset.density;
  };
  apply();
  mq.addEventListener("change", apply);
}

/** F12: расширенные горячие клавиши (?, ⌘\\, e). */
function setupShortcuts(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("keydown", (event) => {
    if (!isFlagEnabled("shortcutsExt")) return;
    const target = event.target as HTMLElement | null;
    const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable === true);
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === "?" && !typing && !mod && !event.altKey) {
      event.preventDefault();
      openShortcutsHelp();
      return;
    }
    if (mod && (event.key === "\\" || event.code === "Backslash")) {
      event.preventDefault();
      document.body.classList.toggle("sidebar-collapsed");
      return;
    }
    if (event.key === "e" && !typing && !mod && !event.altKey && state.screen === "chat" && state.me) {
      focusComposer();
    }
  });
}

function openShortcutsHelp(): void {
  const rows: Array<[string, string]> = [
    ["⌘K / Ctrl+K", "Палитра команд и поиск"],
    ["?", "Эта справка"],
    ["e", "Ответить в чат (фокус в поле ввода)"],
    ["⌘\\ / Ctrl+\\", "Скрыть или показать боковую панель"],
    ["↑ ↓ / Enter", "Навигация в палитре команд"],
    ["Esc", "Закрыть окно или панель"],
    ["Tab / Shift+Tab", "Переход по элементам; первая ссылка — «Перейти к содержимому»"],
  ];
  const content = `<dl class="shortcuts-list">${rows.map(([keys, label]) => `<div class="shortcuts-row"><dt><kbd>${esc(keys)}</kbd></dt><dd>${esc(label)}</dd></div>`).join("")}</dl>`;
  openOverlay({ id: "shortcuts-help", title: "Клавиатура", kind: "dialog", content });
}

async function boot(): Promise<void> {
  installTrustedTypesPolicy();
  setupHistoryRouting();
  setupScrollPerf();
  setupDensity();
  setupShortcuts();
  if (navigationApiEnabled(navigationAdapter)) {
    navigationAdapter.onIntercept(async (entry) => {
      if (routeNavigationDepth > 0) return;
      if (entry.name === "room" || entry.name === "thread" || entry.name === "login" || entry.name === "invite") return;
      if (entry.name !== state.screen) await openScreen(entry.name);
    });
  }
  // AUTH-06 / FU-A-01: прочитать токен и синхронно вычистить URL до первого await —
  // токен живёт только в локальной переменной, не в адресной строке и истории.
  const reentryToken = readLoginToken("reentry").value ?? "";
  if (reentryToken) history.replaceState(null, "", clearLoginTokenHref("reentry", location.href));
  applyTheme();
  setupViewportTracking();
  bindViewportTracking();
  watchSystemTheme(() => {
    if (readThemePreference() === "system") {
      state.theme = applyDocumentTheme("system");
      render();
    }
  });
  state.online = navigator.onLine;
  state.onboardingDismissed = isOnboardingDismissed();
  state.outbox = readOutbox();
  state.booting = true;
  state.error = null;
  render();
  try {
    state.meta = await apiFetch<MetaInfo>("/meta");
  } catch {
    state.meta = null;
  }
  // Direct login link for an existing user: claims a session automatically, then continues normal boot.
  if (reentryToken) {
    let reentryError: string | null = null;
    try {
      await apiFetch("/auth/reentry/claim", { method: "POST", body: JSON.stringify({ code: reentryToken }) });
    } catch (error) {
      reentryError = errorText(error);
    }
    if (reentryError) state.error = reentryError;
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
    setDraftsUser(me.user.id);
    setOutboxUser(me.user.id);
    state.outbox = readOutbox();
    state.permissionMode = me.permissionMode ?? "default";
    state.dailyTokenBudget = me.dailyTokenBudget ?? 0;
    state.authError = null;
    state.booting = false;
    const notificationId = new URLSearchParams(location.search).get("notificationId");
    if (notificationId) {
      void markNotificationRead(notificationId);
      const clean = new URL(location.href);
      clean.searchParams.delete("notificationId");
      history.replaceState(null, "", clean.toString());
    }
    void refreshNotificationBadge();
    setupNotificationSync();
    // AUD-01/02: deep-link `?screen=<name>` и `/app/<name>` при загрузке (F5, «Поделиться ссылкой»).
    // Неизвестный/недоступный экран → остаётся дефолт, ensureAllowedScreen даёт fallback.
    const bootScreen = resolveBootScreen(location.pathname, location.search, location.hash);
    if (bootScreen) state.screen = bootScreen;
    ensureAllowedScreen();
    if (state.inviteCode) {
      try {
        const accepted = await apiFetch<{ room: RoomItem; spaceMembershipCreated?: boolean }>(`/room-invites/${encodeURIComponent(state.inviteCode)}/accept`, { method: "POST", body: "{}" });
        state.inviteCode = "";
        history.replaceState(null, "", clearLoginTokenHref("invite", location.href));
        state.activeSpaceId = accepted.room.spaceId;
        localStorage.setItem("griha_active_space", accepted.room.spaceId);
        state.screen = "rooms";
        await loadRooms();
        await openRoom(accepted.room.id);
        return;
      } catch {
        /* not a room invite; keep for legacy invite claim */
      }
    }
    const automationHash = parseAutomationDeepLink(location.hash);
    if (automationHash) {
      automationDeepLinkDraft = automationHash;
      state.screen = "automations";
      await loadAutomationsScreen();
      render();
      history.replaceState(null, "", `${location.pathname}${location.search}`);
      return;
    }
    const appLink = parseAppLink(location.pathname, location.search, location.hash);
    if (appLink && isFlagEnabled("design2027")) {
      if (appLink.screen === "calendar") {
        if (appLink.date) {
          const range = calendarRangeFor(appLink.date);
          state.calendar = { from: range.from, to: range.to, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow", days: [], selected: appLink.date, today: appLink.date };
        }
        state.screen = "calendar";
        await loadCalendar();
        render();
        return;
      }
      if (appLink.screen === "tasks" && appLink.taskId) {
        state.taskFocusId = appLink.taskId;
        state.screen = "tasks";
        await loadTasks();
        render();
        return;
      }
      if (appLink.screen === "chat" && appLink.conversationId) {
        state.conversationId = appLink.conversationId;
        state.screen = "chat";
        await loadChat();
        render();
        return;
      }
      if (appLink.screen === "rooms" && appLink.roomId) {
        state.screen = "rooms";
        await loadRooms();
        try {
          await openRoom(appLink.roomId);
        } catch {
          /* комната по ссылке недоступна — остаёмся в списке комнат */
        }
        render();
        return;
      }
    }
    const deep = parseDeepLink(location.search);
    const deepSpace = deep.space;
    const deepRoom = deep.room;
    const deepThread = deep.thread;
    const deepTab = deep.tab;
    const deepConversation = deep.conversation;
    if (deepSpace) state.activeSpaceId = deepSpace;
    if (deepRoom) {
      state.screen = "rooms";
      await loadRooms();
      const deepLink = await followDeepRoomLink({
        spaceId: deepSpace,
        roomId: deepRoom,
        threadId: deepThread,
        selectSpace,
        openRoom,
        loadRoomThread,
        describeError: errorText,
      });
      if (!deepLink.ok) {
        // PWA-01: недоступная комната/пространство — остаёмся залогиненными,
        // показываем сообщение и экран комнат (state.me не трогаем).
        state.error = deepLink.message;
        state.activeSpaceId = state.activeSpaceId || null;
      }
      render();
      // PWA-03: push о сообщении комнаты центрирует нужное сообщение после отрисовки ленты.
      if (deepLink.ok && deep.message) {
        const el = document.querySelector<HTMLElement>(`#message-list .msg[data-message-id="${CSS.escape(deep.message)}"]`);
        if (el) {
          state.chatPinnedToBottom = false;
          el.scrollIntoView({ block: "center" });
          el.classList.add("msg--target");
        }
      }
      return;
    }
    if (deepTab === "people" && isTenantAdminUser() && canUse("rooms")) {
      state.screen = "rooms";
      state.roomsTab = "people";
      try {
        await loadRooms();
        if (deepSpace && state.spaces.some((space) => space.id === deepSpace) && state.activeSpaceId !== deepSpace) {
          const fallbackSpaceId = state.activeSpaceId;
          const fallbackSaved = localStorage.getItem("griha_active_space");
          try {
            await selectSpace(deepSpace);
          } catch (error) {
            state.activeSpaceId = fallbackSpaceId;
            if (fallbackSpaceId) localStorage.setItem("griha_active_space", fallbackSpaceId);
            else if (fallbackSaved) localStorage.setItem("griha_active_space", fallbackSaved);
            else localStorage.removeItem("griha_active_space");
            throw error;
          }
        }
        render();
      } catch (error) {
        state.error = errorText(error);
        state.roomsTab = "rooms";
        render();
      }
      return;
    }
    const protocolText = protocolTextFromSearch(location.search);
    const shared = protocolText ? null : parseShareTarget(location.search);
    if (protocolText) {
      state.screen = "chat";
      state.composerText = protocolText;
      const url = new URL(location.href);
      url.searchParams.delete("protocol");
      history.replaceState(null, "", url.toString());
    } else if (shared) {
      state.screen = "chat";
      state.composerText = sharePayloadToText(shared);
      const url = new URL(location.href);
      url.searchParams.delete("share");
      history.replaceState(null, "", url.toString());
    } else {
      const shortcut = shortcutFromSearch(location.search);
      if (shortcut === "tasks") state.screen = "tasks";
      else if (shortcut === "approvals") state.screen = "approvals";
      else if (shortcut === "voice") state.screen = "chat";
      else if (shortcut === "chat") state.screen = "chat";
      else if (shortcut === "people" && isTenantAdminUser() && canUse("rooms")) {
        state.screen = "rooms";
        state.roomsTab = "people";
      } else if (shortcut === "invite" && isTenantAdminUser() && canUse("rooms")) {
        state.screen = "rooms";
        state.roomsTab = "people";
        pendingInviteShortcut = true;
      }
    }
    if (deepConversation) {
      state.screen = "chat";
      state.activeRoomId = null;
      state.activeRoom = null;
      state.roomAccess = null;
      state.conversationId = deepConversation;
      state.chatPinnedToBottom = true;
    }
    ensureAllowedScreen();
    await loadCurrent();
    if (pendingInviteShortcut) {
      pendingInviteShortcut = false;
      if (state.peopleData?.canInvite) {
        state.peopleModal = "invite";
        state.selectedPersonId = null;
      } else {
        toast("Коды приглашения создаёт суперадмин", "error");
      }
    }
    render();
  } catch (error) {
    state.me = null;
    setDraftsUser("");
    setOutboxUser("");
    state.outbox = [];
    state.booting = false;
    state.authError = error instanceof ApiError ? error.code : "network_error";
    if (error instanceof ApiError && error.status === 0) state.authError = "network_error";
    render();
  }
}

function resetRoomAgentState(): void {
  state.roomAgentOpen = false;
  state.roomAgentLoading = false;
  state.roomAgentCanEdit = false;
  state.roomAgentInstructions = "";
  state.roomAgentExamples = [];
  state.roomAgentUpdatedAt = null;
  state.roomAgentPersonaName = "";
  state.roomAgentPersonaAvatar = "";
  state.roomAgentPersonaColor = "";
  state.roomAgentPersonaIcon = "";
  state.roomAgentPersonaPublic = false;
}

let actionCenterUnsub: (() => void) | null = null;
function syncActionCenterSubscription(): void {
  if (state.screen === "action-center" && state.meta?.features.actionCenter !== false) {
    if (!actionCenterUnsub) {
      actionCenterUnsub = getActionCenterClient().subscribe(() => {
        void loadActionCenter()
          .then(() => {
            if (state.screen === "action-center") render();
          })
          .catch(() => undefined);
      });
    }
    return;
  }
  actionCenterUnsub?.();
  actionCenterUnsub = null;
}

async function openScreen(screen: Screen, opts: { fromHistory?: boolean } = {}): Promise<void> {
  if (!opts.fromHistory && isFlagEnabled("historyRouting") && typeof history !== "undefined" && history.state && typeof history.state.scrollY === "number" && state.screen) {
    history.replaceState({ ...history.state, scrollY: window.scrollY }, "", location.href);
  }
  const navItem = NAV.find((item) => item.screen === screen);
  if (navItem && !canUse(navItem.capability)) {
    toast("Недоступно для вашей роли", "error");
    return;
  }
  state.chatMenuOpen = false;
  state.chatBulkOpen = false;
  state.intentsOpen = false;
  state.roomPanel = null;
  state.createRoomOpen = false;
  state.peopleModal = null;
  state.selectedPersonId = null;
  if (screen !== "rooms") {
    state.peopleInviteResult = null;
    state.peopleReentryResult = null;
  }
  if (screen === "rooms" && state.me?.user.role !== "owner" && state.me?.user.role !== "admin") state.roomsTab = "rooms";
  resetRoomAgentState();
  if (screen === "chat" && state.screen !== "chat") state.chatReturnScreen = state.screen;
  if (state.screen === "chat" && screen !== "chat") {
    cleanupVoice();
    stopActiveNoteMedia();
    cancelNoteSession();
  }
  if (screen !== "chat" && state.activeRoomId) {
    const leavingRoomId = state.activeRoomId;
    state.activeRoomId = null;
    state.activeRoom = null;
    state.roomAccess = null;
    state.roomMessages = [];
    state.roomMembers = [];
    state.roomPanel = null;
    state.roomThread = null;
    state.roomHasMore = false;
    state.roomBefore = null;
    state.roomTelegram = null;
    state.roomInvites = [];
    state.messages = [];
    state.turnId = null;
    state.sending = false;
    state.streamingText = "";
    state.activity = null;
    if (state.conversationId === leavingRoomId) state.conversationId = null;
    state.conversationEvents?.close();
    state.conversationEvents = null;
  }
  const fromIndex = NAV.findIndex((item) => item.screen === state.screen);
  const toIndex = NAV.findIndex((item) => item.screen === screen);
  const direction = fromIndex >= 0 && toIndex >= 0 ? transitionDirection(fromIndex, toIndex) : "forward";
  state.screen = screen;
  state.error = null;
  syncActionCenterSubscription();
  // Chat/More are navigation shells used by existing back/nav flows; render them
  // immediately so back navigation is never blocked on data loading. Data-heavy
  // screens render once after load to avoid wiping user input.
  if (screen === "chat" || screen === "more") render();
  await loadCurrent();
  if (isFlagEnabled("design2027") && screen === "rooms" && !isMobile2027() && state.rooms.length > 0) {
    const sorted = [...state.rooms].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const target = sorted.find((room) => (room.unreadCount ?? 0) > 0) ?? sorted[0];
    if (target) {
      await openRoom(target.id);
      syncRouteForScreen("chat", { fromHistory: true });
      return;
    }
  }
  if (isFlagEnabled("schedulerYield")) await yieldToMain("render-list");
  syncRouteForScreen(screen, opts);
  await withViewTransition(() => render(), { types: [direction] });
  if (!opts.fromHistory) {
    const main = document.getElementById("content") ?? document.getElementById("thread-scroll");
    main?.focus({ preventScroll: true });
  }
}

async function loadCurrent(): Promise<void> {
  if (!state.me) return;
  state.error = null;
  try {
    if (state.screen === "chat") await loadChat();
    else if (state.screen === "rooms") await loadRooms();
    else if (state.screen === "tasks") await Promise.all([loadTasks(), loadPrograms()]);
    else if (state.screen === "calendar") await Promise.all([loadCalendar(), loadCalendarSources()]);
    else if (state.screen === "memory") await loadMemory();
    else if (state.screen === "providers") await loadProviders();
    else if (state.screen === "widgets") await loadWidgets();
    else if (state.screen === "approvals") await loadApprovals();
    else if (state.screen === "inbox") await loadInbox();
    else if (state.screen === "action-center") await loadActionCenter();
    else if (state.screen === "run-detail") { if (state.selectedRunId) await loadRunDetail(state.selectedRunId); }
    else if (state.screen === "artifacts") await loadArtifactsList();
    else if (state.screen === "jobs") await loadJobs();
    else if (state.screen === "connectors") await loadConnectors();
    else if (state.screen === "environments") await loadEnvironments();
    else if (state.screen === "skills") await loadSkills();
    else if (state.screen === "finance") await loadFinance();
    else if (state.screen === "settings") await Promise.allSettled([loadUsage(), loadPushState(), loadVoiceSettings(), loadAssistantStyle(), loadSecretaryAccess()]);
    else if (state.screen === "members") await loadMembers();
    else if (state.screen === "assignments") await loadAssignments();
    else if (state.screen === "search") await loadSearch();
    else if (state.screen === "digest") await loadDigest();
    else if (state.screen === "host") await loadHost();
    else if (state.screen === "devices") await loadDevices();
    else if (state.screen === "workflows") await loadWorkflows();
    else if (state.screen === "traces") await loadWorkingChats();
    else if (state.screen === "automations") await loadAutomationsScreen();
    else if (state.screen === "plans") await loadPlansScreen();
    else if (state.screen === "governance") await loadGovernanceScreen();
    else if (state.screen === "workspace-ops") await loadWorkspaceOpsScreen();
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
      const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
      const [roomsResult, membersResult] = await Promise.all([
        apiFetch<{ rooms: RoomItem[] }>(`/spaces/${encodeURIComponent(state.activeSpaceId)}/rooms`),
        isAdmin
          ? apiFetch<{ members: SpaceMemberItem[] }>(`/spaces/${encodeURIComponent(state.activeSpaceId)}/members`).catch(() => ({ members: [] as SpaceMemberItem[] }))
          : Promise.resolve({ members: [] as SpaceMemberItem[] }),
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
  if (state.roomsTab === "people" && (state.me?.user.role === "owner" || state.me?.user.role === "admin")) {
    await loadPeople();
  }
}

let peopleLoadSeq = 0;
let spaceLoadSeq = 0;
let peopleDataChanged = false;

async function loadPeople(): Promise<void> {
  const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
  const spaceId = state.activeSpaceId;
  if (!isAdmin || !spaceId) {
    state.peopleData = null;
    state.peopleLoading = false;
    return;
  }
  const requestId = ++peopleLoadSeq;
  state.peopleLoading = true;
  try {
    const data = await apiFetch<PeopleData>(`/spaces/${encodeURIComponent(spaceId)}/people`);
    if (requestId !== peopleLoadSeq || state.activeSpaceId !== spaceId) return;
    peopleDataChanged = JSON.stringify(data) !== JSON.stringify(state.peopleData);
    state.peopleData = data;
    if (state.selectedPersonId && !data.members.some((member) => member.userId === state.selectedPersonId)) {
      state.selectedPersonId = null;
      if (state.peopleModal === "person") state.peopleModal = null;
    }
  } finally {
    if (requestId === peopleLoadSeq) state.peopleLoading = false;
  }
}

async function loadPeopleCandidates(): Promise<void> {
  const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
  const spaceId = state.activeSpaceId;
  if (!isAdmin || !spaceId) {
    state.peopleCandidates = [];
    return;
  }
  const res = await apiFetch<{ candidates: PeopleCandidate[] }>(`/spaces/${encodeURIComponent(spaceId)}/people/candidates`);
  state.peopleCandidates = res.candidates;
}

async function selectSpace(spaceId: string): Promise<void> {
  const requestId = ++spaceLoadSeq;
  const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
  const previous = {
    activeSpaceId: state.activeSpaceId,
    saved: localStorage.getItem("griha_active_space"),
    rooms: state.rooms,
    spaceMembers: state.spaceMembers,
    peopleData: state.peopleData,
    peopleSearch: state.peopleSearch,
    peopleFilter: state.peopleFilter,
    peopleModal: state.peopleModal,
    selectedPersonId: state.selectedPersonId,
    peopleInviteResult: state.peopleInviteResult,
    peopleReentryResult: state.peopleReentryResult,
  };
  try {
    const [roomsResult, membersResult] = await Promise.all([
      apiFetch<{ rooms: RoomItem[] }>(`/spaces/${encodeURIComponent(spaceId)}/rooms`),
      isAdmin
        ? apiFetch<{ members: SpaceMemberItem[] }>(`/spaces/${encodeURIComponent(spaceId)}/members`).catch(() => ({ members: [] as SpaceMemberItem[] }))
        : Promise.resolve({ members: [] as SpaceMemberItem[] }),
    ]);
    if (requestId !== spaceLoadSeq) return;
    state.activeSpaceId = spaceId;
    localStorage.setItem("griha_active_space", spaceId);
    state.rooms = roomsResult.rooms;
    state.spaceMembers = membersResult.members;
    state.peopleData = null;
    state.peopleSearch = "";
    state.peopleFilter = "all";
    state.peopleModal = null;
    state.selectedPersonId = null;
    state.peopleInviteResult = null;
    state.peopleReentryResult = null;
    if (state.roomsTab === "people" && isAdmin) await loadPeople();
    if (requestId !== spaceLoadSeq) return;
    render();
  } catch (error) {
    if (requestId !== spaceLoadSeq) return;
    state.activeSpaceId = previous.activeSpaceId;
    if (previous.saved) localStorage.setItem("griha_active_space", previous.saved);
    else localStorage.removeItem("griha_active_space");
    state.rooms = previous.rooms;
    state.spaceMembers = previous.spaceMembers;
    state.peopleData = previous.peopleData;
    state.peopleSearch = previous.peopleSearch;
    state.peopleFilter = previous.peopleFilter;
    state.peopleModal = previous.peopleModal;
    state.selectedPersonId = previous.selectedPersonId;
    state.peopleInviteResult = previous.peopleInviteResult;
    state.peopleReentryResult = previous.peopleReentryResult;
    throw error;
  }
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
  state.chatMenuOpen = false;
  state.roomPanel = null;
  state.createRoomOpen = false;
  state.peopleModal = null;
  state.selectedPersonId = null;
  resetRoomAgentState();
  state.activeRoomId = roomId;
  state.roomThread = null;
  state.replyTo = null;
  state.roomHasMore = false;
  state.roomBefore = null;
  state.conversationId = roomId;
  state.roomTelegram = null;
  resetComposerForContext();
  state.screen = "chat";
  render();
  await loadActiveRoom();
  render();
}

async function loadActiveRoom(): Promise<void> {
  const roomId = state.activeRoomId;
  if (!roomId) return;
  const [res, messagesRes, membersRes, receiptsRes, roomTasksRes] = await Promise.all([
    apiFetch<{ room: RoomItem; access: AppState["roomAccess"] }>(`/rooms/${encodeURIComponent(roomId)}`),
    apiFetch<{ messages: ChatMessage[]; hasMore?: boolean; lastEventSeq?: number }>(`/rooms/${encodeURIComponent(roomId)}/messages?rootOnly=1&limit=100`),
    apiFetch<{ members: RoomMemberItem[] }>(`/rooms/${encodeURIComponent(roomId)}/members`).catch(() => ({ members: [] })),
    apiFetch<{ receipts: Record<string, Array<{ userId: string; readAt: string }>> }>(`/conversations/${encodeURIComponent(roomId)}/receipts`).catch(() => ({ receipts: {} })),
    apiFetch<{ tasks: Array<{ id: string; title: string; status: string; dueDate?: string; assigneeName?: string }> }>(`/rooms/${encodeURIComponent(roomId)}/tasks`).catch(() => ({ tasks: [] })),
  ]);
  if (state.activeRoomId !== roomId) return;
  state.activeRoom = res.room;
  state.roomAccess = res.access;
  state.roomMessages = messagesRes.messages;
  state.messages = messagesRes.messages;
  state.roomReceipts = receiptsRes.receipts ?? {};
  state.roomTasks = roomTasksRes.tasks ?? [];
  void loadTurnFeedbackForMessages(messagesRes.messages).then(() => {
    if (state.activeRoomId === roomId) render();
  }).catch(() => {});
  state.roomHasMore = messagesRes.hasMore === true;
  state.roomBefore = messagesRes.messages[0]?.createdAt ?? null;
  state.roomMembers = membersRes.members;
  state.chatPinnedToBottom = true;
  state.roomLastEventSeq = messagesRes.lastEventSeq ?? null;
  lastThreadReadKey = "";
  if (isReadingVisible()) void postRoomRead(roomId, { ...(messagesRes.lastEventSeq !== undefined ? { upToSeq: messagesRes.lastEventSeq } : {}), source: "room_open" });
  else void refreshNotificationBadge();
  subscribeConversation(roomId);
  if (isFlagEnabled("design2027") && isFlagEnabled("calendarDock") && !state.calendar) {
    await loadCalendar().catch(() => undefined);
  }
  if (state.online) void flushOutbox();
}

async function loadChat(): Promise<void> {
  if (state.activeRoomId) {
    await loadActiveRoom();
    await Promise.allSettled([loadProviders(), loadApprovals()]);
    return;
  }
  const res = await apiFetch<{ conversations: Conversation[] }>("/chat");
  state.conversations = res.conversations;
  const currentConversation = res.conversations.find((c) => c.id === state.conversationId);
  if (!state.conversationId || !currentConversation || currentConversation.roomKey) {
    // Rooms live in their own view; never keep a room as the personal chat target.
    const preferred = res.conversations.find((c) => !c.roomKey && c.kind !== "group");
    state.conversationId = preferred?.id ?? null;
    state.messages = [];
    state.roomThread = null;
    state.roomHasMore = false;
    state.roomBefore = null;
  }
  state.chatPinnedToBottom = true;
  if (!state.composerText) state.composerText = readDraft(draftKey(state.conversationId, null));
  if (state.conversationId) {
    await loadMessages();
    subscribeConversation(state.conversationId);
  }
  await Promise.allSettled([loadProviders(), loadApprovals()]);
  if (isFlagEnabled("design2027") && isFlagEnabled("calendarDock") && !state.calendar) {
    await loadCalendar().catch(() => undefined);
  }
  if (state.online) void flushOutbox();
}

async function loadRoomThread(rootId: string): Promise<void> {
  const conversationId = state.activeRoomId ?? state.conversationId;
  if (!conversationId) return;
  if (state.activeRoomId) {
    const res = await apiFetch<{ root: ChatMessage; replies: ChatMessage[] }>(`/rooms/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(rootId)}/thread`);
    if (state.activeRoomId !== conversationId) return;
    state.roomThread = { rootId, root: res.root, replies: res.replies };
    render();
    markVisibleThreadRead();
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
    state.queueCount = 0;
    return;
  }
  void refreshQueueCount(conversationId);
  if (state.activeRoomId) {
    const res = await apiFetch<{ messages: ChatMessage[]; hasMore?: boolean; lastEventSeq?: number }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/messages?rootOnly=1&limit=100`);
    if (state.activeRoomId !== conversationId) return;
    const hadMessages = state.messages.length > 0;
    const merged = mergeRoomMessages(res.messages, state.messages);
    state.roomMessages = merged;
    state.messages = merged;
    if (res.lastEventSeq !== undefined) state.roomLastEventSeq = res.lastEventSeq;
    if (isReadingVisible() && state.chatPinnedToBottom) markVisibleRoomReadIfNeeded();
    else void refreshNotificationBadge();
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
      void markConversationReadIfNeeded();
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
        void markConversationReadIfNeeded();
        return;
      }
      throw error;
    }
  }
  const res = await apiFetch<{ messages: ChatMessage[] }>(`/chat/${encodeURIComponent(conversationId)}/messages?limit=100`);
  state.messages = res.messages;
  void markConversationReadIfNeeded();
  void loadTurnFeedbackForMessages(state.messages).then(() => {
    if (state.conversationId === conversationId) render();
  }).catch(() => {});
}

async function refreshQueueCount(conversationId: string): Promise<void> {
  try {
    const res = await apiFetch<{ queue: Array<{ id: string; status: string }> }>(`/chat/${encodeURIComponent(conversationId)}/queue`);
    if (state.conversationId !== conversationId) return;
    state.queueCount = res.queue.filter((turn) => turn.status === "queued").length;
  } catch {
    /* queue info is best-effort */
  }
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
    const es = new EventSource(roomEventsUrl(API_BASE, conversationId, state.roomLastEventSeq));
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
            if (isReadingVisible() && state.chatPinnedToBottom) markVisibleRoomReadIfNeeded();
            else void refreshNotificationBadge();
            markVisibleThreadRead();
          })
          .catch(() => undefined);
      }, 200);
    };
    for (const type of ["message.created", "room.message.deleted", "attachment.updated"]) {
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
  es.addEventListener("attachment.updated", () => scheduleReload());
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

function resetComposerForContext(): void {
  state.pendingAttachments = [];
  state.replyTo = null;
  state.slashHelp = false;
  state.imagePreview = null;
  state.pdfPreview = null;
  state.selectedMessageId = null;
  state.composerText = readDraft(draftKey(state.conversationId, state.activeRoomId));
}

async function deliverMessage(input: {
  text: string;
  attachments: AttachmentMeta[];
  replyTarget: { id: string; preview: string } | null;
  room: boolean;
  fromOutbox: boolean;
  wantsVoice: boolean;
  mode?: "normal" | "queue" | "steer" | "interrupt" | "collect" | "followup";
}): Promise<boolean> {
  const { text, attachments, replyTarget, room, fromOutbox, wantsVoice, mode } = input;
  const wasSending = state.sending;
  state.sending = true;
  state.error = null;
  if (!wasSending) {
    state.streamingText = "";
    state.activity = null;
  }
  state.chatPinnedToBottom = true;
  try {
    if (!state.conversationId) {
      const conv = await apiFetch<{ conversation: Conversation }>("/chat", { method: "POST", body: JSON.stringify({ title: text.slice(0, 60) || attachments[0]?.name.slice(0, 60) || "Новое сообщение" }) });
      state.conversations.unshift(conv.conversation);
      state.conversationId = conv.conversation.id;
      subscribeConversation(state.conversationId);
    }
    const endpoint = state.activeRoomId
      ? `/rooms/${encodeURIComponent(state.activeRoomId)}/messages`
      : `/chat/${encodeURIComponent(state.conversationId)}/messages`;
    const res = await apiFetch<{ turnId?: string; aiTriggered?: boolean; stored?: boolean; storedText?: string; message?: ChatMessage; queued?: boolean; collected?: boolean; status?: string }>(endpoint, {
      method: "POST",
      headers: { "Idempotency-Key": makeIdempotencyKey() },
      body: JSON.stringify({
        text,
        ...(state.activeRoomId ? {} : { dialogueMode: state.dialogueMode }),
        ...(replyTarget ? { replyToMessageId: replyTarget.id } : {}),
        ...(attachments.length ? { attachments: attachments.map((a) => ({ id: a.id })) } : {}),
        ...(mode ? { mode } : {}),
      }),
    });
    if (res.queued || res.collected) {
      state.queueCount += 1;
      if (!wasSending) {
        state.sending = false;
        state.turnId = null;
      }
      if (!room) state.messages.push({ id: `local-${Date.now()}`, role: "user", content: res.storedText ?? text, createdAt: new Date().toISOString(), ...(attachments.length ? { attachments } : {}) });
      if (!fromOutbox) state.replyTo = null;
      toast(res.collected ? "Сообщение добавлено в очередь (сборка)" : "Сообщение добавлено в очередь");
      render();
      return true;
    }
    if (!fromOutbox) state.replyTo = null;
    if (room || getSyncClient()) {
      await loadMessages();
    } else {
      state.messages.push({ id: `local-${Date.now()}`, role: "user", content: res.storedText ?? text, createdAt: new Date().toISOString(), ...(attachments.length ? { attachments } : {}) });
    }
    if (room && replyTarget) {
      try { await loadRoomThread(replyTarget.id); } catch { /* thread will refresh on next event */ }
    }
    if (res.aiTriggered === false || !res.turnId) {
      state.sending = false;
      state.turnId = null;
      render();
      scrollThreadToBottom(false);
      if (!fromOutbox) focusComposer();
      return true;
    }
    state.turnId = res.turnId;
    render();
    scrollThreadToBottom(false);
    if (!fromOutbox) focusComposer();
    if (state.meta?.devLogin) kickDevWorker();
    subscribeTurn(res.turnId);
    if (wantsVoice) scheduleThinkingFiller();
    return true;
  } catch (error) {
    state.sending = false;
    handleError(error);
    return false;
  }
}

async function sendMessage(): Promise<boolean> {
  const text = state.composerText.trim();
  const pendingAttachments = [...state.pendingAttachments];
  // R-33: while a turn is streaming, a new message becomes a steering note for that turn.
  if (state.sending && state.turnId) {
    const queueMode = activeConversation()?.queueMode ?? "normal";
    if (queueMode === "collect" || queueMode === "followup") {
      if ((!text && pendingAttachments.length === 0) || state.recording || state.voiceTranscribing) return false;
      const queueReplyTarget = state.replyTo ?? (state.roomThread
        ? { id: state.roomThread.rootId, preview: state.roomThread.root?.content.slice(0, 80) ?? "" }
        : null);
      const room = Boolean(state.activeRoomId || activeConversation()?.roomKey);
      state.composerText = "";
      writeDraft(draftKey(state.conversationId, state.activeRoomId), "");
      state.pendingAttachments = [];
      const queuedOk = await deliverMessage({ text, attachments: pendingAttachments, replyTarget: queueReplyTarget, room, fromOutbox: false, wantsVoice: false, mode: queueMode });
      if (!queuedOk) {
        state.composerText = text;
        state.pendingAttachments = pendingAttachments;
        return false;
      }
      return true;
    }
    if (!text || state.recording || state.voiceTranscribing) return false;
    try {
      await apiFetch(`/chat/turns/${encodeURIComponent(state.turnId)}/steer`, { method: "POST", body: JSON.stringify({ text }) });
      state.composerText = "";
      writeDraft(draftKey(state.conversationId, state.activeRoomId), "");
      toast("Уточнение отправлено");
      render();
      return true;
    } catch (error) {
      handleError(error);
      return false;
    }
  }
  if ((!text && pendingAttachments.length === 0) || state.sending || state.recording || state.voiceTranscribing) return false;
  if (pendingAttachments.length === 0 && text.startsWith("/") && (await handleSlashCommand(text))) {
    state.composerText = "";
    writeDraft(draftKey(state.conversationId, state.activeRoomId), "");
    state.slashHelp = false;
    render();
    focusComposer();
    return true;
  }
  const wantsVoice = state.speakNextReply || state.voiceActive || state.continuousVoice;
  const room = Boolean(state.activeRoomId || activeConversation()?.roomKey);
  const replyTarget = state.replyTo ?? (state.roomThread
    ? { id: state.roomThread.rootId, preview: state.roomThread.root?.content.slice(0, 80) ?? "" }
    : null);
  if (!state.online && (text.length > 0 || pendingAttachments.length > 0)) {
    state.outbox.push({
      id: makeIdempotencyKey(),
      text,
      conversationId: state.conversationId,
      activeRoomId: state.activeRoomId,
      createdAt: new Date().toISOString(),
      replyTo: replyTarget,
      attachments: pendingAttachments.map((a) => ({ id: a.id, name: a.name })),
    });
    writeOutbox(state.outbox);
    state.composerText = "";
    state.pendingAttachments = [];
    state.replyTo = null;
    state.slashHelp = false;
    writeDraft(draftKey(state.conversationId, state.activeRoomId), "");
    updateComposerControlsDOM();
    toast("Нет сети — сообщение сохранено в очередь");
    return true;
  }
  stopSpeech();
  state.composerText = "";
  writeDraft(draftKey(state.conversationId, state.activeRoomId), "");
  state.pendingAttachments = [];
  state.slashHelp = false;
  const ok = await deliverMessage({ text, attachments: pendingAttachments, replyTarget, room, fromOutbox: false, wantsVoice });
  if (!ok) {
    state.composerText = text;
    state.pendingAttachments = pendingAttachments;
    writeDraft(draftKey(state.conversationId, state.activeRoomId), text);
    focusComposer();
    return false;
  }
  return true;
}

async function flushOutbox(): Promise<void> {
  if (!state.online || state.sending || state.recording || state.voiceTranscribing) return;
  let targetConversationId = state.conversationId;
  let createdConversationId: string | null = null;
  const targetRoomId = state.activeRoomId;
  let flushed = 0;
  while (state.online && !state.sending && state.outbox.length > 0) {
    if (state.activeRoomId !== targetRoomId) break;
    if (targetConversationId !== null && state.conversationId !== targetConversationId) break;
    if (targetConversationId === null && state.conversationId !== null && state.conversationId !== createdConversationId) break;
    const item = state.outbox[0]!;
    if (item.activeRoomId !== targetRoomId) break;
    const matchesConversation = item.conversationId === targetConversationId || (targetConversationId === null && item.conversationId === null);
    if (!matchesConversation) break;
    const ok = await deliverMessage({
      text: item.text,
      attachments: (item.attachments ?? []).map((a) => ({ id: a.id, name: a.name })),
      replyTarget: item.replyTo ?? null,
      room: Boolean(targetRoomId || activeConversation()?.roomKey),
      fromOutbox: true,
      wantsVoice: false,
    });
    if (targetConversationId === null && item.conversationId === null && state.conversationId) {
      const created = state.conversationId;
      createdConversationId = created;
      targetConversationId = created;
      for (const queued of state.outbox) {
        if (queued.conversationId === null && queued.activeRoomId === item.activeRoomId) queued.conversationId = created;
      }
      writeOutbox(state.outbox);
    }
    if (!ok) break;
    state.outbox.shift();
    writeOutbox(state.outbox);
    flushed++;
    render();
  }
  if (flushed > 0) toast(`Очередь отправлена: ${flushed}`);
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
  if (state.online) void flushOutbox();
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
  state.chatMenuOpen = false;
  state.roomPanel = null;
  state.createRoomOpen = false;
  resetRoomAgentState();
  resetComposerForContext();
  render();
  focusComposer();
}

// ---------- voice ----------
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
  if (state.liveVoice || liveSessionId || liveSocket || liveRtcPc || liveAudioContext) stopLiveVoice();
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
let liveRtcPc: RTCPeerConnection | null = null;
let liveRtcDc: RTCDataChannel | null = null;
let liveAudioContext: AudioContext | null = null;
let liveMediaStream: MediaStream | null = null;
let liveWorkletNode: AudioWorkletNode | null = null;
let liveSourceNode: MediaStreamAudioSourceNode | null = null;
let liveMuteNode: GainNode | null = null;
let liveSeq = 0;
let liveSessionStarted = false;
let liveBinaryAudio = false;
let livePingTimer: number | null = null;
let liveSessionId: string | null = null;
let liveLastSeq = 0;
let liveReconnectTimer: number | null = null;
let liveReconnectAttempts = 0;
let liveExplicitStop = false;
let voiceWakeLock: WakeLockSentinel | null = null;
let perfSamples: PerfSample[] = [];
const livePlayback = new LivePlayback();
const liveDiag = new LiveDiagnostics();
let liveDiagLastUploadAt = 0;
try {
  (window as unknown as { __grihaLiveDiagnostics?: unknown }).__grihaLiveDiagnostics = {
    clientId: liveDiag.clientId,
    snapshot: (limit?: number) => liveDiag.snapshot(limit),
    lines: (limit?: number) => liveDiag.lines(limit),
    text: (limit?: number) => liveDiag.text(limit),
    upload: (reason = "manual") => uploadLiveDiagnostics(reason),
  };
} catch {
  // Diagnostics global is optional.
}

function updateLiveDiagDom(): void {
  const pre = document.getElementById("live-diag-log");
  if (pre) pre.textContent = liveDiag.lines(80).join("\n");
  const count = document.getElementById("live-diag-count");
  if (count) count.textContent = String(liveDiag.count());
}

function liveDiagEvent(level: "debug" | "info" | "warn" | "error", event: string, data: Record<string, unknown> = {}): void {
  liveDiag[level](event, data);
  updateLiveDiagDom();
}

function uploadLiveDiagnostics(reason: string): void {
  const now = Date.now();
  if (now - liveDiagLastUploadAt < 1500) return;
  liveDiagLastUploadAt = now;
  const payload = liveDiag.uploadPayload(reason, liveSessionId ?? state.liveSessionId);
  liveDiagEvent("info", "diagnostics.upload", { reason, entries: (payload.entries as unknown[]).length, sessionId: payload.sessionId ?? null });
  void apiFetch("/voice-live/client-diagnostics", { method: "POST", body: JSON.stringify(payload) }).catch(() => {
    liveDiagEvent("warn", "diagnostics.upload_failed", { reason });
  });
}

async function acquireVoiceWakeLock(): Promise<void> {
  const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinel> } };
  if (!nav.wakeLock || document.visibilityState !== "visible") return;
  try {
    voiceWakeLock = await nav.wakeLock.request("screen");
  } catch {
    // Wake Lock is optional and may be denied by the browser.
  }
}

function releaseVoiceWakeLock(): void {
  const lock = voiceWakeLock;
  voiceWakeLock = null;
  void lock?.release().catch(() => undefined);
}

function setupVoiceMediaSession(): void {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: "Гриша — живой диалог", artist: "Гриша" });
    navigator.mediaSession.setActionHandler("pause", () => stopLiveVoice());
    navigator.mediaSession.setActionHandler("stop", () => stopLiveVoice());
  } catch {
    // Media Session is optional.
  }
}

const LIVE_STATUS_LABELS = {
  idle: "Живой диалог",
  connecting: "Подключаюсь…",
  listening: "Слушаю…",
  thinking: "Думаю…",
  speaking: "Отвечаю…",
  waiting_approval: "Жду подтверждения…",
  reconnecting: "Переподключаюсь…",
  error: "Ошибка голоса",
} as const;

function updateLiveDom(): void {
  updateLiveDiagDom();
  const label = document.getElementById("live-status-text");
  if (label) label.textContent = LIVE_STATUS_LABELS[state.liveStatus];
  const partial = document.getElementById("live-partial");
  if (partial) partial.textContent = state.livePartial;
  const meter = document.getElementById("live-meter-fill");
  if (meter) meter.style.transform = `scaleX(${Math.max(0.02, Math.min(1, state.liveMicLevel))})`;
  const tool = document.getElementById("live-tool-status");
  if (tool) tool.textContent = state.liveToolStatus ?? "";
}

function liveTransportOpen(): boolean {
  return liveRtcDc?.readyState === "open" || liveSocket?.readyState === WebSocket.OPEN;
}

function liveTransportBufferedAmount(): number {
  if (liveRtcDc) return liveRtcDc.bufferedAmount;
  return liveSocket?.bufferedAmount ?? 0;
}

function sendLiveJson(payload: Record<string, unknown>): void {
  const text = JSON.stringify(payload);
  const type = typeof payload.type === "string" ? payload.type : "unknown";
  const transport = liveRtcDc?.readyState === "open" ? "webrtc" : liveSocket?.readyState === WebSocket.OPEN ? "ws" : null;
  if (!transport) {
    liveDiagEvent("warn", "send.no_transport", { type, bytes: text.length });
    return;
  }
  if (type === "ping" || type === "pong") {
    liveDiagEvent("debug", "send.control", { type, transport });
  } else if (type === "audio.chunk") {
    if (Number(payload.seq) % 250 === 1) liveDiagEvent("debug", "send.audio_chunk", { transport, seq: payload.seq, bytes: text.length });
  } else {
    liveDiagEvent("info", "send.event", {
      type,
      transport,
      bytes: text.length,
      ...(typeof payload.seq === "number" ? { seq: payload.seq } : {}),
      ...(typeof payload.sessionId === "string" ? { sessionId: payload.sessionId } : {}),
      ...(typeof payload.lastSeq === "number" ? { lastSeq: payload.lastSeq } : {}),
      ...(typeof payload.reason === "string" ? { reason: payload.reason } : {}),
      ...(typeof payload.approvalId === "string" ? { approvalId: payload.approvalId } : {}),
    });
  }
  try {
    if (transport === "webrtc") liveRtcDc!.send(text);
    else liveSocket!.send(text);
  } catch (error) {
    liveDiagEvent("error", "send.failed", { type, transport, error });
  }
}

function sendLiveBinary(frame: ArrayBuffer): void {
  const transport = liveRtcDc?.readyState === "open" ? "webrtc" : liveSocket?.readyState === WebSocket.OPEN ? "ws" : null;
  if (!transport) {
    if (liveSeq % 250 === 1) liveDiagEvent("warn", "send.binary_no_transport", { seq: liveSeq, bytes: frame.byteLength });
    return;
  }
  try {
    if (transport === "webrtc") liveRtcDc!.send(frame);
    else liveSocket!.send(frame);
  } catch (error) {
    liveDiagEvent("error", "send.binary_failed", { seq: liveSeq, transport, error });
  }
}

function liveSessionStartPayload(): Record<string, unknown> {
  return {
    type: "session.start",
    protocolVersion: 3,
    mode: "hands_free",
    clientFeatures: { localVad: true, bargeIn: true, binaryAudio: true },
    ...(state.conversationId ? { conversationId: state.conversationId } : {}),
    dialogueMode: state.dialogueMode,
    audio: { format: "pcm_s16le", sampleRate: 16000, channels: 1, frameMs: 20 },
  };
}

function stopLivePlayback(): void {
  livePlayback.stop(60);
}

function triggerLiveBargeIn(reason: "speech" | "manual" = "speech"): void {
  if (!state.liveVoice) return;
  liveDiagEvent("info", "barge_in.triggered", { reason, status: state.liveStatus, partialLength: state.livePartial.length, transportOpen: liveTransportOpen() });
  livePlayback.stop(60);
  sendLiveJson({ type: "barge_in", reason });
  state.liveStatus = "listening";
  state.livePartial = "";
  state.activity = "Живой диалог: слушаю…";
  render();
}

function stopLiveVoice(): void {
  const wasActive = state.liveVoice;
  const hadTurnState = state.sending || state.turnId !== null;
  const endedSessionId = liveSessionId;
  liveDiagEvent("info", "live.stop", {
    wasActive,
    hadTurnState,
    sessionId: endedSessionId,
    lastSeq: liveLastSeq,
    status: state.liveStatus,
    reconnectAttempts: liveReconnectAttempts,
    transportOpen: liveTransportOpen(),
  });
  if (wasActive) uploadLiveDiagnostics("stopped");
  liveExplicitStop = true;
  if (liveReconnectTimer !== null) {
    clearTimeout(liveReconnectTimer);
    liveReconnectTimer = null;
  }
  liveReconnectAttempts = 0;
  state.liveVoice = false;
  state.liveStatus = "idle";
  state.livePartial = "";
  state.liveMicLevel = 0;
  state.liveApproval = null;
  state.liveToolStatus = null;
  state.liveArtifact = null;
  state.liveSessionId = null;
  state.liveLastSeq = 0;
  liveSessionId = null;
  liveLastSeq = 0;
  releaseVoiceWakeLock();
  liveSessionStarted = false;
  liveBinaryAudio = false;
  clearInterval(livePingTimer ?? undefined);
  livePingTimer = null;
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
  if (liveRtcDc) {
    const dc = liveRtcDc;
    liveRtcDc = null;
    try {
      if (dc.readyState === "open") dc.send(JSON.stringify({ type: "session.stop" }));
      dc.onmessage = null;
      dc.onclose = null;
      dc.close();
    } catch { /* ignore */ }
  }
  if (liveRtcPc) {
    const pc = liveRtcPc;
    liveRtcPc = null;
    try {
      pc.onconnectionstatechange = null;
      pc.close();
    } catch { /* ignore */ }
  }
  livePlayback.reset();
  if (liveAudioContext) {
    const ctx = liveAudioContext;
    liveAudioContext = null;
    livePlayback.attach(null);
    try { void ctx.close(); } catch { /* ignore */ }
  }
  liveExplicitStop = false;
  if (wasActive || hadTurnState) {
    updateStreamingDOM();
    render();
  }
}


function handleLiveMessage(raw: string): void {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (error) {
    liveDiagEvent("warn", "server.raw_invalid", { bytes: raw.length, error });
    return;
  }
  if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return;
  const record = parsed as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "";
  if (type === "ping") {
    sendLiveJson({ type: "pong" });
    return;
  }
  if (type === "pong") return;
  const recordSeq = typeof record.seq === "number" ? record.seq : null;
  const summary: Record<string, unknown> = { type, bytes: raw.length };
  for (const key of ["v", "seq", "turnId", "utteranceId", "status", "reason", "generation", "toolCallId", "name", "approvalId", "artifactId", "code", "retryable", "decision", "segmentId"]) {
    if (record[key] !== undefined) summary[key] = record[key];
  }
  if (typeof record.text === "string") summary.textLength = record.text.length;
  if (typeof record.text === "string" && ["transcript.final", "assistant.completed", "assistant.filler"].includes(type)) summary.textPreview = record.text.slice(0, 160);
  if (typeof record.message === "string") summary.message = record.message.slice(0, 240);
  liveDiagEvent(type === "tts.chunk" || type === "assistant.delta" ? "debug" : "info", "server.event", summary);
  if (recordSeq !== null && type !== "session.ready" && type !== "session.resumed") {
    if (recordSeq <= liveLastSeq) return;
    liveLastSeq = recordSeq;
    state.liveLastSeq = recordSeq;
  }
  if (type === "state" && typeof record.status === "string") {
    const status = record.status;
    if (status === "idle" || status === "listening" || status === "thinking" || status === "speaking" || status === "waiting_approval" || status === "reconnecting") {
      const changed = state.liveStatus !== status;
      state.liveStatus = status;
      if (changed) {
        updateLiveDom();
        if (status === "speaking" || status === "listening" || status === "waiting_approval") render();
      }
    }
    return;
  }
  if (type === "session.ready") {
    liveSessionStarted = true;
    liveExplicitStop = false;
    if (liveReconnectTimer !== null) {
      clearTimeout(liveReconnectTimer);
      liveReconnectTimer = null;
    }
    liveReconnectAttempts = 0;
    const features = record.features && typeof record.features === "object" ? record.features as Record<string, unknown> : {};
    liveBinaryAudio = features.binaryAudio === true;
    liveSessionId = typeof record.sessionId === "string" ? record.sessionId : liveSessionId;
    state.liveSessionId = liveSessionId;
    if (recordSeq !== null && recordSeq > liveLastSeq) {
      liveLastSeq = recordSeq;
      state.liveLastSeq = recordSeq;
    }
    state.liveVoice = true;
    state.liveStatus = "listening";
    state.livePartial = "";
    state.liveApproval = null;
    state.liveToolStatus = null;
    state.liveArtifact = null;
    state.activity = "Живой диалог: слушаю…";
    if (livePingTimer !== null) clearInterval(livePingTimer);
    livePingTimer = window.setInterval(() => sendLiveJson({ type: "ping" }), 15_000);
    render();
    toast("Живой диалог включён");
    return;
  }
  if (type === "session.resumed") {
    liveSessionStarted = true;
    liveReconnectAttempts = 0;
    if (liveReconnectTimer !== null) {
      clearTimeout(liveReconnectTimer);
      liveReconnectTimer = null;
    }
    if (typeof record.sessionId === "string") {
      liveSessionId = record.sessionId;
      state.liveSessionId = record.sessionId;
    }
    if (recordSeq !== null) {
      liveLastSeq = recordSeq;
      state.liveLastSeq = liveLastSeq;
    }
    state.liveVoice = true;
    state.liveStatus = state.liveApproval ? "waiting_approval" : "listening";
    state.activity = "Живой диалог: соединение восстановлено";
    updateLiveDom();
    render();
    toast("Живой диалог восстановлен");
    return;
  }
  if (type === "transcript.partial" && typeof record.text === "string") {
    state.livePartial = record.text;
    state.liveStatus = state.liveApproval ? "waiting_approval" : "listening";
    state.activity = `Распознаю: ${record.text}`;
    updateLiveDom();
    return;
  }
  if (type === "transcript.final" && typeof record.text === "string") {
    state.livePartial = record.text;
    state.liveStatus = "thinking";
    state.activity = `Вы: ${record.text}`;
    updateLiveDom();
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
    state.liveStatus = "thinking";
    state.liveToolStatus = null;
    updateLiveDom();
    return;
  }
  if (type === "assistant.delta" && typeof record.text === "string") {
    state.streamingText += record.text;
    state.liveStatus = "thinking";
    updateStreamingDOM();
    return;
  }
  if (type === "assistant.completed") {
    const text = typeof record.text === "string" ? record.text : "";
    if (state.liveVoice && !state.meta?.features.serverTts && text) queueSpeech(text);
    state.streamingText = "";
    state.sending = false;
    state.turnId = null;
    if (state.liveVoice && state.liveStatus !== "speaking") {
      state.liveStatus = "listening";
      state.activity = "Живой диалог: слушаю…";
    }
    void finishTurnRefresh();
    return;
  }
  if (type === "tts.chunk" && typeof record.audio === "string") {
    const generation = typeof record.generation === "number" ? record.generation : undefined;
    const turnId = typeof record.turnId === "string" ? record.turnId : "";
    const segmentId = typeof record.segmentId === "string" ? record.segmentId : "";
    const seq = typeof record.seq === "number" ? record.seq : 0;
    liveDiagEvent("debug", "tts.play_chunk", { turnId, segmentId, seq, generation, audioChars: record.audio.length, audioContextState: liveAudioContext?.state ?? "none" });
    if (state.liveStatus !== "speaking") {
      state.liveStatus = "speaking";
      render();
    }
    void livePlayback.play(record.audio, generation, () => {
      sendLiveJson({ type: "tts.played", turnId, segmentId, seq, completed: true });
    });
    return;
  }
  if (type === "tts.stop") {
    liveDiagEvent("info", "tts.playback_stop", { reason: record.reason, generation: record.generation });
    livePlayback.stop(60);
    if (typeof record.generation === "number") livePlayback.confirmStop(record.generation);
    state.liveStatus = state.liveApproval ? "waiting_approval" : "listening";
    state.livePartial = "";
    updateLiveDom();
    render();
    return;
  }
  if (type === "tts.done") {
    liveDiagEvent("info", "tts.playback_done", { turnId: record.turnId, generation: record.generation });
    state.liveStatus = state.liveApproval ? "waiting_approval" : "listening";
    state.activity = "Живой диалог: слушаю…";
    updateLiveDom();
    render();
    return;
  }
  if (type === "tool.started") {
    const name = typeof record.name === "string" ? record.name : "инструмент";
    state.liveToolStatus = `Выполняю: ${name}`;
    state.activity = `Инструмент: ${name}`;
    updateLiveDom();
    render();
    return;
  }
  if (type === "tool.progress") {
    const name = typeof record.name === "string" ? record.name : state.liveToolStatus ?? "инструмент";
    const status = typeof record.status === "string" ? record.status : "работаю";
    state.liveToolStatus = `${name}: ${status}`;
    updateLiveDom();
    return;
  }
  if (type === "tool.completed") {
    const name = typeof record.name === "string" ? record.name : "инструмент";
    state.liveToolStatus = `Готово: ${name}`;
    updateLiveDom();
    render();
    return;
  }
  if (type === "tool.failed") {
    const name = typeof record.name === "string" ? record.name : "инструмент";
    const error = typeof record.error === "string" ? record.error : "ошибка";
    state.liveToolStatus = `Ошибка ${name}: ${error}`;
    toast(state.liveToolStatus, "error");
    updateLiveDom();
    render();
    return;
  }
  if (type === "approval.required") {
    const approvalId = typeof record.approvalId === "string" ? record.approvalId : "";
    if (approvalId) {
      state.liveApproval = {
        approvalId,
        turnId: typeof record.turnId === "string" ? record.turnId : "",
        action: typeof record.action === "string" ? record.action : "tool",
        reason: typeof record.reason === "string" ? record.reason : "Требуется подтверждение",
        ...(typeof record.risk === "string" ? { risk: record.risk } : {}),
      };
      state.liveStatus = "waiting_approval";
      state.activity = "Живой диалог: жду подтверждения";
      updateLiveDom();
      render();
    }
    return;
  }
  if (type === "approval.updated") {
    const approvalId = typeof record.approvalId === "string" ? record.approvalId : "";
    if (!approvalId || state.liveApproval?.approvalId === approvalId) {
      state.liveApproval = null;
      if (state.liveStatus === "waiting_approval") state.liveStatus = "listening";
      updateLiveDom();
      render();
    }
    return;
  }
  if (type === "artifact.created") {
    const artifactId = typeof record.artifactId === "string" ? record.artifactId : "";
    if (artifactId) {
      state.liveArtifact = {
        artifactId,
        turnId: typeof record.turnId === "string" ? record.turnId : "",
        ...(typeof record.summary === "string" ? { summary: record.summary } : {}),
        ...(typeof record.kind === "string" ? { kind: record.kind } : {}),
      };
      render();
    }
    return;
  }
  if (type === "bot.interrupted") {
    state.activity = "Живой диалог: перебито";
    state.liveStatus = "listening";
    updateLiveDom();
    render();
    return;
  }
  if (type === "bot.false_interruption") {
    state.liveStatus = record.resumed === true ? "speaking" : "listening";
    state.activity = record.resumed === true ? "Живой диалог: продолжаю" : "Живой диалог: слушаю…";
    updateLiveDom();
    render();
    return;
  }
  if (type === "turn.ignored" || type === "turn.cancelled") {
    state.liveStatus = "listening";
    state.liveToolStatus = null;
    updateLiveDom();
    render();
    return;
  }
  if (type === "user_idle") {
    state.activity = "Живой диалог: ожидаю";
    return;
  }
  if (type === "user_waiting") {
    state.activity = "Живой диалог: жду выполнения";
    return;
  }
  if (type === "metrics") return;
  if (type === "error") {
    const code = typeof record.code === "string" ? record.code : "";
    const message = typeof record.message === "string" ? record.message : code || "Ошибка живого диалога";
    liveDiagEvent("error", "server.error", { code, message, retryable: record.retryable, sessionId: liveSessionId, lastSeq: liveLastSeq });
    uploadLiveDiagnostics(`server_error:${code || "unknown"}`);
    toast(message, "error");
    if (code === "session_not_found" || code === "session_expired" || code === "session_forbidden") {
      stopLiveVoice();
      return;
    }
    if (code !== "approval_not_pending" && code !== "approval_not_found" && code !== "session_not_started") {
      state.liveStatus = "error";
      updateLiveDom();
    }
    return;
  }
  if (type === "session.closed") {
    stopLiveVoice();
  }
}

function closeLiveTransportOnly(): void {
  if (liveSocket) {
    const ws = liveSocket;
    liveSocket = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try { ws.close(); } catch { /* ignore */ }
  }
  if (liveRtcDc) {
    const dc = liveRtcDc;
    liveRtcDc = null;
    dc.onopen = null;
    dc.onmessage = null;
    dc.onclose = null;
    try { dc.close(); } catch { /* ignore */ }
  }
  if (liveRtcPc) {
    const pc = liveRtcPc;
    liveRtcPc = null;
    pc.onconnectionstatechange = null;
    try { pc.close(); } catch { /* ignore */ }
  }
}

function handleLiveTransportLost(): void {
  if (!state.liveVoice || liveExplicitStop) return;
  liveDiagEvent("warn", "transport.lost", { sessionId: liveSessionId, lastSeq: liveLastSeq, status: state.liveStatus, reconnectAttempts: liveReconnectAttempts, explicitStop: liveExplicitStop });
  liveSessionStarted = false;
  if (!liveSessionId) {
    stopLiveVoice();
    return;
  }
  if (liveReconnectTimer !== null) return;
  state.liveStatus = "reconnecting";
  state.activity = "Живой диалог: переподключаюсь…";
  updateLiveDom();
  render();
  const attempt = liveReconnectAttempts;
  if (attempt >= 5) {
    liveDiagEvent("error", "reconnect.exhausted", { sessionId: liveSessionId, attempts: liveReconnectAttempts });
    uploadLiveDiagnostics("reconnect_exhausted");
    stopLiveVoice();
    toast("Не удалось восстановить живой диалог", "error");
    return;
  }
  liveReconnectAttempts += 1;
  const delay = Math.min(5000, 400 * 2 ** attempt);
  liveDiagEvent("info", "reconnect.scheduled", { attempt: liveReconnectAttempts, delayMs: delay, sessionId: liveSessionId, lastSeq: liveLastSeq });
  liveReconnectTimer = window.setTimeout(() => {
    liveReconnectTimer = null;
    if (!state.liveVoice || !liveSessionId || liveExplicitStop) return;
    liveDiagEvent("info", "reconnect.attempt", { sessionId: liveSessionId, lastSeq: liveLastSeq, attempt: liveReconnectAttempts });
    closeLiveTransportOnly();
    void openLiveTransport(true).then(() => {
      liveDiagEvent("info", "reconnect.transport_open", { sessionId: liveSessionId });
    }).catch((error: unknown) => {
      liveDiagEvent("warn", "reconnect.transport_failed", { error, sessionId: liveSessionId });
      if (state.liveVoice) handleLiveTransportLost();
    });
  }, delay);
}

async function openLiveTransport(resume: boolean): Promise<void> {
  const useWebRtc = Boolean(state.meta?.features.webrtcVoice && typeof RTCPeerConnection !== "undefined");
  const resumePayload = resume && liveSessionId
    ? { type: "session.resume", sessionId: liveSessionId, lastSeq: liveLastSeq }
    : liveSessionStartPayload();
  liveDiagEvent("info", "transport.open_start", {
    resume,
    transport: useWebRtc ? "webrtc" : "ws",
    sessionId: liveSessionId,
    lastSeq: liveLastSeq,
    protocol: location.protocol,
    host: location.host,
    apiBase: API_BASE,
    secureContext: globalThis.isSecureContext,
    mediaDevices: Boolean(navigator.mediaDevices),
  });
  if (useWebRtc) {
    const capabilities = await apiFetch<{ iceServers?: RTCIceServer[] }>("/voice-live/capabilities").catch((error: unknown) => {
      liveDiagEvent("warn", "webrtc.capabilities_failed", { error });
      return { iceServers: [] };
    });
    liveDiagEvent("info", "webrtc.capabilities", { iceServers: capabilities.iceServers?.length ?? 0 });
    const pc = new RTCPeerConnection({ iceServers: capabilities.iceServers ?? [] });
    liveRtcPc = pc;
    const dc = pc.createDataChannel("griha-live", { ordered: true });
    liveRtcDc = dc;
    const open = Promise.withResolvers<void>();
    const timeout = window.setTimeout(() => open.reject(new Error("WebRTC канал не открылся")), 10_000);
    dc.onopen = () => {
      clearTimeout(timeout);
      liveDiagEvent("info", "webrtc.datachannel_open", { sessionId: liveSessionId, resume });
      liveBinaryAudio = true;
      sendLiveJson(resumePayload);
      open.resolve();
    };
    dc.onmessage = (event) => {
      if (typeof event.data === "string") handleLiveMessage(event.data);
    };
    dc.onclose = () => {
      liveDiagEvent("warn", "webrtc.datachannel_close", { isCurrent: liveRtcDc === dc, sessionId: liveSessionId });
      if (liveRtcDc === dc) {
        liveRtcDc = null;
        handleLiveTransportLost();
      }
    };
    dc.onerror = (event) => {
      liveDiagEvent("error", "webrtc.datachannel_error", { event: String(event), sessionId: liveSessionId });
    };
    pc.onconnectionstatechange = () => {
      liveDiagEvent("info", "webrtc.connection_state", { state: pc.connectionState, iceState: pc.iceConnectionState, signalingState: pc.signalingState });
      if ((pc.connectionState === "failed" || pc.connectionState === "closed") && liveRtcPc === pc) {
        liveRtcPc = null;
        liveRtcDc = null;
        handleLiveTransportLost();
      }
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const iceReady = Promise.withResolvers<void>();
    if (pc.iceGatheringState === "complete") {
      iceReady.resolve();
    } else {
      const timer = window.setTimeout(iceReady.resolve, 2500);
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") {
          clearTimeout(timer);
          iceReady.resolve();
        }
      }, { once: true });
    }
    await iceReady.promise;
    liveDiagEvent("info", "webrtc.ice_gathered", { iceGatheringState: pc.iceGatheringState, localSdpLength: pc.localDescription?.sdp?.length ?? 0 });
    const res = await apiFetch<{ sdp: string }>("/voice-live/webrtc/offer", {
      method: "POST",
      body: JSON.stringify({
        type: "offer",
        sdp: pc.localDescription?.sdp ?? "",
        ...(state.conversationId ? { conversationId: state.conversationId } : {}),
        dialogueMode: state.dialogueMode,
      }),
    });
    liveDiagEvent("info", "webrtc.offer_accepted", { remoteSdpLength: res.sdp?.length ?? 0 });
    await pc.setRemoteDescription({ type: "answer", sdp: res.sdp });
    await open.promise;
    liveDiagEvent("info", "transport.open_done", { transport: "webrtc", resume, sessionId: liveSessionId });
    return;
  }
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${protocol}//${location.host}${API_BASE}/voice/live`;
  liveDiagEvent("info", "ws.connecting", { url: wsUrl, resume });
  const ws = new WebSocket(wsUrl);
  liveSocket = ws;
  const open = Promise.withResolvers<void>();
  const timeout = window.setTimeout(() => open.reject(new Error("Сервер живого голоса не ответил")), 5000);
  ws.addEventListener("open", () => {
    clearTimeout(timeout);
    liveDiagEvent("info", "ws.open", { resume, sessionId: liveSessionId, lastSeq: liveLastSeq });
    ws.send(JSON.stringify(resumePayload));
    open.resolve();
  }, { once: true });
  ws.addEventListener("error", (event) => {
    clearTimeout(timeout);
    liveDiagEvent("error", "ws.error", { readyState: ws.readyState, url: wsUrl, event: String(event), sessionId: liveSessionId });
    open.reject(new Error("Ошибка соединения живого голоса"));
  }, { once: true });
  ws.onmessage = (event) => { if (typeof event.data === "string") handleLiveMessage(event.data); };
  ws.onclose = (event) => {
    liveDiagEvent("warn", "ws.close", { code: event.code, reason: event.reason, wasClean: event.wasClean, isCurrent: liveSocket === ws, sessionId: liveSessionId, lastSeq: liveLastSeq });
    if (liveSocket === ws) {
      liveSocket = null;
      handleLiveTransportLost();
    }
  };
  await open.promise;
  liveDiagEvent("info", "transport.open_done", { transport: "ws", resume, sessionId: liveSessionId });
}

async function startLiveVoice(): Promise<void> {
  liveDiagEvent("info", "live.start_requested", {
    realtimeVoice: state.meta?.features.realtimeVoice ?? null,
    webrtcVoice: state.meta?.features.webrtcVoice ?? null,
    serverTts: state.meta?.features.serverTts ?? null,
    liveStt: state.meta?.features.liveStt ?? null,
    conversationId: state.conversationId,
    dialogueMode: state.dialogueMode,
    halfDuplex: state.liveHalfDuplex,
    userAgent: navigator.userAgent,
    visibility: document.visibilityState,
    secureContext: globalThis.isSecureContext,
    hasMediaDevices: Boolean(navigator.mediaDevices?.getUserMedia),
    hasAudioWorklet: "AudioWorkletNode" in window,
    hasWebSocket: "WebSocket" in window,
    hasWebRtc: "RTCPeerConnection" in window,
  });
  if (!state.meta?.features.realtimeVoice) {
    liveDiagEvent("error", "live.start_blocked", { reason: "realtime_voice_disabled" });
    toast("Живой диалог выключен на сервере (GRIHA_SECRETARY_REALTIME=1)", "error");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !("AudioWorkletNode" in window) || (!("WebSocket" in window) && !("RTCPeerConnection" in window))) {
    liveDiagEvent("error", "live.start_blocked", { reason: "browser_unsupported" });
    toast("Живой диалог не поддерживается этим браузером", "error");
    return;
  }
  cleanupVoice();
  try {
    const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const AudioCtor = w.AudioContext ?? w.webkitAudioContext;
    if (!AudioCtor) {
      liveDiagEvent("error", "live.start_blocked", { reason: "audio_context_unavailable" });
      toast("AudioContext недоступен", "error");
      return;
    }
    const ctx = new AudioCtor();
    liveAudioContext = ctx;
    ctx.onstatechange = () => liveDiagEvent("info", "audio.context_state", { state: ctx.state, sampleRate: ctx.sampleRate });
    livePlayback.attach(ctx);
    void ctx.resume().catch((error: unknown) => liveDiagEvent("warn", "audio.resume_failed", { error }));
    liveDiagEvent("info", "audio.context_created", { state: ctx.state, sampleRate: ctx.sampleRate });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      liveDiagEvent("error", "media.get_user_media_failed", { error });
      uploadLiveDiagnostics("microphone_error");
      throw error;
    }
    liveMediaStream = stream;
    liveDiagEvent("info", "media.stream_acquired", {
      tracks: stream.getAudioTracks().map((track) => ({ label: track.label, enabled: track.enabled, muted: track.muted, readyState: track.readyState, settings: track.getSettings?.() ?? null })),
    });
    liveSeq = 0;
    liveSessionStarted = false;
    liveBinaryAudio = false;
    liveSocket = null;
    liveRtcPc = null;
    liveRtcDc = null;
    liveSessionId = null;
    liveLastSeq = 0;
    liveReconnectAttempts = 0;
    liveExplicitStop = false;
    state.liveApproval = null;
    state.liveToolStatus = null;
    state.liveArtifact = null;
    state.liveSessionId = null;
    state.liveLastSeq = 0;
    state.liveVoice = true;
    state.liveStatus = "connecting";
    state.activity = "Живой диалог: подключаюсь…";
    await openLiveTransport(false);
    if (!state.liveVoice) return;
    const workletUrl = new URL("live-pcm-worklet.js", location.href).href;
    liveDiagEvent("info", "audio.worklet_loading", { url: workletUrl });
    await ctx.audioWorklet.addModule(toTrustedScriptUrl(workletUrl));
    liveDiagEvent("info", "audio.worklet_loaded", { url: workletUrl });
    if (!state.liveVoice) return;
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
    node.port.onmessageerror = (event) => liveDiagEvent("error", "audio.worklet_message_error", { event: String(event) });
    node.port.onmessage = (event) => {
      const data = event.data as ArrayBuffer | { pcm?: ArrayBuffer; level?: number; speech?: boolean } | null;
      const buffer = data instanceof ArrayBuffer ? data : data?.pcm;
      if (!(buffer instanceof ArrayBuffer)) return;
      const level = data && !(data instanceof ArrayBuffer) && typeof data.level === "number" ? data.level : 0;
      const speech = data && !(data instanceof ArrayBuffer) && data.speech === true;
      state.liveMicLevel = Math.max(0, Math.min(1, level));
      const meter = document.getElementById("live-meter-fill");
      if (meter) meter.style.transform = `scaleX(${Math.max(0.02, state.liveMicLevel)})`;
      if (state.liveVoice && state.liveStatus === "speaking" && !state.liveHalfDuplex && speech && level > 0.05) {
        triggerLiveBargeIn("speech");
        return;
      }
      if (!liveTransportOpen() || !liveSessionStarted) return;
      if (state.liveHalfDuplex && state.liveStatus === "speaking") return;
      if (liveTransportBufferedAmount() > 64 * 1024) return;
       liveSeq++;
       if (liveSeq === 1 || liveSeq % 250 === 0) liveDiagEvent("debug", "audio.frame", { seq: liveSeq, bytes: buffer.byteLength, level, speech, binary: liveBinaryAudio, status: state.liveStatus });
       if (liveBinaryAudio) sendLiveBinary(encodeLiveAudioFrame(liveSeq, buffer));
       else sendLiveJson({ type: "audio.chunk", seq: liveSeq, pcm: bytesToBase64(new Uint8Array(buffer)), sampleRate: 16000 });
    };
    void acquireVoiceWakeLock();
    setupVoiceMediaSession();
    liveDiagEvent("info", "live.start_transport_ready", { sessionId: liveSessionId, state: state.liveStatus, binary: liveBinaryAudio });
    render();
  } catch (error) {
    liveDiagEvent("error", "live.start_failed", { error, sessionId: liveSessionId });
    uploadLiveDiagnostics("start_failed");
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
  writeDraft(draftKey(state.conversationId, state.activeRoomId), text);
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
  const res = await apiFetch<{ query: string; total: number; groups: SearchGroups; filters?: Record<string, unknown>; items?: Array<Record<string, unknown>> }>(`/search?q=${encodeURIComponent(query)}`);
  state.searchResults = { query: res.query, total: res.total, groups: res.groups, ...(res.filters ? { filters: res.filters as NonNullable<SearchResults["filters"]> } : {}), ...(res.items ? { items: res.items } : {}) };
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

let badgeErrorReported = false;

function refreshAppBadge(): void {
  void setAppBadge(state.notificationBadgeCount).then((result) => {
    if (!result.ok && !badgeErrorReported) {
      badgeErrorReported = true;
      reportPushTelemetry({
        event: "badge_error",
        reason: result.reason ?? "unknown",
        badgeCount: state.notificationBadgeCount,
        baseUrl: API_BASE,
      });
    }
  });
}

async function loadApprovals(): Promise<void> {
  const res = await apiFetch<{ approvals: ApprovalItem[] }>("/approvals");
  state.approvals = res.approvals;
  refreshAppBadge();
}

async function loadInbox(): Promise<void> {
  const res = await apiFetch<{
    items: AppState["inboxItems"];
    approvals: AppState["inboxApprovals"];
    counts: AppState["inboxCounts"];
  }>("/inbox");
  state.inboxItems = res.items;
  state.inboxApprovals = res.approvals;
  state.inboxCounts = res.counts;
  refreshAppBadge();
}

interface PushSummaryResponse {
  badgeCount: number;
  unreadMessages?: number;
  unreadOtherNotifications?: number;
  rooms?: Array<{ roomId: string; unreadCount: number }>;
}

function applyNotificationSummary(summary: PushSummaryResponse, broadcast = true): void {
  state.notificationBadgeCount = Number.isFinite(summary.badgeCount) ? Math.max(0, Math.floor(summary.badgeCount)) : 0;
  const rooms = Array.isArray(summary.rooms) ? summary.rooms : null;
  state.notificationSummaryRooms = rooms ?? [];
  if (rooms) {
    const byRoom = new Map(rooms.map((room) => [room.roomId, Math.max(0, Math.floor(room.unreadCount))]));
    for (const room of state.rooms) {
      room.unreadCount = byRoom.get(room.id) ?? 0;
    }
    if (state.activeRoom) state.activeRoom.unreadCount = byRoom.get(state.activeRoom.id) ?? 0;
  }
  refreshAppBadge();
  if (broadcast) {
    try {
      readBroadcast?.postMessage({ type: "summary", summary });
    } catch {
      // BroadcastChannel is optional.
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.controller?.postMessage({ type: "griha-badge-update", badgeCount: state.notificationBadgeCount });
    }
  }
}

function setupNotificationSync(): void {
  if ("BroadcastChannel" in window && !readBroadcast) {
    try {
      readBroadcast = new BroadcastChannel("griha-read-state");
      readBroadcast.onmessage = (event: MessageEvent) => {
        const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : null;
        if (data?.type === "summary" && data.summary && typeof data.summary === "object") {
          applyNotificationSummary(data.summary as PushSummaryResponse, false);
        }
      };
    } catch {
      readBroadcast = null;
    }
  }
  if (!notificationEvents && state.online) {
    try {
      notificationEvents = new EventSource(`${API_BASE}/push/events`);
      notificationEvents.addEventListener("summary.updated", (event) => {
        try {
          const summary = JSON.parse((event as MessageEvent).data) as PushSummaryResponse;
          applyNotificationSummary(summary, false);
        } catch {
          // ignore malformed event
        }
      });
      notificationEvents.onerror = () => {
        // EventSource reconnects automatically; focus/visibility refresh remains a fallback.
      };
    } catch {
      notificationEvents = null;
    }
  }
}

function isReadingVisible(): boolean {
  return document.visibilityState === "visible" && state.online;
}

let lastConversationReadSignature = "";
let conversationReadSeq = 0;

async function markConversationReadIfNeeded(force = false): Promise<void> {
  if (state.screen !== "chat" || state.activeRoomId) return;
  // Shared group chats (without a room) don't produce personal chat notifications/badge items.
  if (activeConversation()?.kind === "group" && !activeConversation()?.roomKey) return;
  const conversationId = state.conversationId;
  if (!conversationId || !isReadingVisible()) return;
  const newest = state.messages[state.messages.length - 1];
  const signature = `${conversationId}:${state.messages.length}:${newest?.id ?? ""}:${newest?.turnId ?? ""}`;
  if (!force && signature === lastConversationReadSignature) return;
  lastConversationReadSignature = signature;
  const seq = ++conversationReadSeq;
  try {
    const res = await apiFetch<{ ok: boolean; badgeCount?: number; summary?: PushSummaryResponse }>(`/chat/${encodeURIComponent(conversationId)}/read`, {
      method: "POST",
      body: JSON.stringify({ source: "chat_open" }),
    });
    if (state.conversationId !== conversationId || seq !== conversationReadSeq) return;
    if (res.summary) applyNotificationSummary(res.summary);
    else await refreshNotificationBadge();
  } catch {
    // best effort; next visibility/focus refresh will retry
  }
}

async function postRoomRead(roomId: string, payload: { upToSeq?: number; messageIds?: string[]; source?: string }): Promise<void> {
  try {
    const res = await apiFetch<{ ok: boolean; lastReadSeq?: number; summary?: PushSummaryResponse }>(`/rooms/${encodeURIComponent(roomId)}/read`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (res.summary) applyNotificationSummary(res.summary);
    else await refreshNotificationBadge();
    const fullRead = payload.messageIds === undefined;
    if (fullRead) {
      if (state.activeRoom?.id === roomId) state.activeRoom.unreadCount = 0;
      const room = state.rooms.find((item) => item.id === roomId);
      if (room) room.unreadCount = 0;
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.controller?.postMessage({ type: "griha-close-notification", tag: `room:${roomId}` });
      }
    }
  } catch {
    // best effort; next visibility/focus refresh will retry
  }
}

async function refreshNotificationBadge(): Promise<void> {
  try {
    const res = await apiFetch<PushSummaryResponse>("/push/summary");
    applyNotificationSummary(res);
  } catch {
    // Badge is best-effort; keep the previous value.
  }
}

async function markNotificationRead(id: string): Promise<void> {
  try {
    const res = await apiFetch<{ ok: boolean; summary?: PushSummaryResponse }>(`/push/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
    const item = state.notifications.find((notification) => notification.id === id);
    if (item) item.readAt = new Date().toISOString();
    if (res.summary) applyNotificationSummary(res.summary);
    else await refreshNotificationBadge();
  } catch {
    // best effort
  }
  render();
}

async function markAllNotificationsRead(): Promise<void> {
  try {
    const res = await apiFetch<{ ok: boolean; summary?: PushSummaryResponse }>("/push/notifications/read-all", { method: "POST" });
    const now = new Date().toISOString();
    for (const notification of state.notifications) notification.readAt = notification.readAt ?? now;
    if (res.summary) applyNotificationSummary(res.summary);
    else await refreshNotificationBadge();
    if (state.activeRoom) state.activeRoom.unreadCount = 0;
    for (const room of state.rooms) room.unreadCount = 0;
  } catch {
    // best effort
  }
  render();
}

function markVisibleRoomReadIfNeeded(): void {
  if (!state.activeRoomId || !isReadingVisible() || !state.chatPinnedToBottom) return;
  const roomId = state.activeRoomId;
  const seq = state.roomLastEventSeq;
  void postRoomRead(roomId, { ...(seq !== null ? { upToSeq: seq } : {}), source: "room_open" });
}

function markVisibleThreadRead(): void {
  if (!state.activeRoomId || !state.roomThread || !isReadingVisible()) return;
  const currentUserId = state.me?.user.id;
  const replyIds = state.roomThread.replies
    .filter((reply) => reply.role !== "system" && reply.role !== "tool" && reply.authorId !== currentUserId)
    .map((reply) => reply.id);
  if (replyIds.length === 0) return;
  const key = `${state.activeRoomId}:${state.roomThread.rootId}:${replyIds.join(",")}`;
  if (key === lastThreadReadKey) return;
  lastThreadReadKey = key;
  void postRoomRead(state.activeRoomId, { messageIds: replyIds, source: "thread_open" });
}

function queueViewportRead(messageId: string): void {
  if (!state.activeRoomId || !isReadingVisible()) return;
  const message = state.messages.find((item) => item.id === messageId);
  if (!message || message.authorId === state.me?.user.id || message.role === "system" || message.role === "tool") return;
  if (pendingReadRoomId && pendingReadRoomId !== state.activeRoomId) {
    pendingReadMessageIds = new Set();
    pendingReadRoomId = null;
  }
  pendingReadRoomId = state.activeRoomId;
  pendingReadMessageIds.add(messageId);
  if (pendingReadTimer !== null) return;
  pendingReadTimer = window.setTimeout(() => {
    pendingReadTimer = null;
    const roomId = pendingReadRoomId;
    const ids = [...pendingReadMessageIds];
    pendingReadRoomId = null;
    pendingReadMessageIds = new Set();
    if (!roomId || ids.length === 0 || !isReadingVisible() || state.activeRoomId !== roomId) return;
    void postRoomRead(roomId, { messageIds: ids, source: "viewport" });
  }, 350);
}

function setupRoomReadObserver(): void {
  roomReadObserver?.disconnect();
  roomReadObserver = null;
  if (!state.activeRoomId || typeof IntersectionObserver === "undefined") return;
  const elements = Array.from(document.querySelectorAll<HTMLElement>("#message-list .msg[data-message-id]"));
  if (elements.length === 0) return;
  roomReadObserver = new IntersectionObserver((entries) => {
    if (!isReadingVisible()) return;
    for (const entry of entries) {
      if (entry.isIntersecting) {
        const messageId = (entry.target as HTMLElement).dataset.messageId;
        if (messageId) queueViewportRead(messageId);
      }
    }
  }, { threshold: 0.5 });
  for (const el of elements) roomReadObserver.observe(el);
}

let actionCenterClient: ActionCenterClient | null = null;
function getActionCenterClient(): ActionCenterClient {
  if (!actionCenterClient) actionCenterClient = new ActionCenterClient(apiFetch);
  return actionCenterClient;
}

async function loadActionCenter(): Promise<void> {
  state.actionCenterLoading = true;
  try {
    state.actionCenter = await getActionCenterClient().load();
    state.artifacts = state.actionCenter.artifacts;
  } finally {
    state.actionCenterLoading = false;
  }
}

async function loadRunDetail(runId: string): Promise<void> {
  state.selectedRunLoading = true;
  try {
    const res = await getActionCenterClient().getRun(runId);
    state.selectedRun = { ...res.run, nodes: res.nodes, effects: res.effects };
    state.selectedRunId = runId;
  } finally {
    state.selectedRunLoading = false;
  }
}

async function openRunDetail(runId: string): Promise<void> {
  state.selectedRunId = runId;
  state.selectedRun = null;
  await openScreen("run-detail");
}

async function loadArtifactsList(): Promise<void> {
  const res = await getActionCenterClient().listArtifacts(100);
  state.artifacts = res.artifacts;
}

async function showArtifact(id: string): Promise<void> {
  const res = await getActionCenterClient().getArtifact(id);
  openOverlay({
    id: "artifact-preview",
    title: "Артефакт",
    kind: "dialog",
    content: artifactPreviewHtml({
      artifact: res.artifact,
      ...(res.text !== undefined ? { text: res.text } : {}),
      onList: true,
      apiBase: API_BASE,
    }),
  });
}

async function deleteArtifact(id: string): Promise<void> {
  await getActionCenterClient().deleteArtifact(id);
  toast("Артефакт удалён");
}

async function createKernelRun(toolName: string): Promise<void> {
  try {
    const res = await getActionCenterClient().createRun({
      workflowName: `Manual ${toolName}`,
      nodes: [{ id: "step_1", kind: "tool", toolName, input: {} }],
    });
    toast(`Запуск создан: ${res.run.runId.slice(0, 12)}`);
    await loadActionCenter();
    render();
  } catch (error) {
    toast(errorText(error), "error");
  }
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

/** R-33: role-UI — a screen is shown only when the user's effective capabilities allow it. */
function canUse(capability?: string | string[]): boolean {
  if (!capability) return true;
  const caps = state.me?.capabilities ?? [];
  if (caps.includes("*")) return true;
  const list = Array.isArray(capability) ? capability : [capability];
  return list.some((cap) => caps.includes(cap));
}

const NAV: Array<{ screen: Screen; label: string; icon: string; capability?: string | string[] }> = [
  // Порядок как в прототипе v9: Чат · Календарь · Задачи · Память, дальше Комнаты и служебные.
  // Личный чат: полный "chat" или узкая personal_chat (выдаётся галочкой «Дать доступ к личному чату»).
  { screen: "chat", label: "Чат", icon: "chat", capability: ["chat", "personal_chat"] },
  { screen: "calendar", label: "Календарь", icon: "calendar", capability: ["tasks", "rooms"] },
  { screen: "tasks", label: "Задачи", icon: "tasks", capability: "tasks" },
  { screen: "memory", label: "Память", icon: "memory", capability: "memory.read" },
  { screen: "rooms", label: "Комнаты", icon: "users", capability: "rooms" },
  { screen: "more", label: "Ещё", icon: "more" },
  { screen: "settings", label: "Настройки", icon: "settings" },
];

/** R-33: keep the user on a screen their effective capabilities allow (member → rooms). */
function ensureAllowedScreen(): void {
  const current = NAV.find((item) => item.screen === state.screen);
  if (!current || canUse(current.capability)) return;
  const fallback = NAV.find((item) => item.capability !== undefined && canUse(item.capability));
  state.screen = fallback?.screen ?? "settings";
}

function navButtonsHtml(placement: "bottom" | "sidebar" = "bottom"): string {
  const items = NAV.filter((item) => canUse(item.capability));
  const buttons: Array<{ screen: string; html: string }> = items.map((item) => {
    const peopleActive = item.screen === "rooms" && state.roomsTab === "people" && isTenantAdminUser();
    const active =
      (state.screen === item.screen && !(placement === "sidebar" && peopleActive)) ||
      (item.screen === "more" &&
        ["providers", "widgets", "approvals", "inbox", "jobs", "connectors", "environments", "skills", "finance", "members", "assignments", "search", "digest", "traces", "automations", "plans", "governance", "workspace-ops", "devices", "host", "workflows", "action-center", "run-detail", "artifacts", "design"].includes(state.screen));
    return { screen: item.screen, html: `<button class="${active ? "active" : ""}" data-action="nav" data-screen="${item.screen}">${icon(item.icon)}<span>${esc(item.label)}</span></button>` };
  });
  if (placement === "sidebar" && isTenantAdminUser() && canUse("rooms")) {
    const people = `<button class="${state.screen === "rooms" && state.roomsTab === "people" ? "active" : ""}" data-action="nav-people">${icon("users")}<span>Люди</span></button>`;
    const roomsIndex = buttons.findIndex((button) => button.screen === "rooms");
    if (roomsIndex >= 0) buttons.splice(roomsIndex + 1, 0, { screen: "people", html: people });
    else buttons.push({ screen: "people", html: people });
  }
  return buttons.map((button) => button.html).join("");
}

function taskDetailOverlayHtml(): string {
  if (!state.taskDetailId || !isFlagEnabled("design2027")) return "";
  const task = state.tasks.find((item) => item.id === state.taskDetailId);
  if (!task) return "";
  return taskDetailHtml({
    id: task.id,
    title: task.title,
    status: task.status,
    ...(task.details ? { details: task.details } : {}),
    ...(task.dueAt ? { dueDate: task.dueAt.slice(0, 10) } : {}),
    tab: state.taskDetailTab,
  });
}

function inspectorHtml(): string {
  const conversation = state.conversations.find((item) => item.id === state.conversationId);
  const approvalCount = state.approvals.filter((item) => item.status === "pending").length;
  const quickActions = [
    canUse("chat") ? `<button class="btn small sec" data-action="open-search">Поиск</button>` : "",
    canUse("approvals.read") ? `<button class="btn small sec" data-action="nav" data-screen="approvals">Подтверждения${approvalCount ? ` · ${approvalCount}` : ""}</button>` : "",
  ].join("");
  const day = selectedCalendarDay();
  const today = state.calendar?.today ?? day.date;
  const designInv = isFlagEnabled("design2027");
  const sourcesHtml = designInv && state.screen === "calendar"
    ? calendarSourcesHtml(state.calendarSources ?? EMPTY_CALENDAR_SOURCES, state.calendarSourcesForm)
    : undefined;
  if (designInv && state.activeRoomId) {
    const members = state.roomMembers ?? [];
    const names = members.slice(0, 5).map((m) => m.displayName || m.userId).join(", ");
    const tickPending = `<span class="tick pending" aria-label="Отправляется"><svg viewBox="0 0 24 14" aria-hidden="true"><path d="M1 7l4.5 4.5L13 4"/></svg></span>`;
    const tickSingle = `<span class="tick single" aria-label="Доставлено"><svg viewBox="0 0 24 14" aria-hidden="true"><path d="M1 7l4.5 4.5L13 4"/></svg></span>`;
    const tickRead = `<span class="tick read" aria-label="Прочитано"><svg viewBox="0 0 24 14" aria-hidden="true"><path d="M1 7l4.5 4.5L13 4"/><path d="M8 11.5L14.5 5"/></svg></span>`;
    const taskStatus = (status: string): string => status === "done" ? "ok" : status === "declined" || status === "cancelled" ? "err" : status === "open" ? "warn" : "neu";
    const taskLabel = (status: string): string => status === "done" ? "готово" : status === "in_progress" ? "в работе" : status === "open" ? "ждёт" : status;
    const tasksCard = state.roomTasks.length
      ? state.roomTasks.slice(0, 4).map((task) => `<div class="kv"><span>${esc(task.title)}</span><span class="pill ${taskStatus(task.status)}">${esc(taskLabel(task.status))}</span></div>`).join("")
      : `<div class="insp-empty">Задач в комнате нет</div>`;
    return `<aside class="app-inspector insp" aria-label="Инспектор">
      <div><div class="lbl">Комната</div><div class="card"><b>${esc(members.length)} ${members.length === 1 ? "участник" : members.length > 1 && members.length < 5 ? "участника" : "участников"}</b><small>${esc(names)}${names ? " · " : ""}+ Гриша</small></div></div>
      <div><div class="lbl">Какие галочки</div><div class="card">
        <div class="kv"><span>Отправляется</span>${tickPending}</div>
        <div class="kv"><span>Доставлено</span>${tickSingle}</div>
        <div class="kv"><span>Прочитано</span>${tickRead}</div>
      </div></div>
      <div><div class="lbl">Задачи комнаты</div><div class="card">${tasksCard}</div></div>
    </aside>`;
  }
  if (designInv && state.screen === "calendar") {
    const stats = calendarStats(calendarDayViews());
    const next = day.items.find((item) => item.startsAt);
    const countLabel = `${day.items.length} ${day.items.length === 1 ? "событие" : day.items.length > 1 && day.items.length < 5 ? "события" : "событий"}`;
    return `<aside class="app-inspector insp" aria-label="Инспектор">
      <div>${sourcesHtml ?? ""}</div>
      <div><div class="lbl">Неделя</div><div class="card">
        <div class="kv"><span>Встреч</span><span>${esc(stats.events)}</span></div>
        <div class="kv"><span>Задач с дедлайном</span><span>${esc(stats.tasksWithDue)}</span></div>
        <div class="kv"><span>Напоминаний</span><span>${esc(stats.reminders)}</span></div>
      </div></div>
      <div><div class="lbl">Кнопка «Сегодня» в шапке</div><div class="card">
        <b>${esc(countLabel)}</b><small>${next ? `Ближайшее — ${esc(next.title)} в ${esc(formatTime(next.startsAt))}.` : "На сегодня событий нет."} Нажатие открывает календарь на сегодня.</small>
      </div></div>
    </aside>`;
  }
  const roomTasks = designInv && state.roomTasks.length
    ? state.roomTasks
    : state.tasks.slice(0, 6);
  return inspectorViewHtml({
    day,
    today,
    actions: state.recentActions,
    context: {
      title: conversation?.title ?? (state.activeRoomId ? "Комната" : "Личный чат"),
      messages: state.messages.length,
      mode: state.dialogueMode,
      ...(state.roomMembers?.length ? { participants: state.roomMembers.length } : {}),
    },
    ...(designInv ? {} : { quickActions }),
    ...(sourcesHtml ? { sourcesHtml } : {}),
    ...(state.activeRoomId && designInv
      ? {
          roomPanel: roomPanelHtml({
            members: (state.roomMembers ?? []).map((member) => ({ name: member.displayName || "Без имени", ...(member.role ? { role: member.role } : {}) })),
            tasks: roomTasks.map((task) => {
              const due = "dueDate" in task ? task.dueDate : "dueAt" in task ? (task as { dueAt?: string }).dueAt : undefined;
              return { id: task.id, title: task.title, status: task.status, ...(due ? { dueDate: String(due).slice(0, 10) } : {}) };
            }),
          }),
        }
      : {}),
  });
}

function sidebarHtml(): string {
  if (isFlagEnabled("design2027")) {
    const user = state.me?.user;
    const roleLabel = user?.role === "owner" ? "owner" : user?.role === "admin" ? "admin" : user?.role ?? "member";
    const initials = (user?.displayName ?? "Г").trim().slice(0, 1).toUpperCase() || "Г";
    const items = NAV.filter((item) => canUse(item.capability));
    const primaryScreens = ["chat", "calendar", "tasks", "memory"];
    const isActive = (screen: Screen): boolean =>
      state.screen === screen ||
      (screen === "more" && ["providers", "widgets", "approvals", "inbox", "jobs", "connectors", "environments", "skills", "finance", "members", "assignments", "search", "digest", "traces", "automations", "plans", "governance", "workspace-ops", "devices", "host", "workflows", "action-center", "run-detail", "artifacts", "design"].includes(state.screen));
    const navButton = (item: (typeof NAV)[number]): string =>
      `<button class="${isActive(item.screen) ? "active" : ""}" data-action="nav" data-screen="${item.screen}">${icon(item.icon)}<span>${esc(item.label)}</span></button>`;
    const primary = items.filter((item) => primaryScreens.includes(item.screen)).map(navButton).join("");
    const extraItems = items.filter((item) => !primaryScreens.includes(item.screen));
    const extra: string[] = extraItems.map(navButton);
    if (isTenantAdminUser() && canUse("rooms")) {
      extra.splice(1, 0, `<button class="${state.screen === "rooms" && state.roomsTab === "people" ? "active" : ""}" data-action="nav-people">${icon("users")}<span>Люди</span></button>`);
    }
    return `<aside class="app-sidebar side" aria-label="Навигация">
    <div class="ws-head"><span class="ws-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/></svg></span><div><b>Рабочее пространство</b><small>Principal · Гриша</small></div></div>
    <nav class="side-nav navi">${primary}</nav>
    <div class="sidebar-spacer"></div>
    <details class="side-profile">
      <summary class="profile"><span class="ava" aria-hidden="true">${esc(initials)}</span><div><b>${esc(user?.displayName ?? "Профиль")}</b><small>${esc(roleLabel)}</small></div></summary>
      <div class="side-menu">${extra.join("")}</div>
    </details>
  </aside>`;
  }
  return `<aside class="app-sidebar" aria-label="Навигация">
    <div class="sidebar-brand"><span class="sidebar-mark">✦</span><div><b>Гриша</b><small>${esc(state.meta?.version ?? "secretary")} · workspace</small></div></div>
    <div class="sidebar-section-label">Рабочее пространство</div>
    <nav class="side-nav">${navButtonsHtml("sidebar")}</nav>
    <div class="sidebar-foot"><span class="connection-dot"></span><span>${esc(state.meta?.name ?? "griha-secretary")}</span></div>
  </aside>`;
}

function screenSubtitle(): string {
  if (state.screen === "rooms" && state.roomsTab === "people" && isTenantAdminUser()) return "Люди пространства · контакты и приглашения";
  const map: Partial<Record<Screen, string>> = {
    chat: "AI workspace · чат, голос и агент",
    rooms: "Пространства, комнаты и ветки",
    tasks: "Задачи, напоминания и сроки",
    memory: "То, что Гриша помнит о вас",
    providers: "Модели, API-ключи и лимиты",
    approvals: "Действия агента, которым нужно ваше решение",
    settings: "Профиль, голос, уведомления и приложение",
    more: "Все возможности Гриши",
    automations: "Расписания, цели и прогресс",
    plans: "Планы, утверждения и профили агентов",
    governance: "Hooks, plugins, права и runtime",
    "workspace-ops": "Kanban, watch и QA",
    design: "Дизайн-система 2027",
  };
  return map[state.screen] ?? "Рабочее пространство Гриши";
}

function screenTitle(): string {
  if (state.screen === "rooms" && state.roomsTab === "people" && isTenantAdminUser()) return "Люди";
  const map: Record<Screen, string> = {
    design: "Дизайн-система 2027",
    chat: "Гриша-Секретарь",
    rooms: "Комнаты",
    calendar: "Календарь",
    tasks: "Задачи и напоминания",
    memory: "Память",
    providers: "Провайдеры",
    widgets: "Виджеты",
    approvals: "Подтверждения",
    inbox: "Входящие запросы",
    "action-center": "Центр действий",
    "run-detail": "Запуск",
    artifacts: "Артефакты",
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
    automations: "Автоматизации и цели",
    plans: "Планы и профили агентов",
    governance: "Governance и плагины",
    "workspace-ops": "Workspace-операции",
    more: "Ещё",
    settings: "Настройки",
  };
  return map[state.screen];
}

/** Экран загрузки до ответа /me: не показываем форму входа, чтобы она не мигала у уже вошедших. */
function loginBootHtml(): string {
  return `<div class="mini-shell login-shell boot-splash" aria-busy="true" aria-label="Загрузка">
    <div class="login-card">
      <div class="login-icon">✦</div>
      <h1>Гриша-Секретарь</h1>
      <div class="skeleton"></div>
      <div class="skeleton short"></div>
    </div>
  </div>`;
}

function loginHtml(): string {
  const meta = state.meta;
  return `<div class="mini-shell login-shell">
    <div class="login-card">
      <div class="login-icon">✦</div>
      <h1>Гриша-Секретарь</h1>
      <div class="muted">Вход только по коду: код приглашения от владельца (без Telegram) или одноразовый код из Telegram-бота.</div>
      ${state.error ? `<div class="error-banner">${esc(state.error)}</div>` : state.authError ? `<div class="error-banner">${esc(state.authError === "app_auth_required" ? "Требуется вход" : errorText(new ApiError(0, state.authError)))}</div>` : ""}
      <div class="login-form">
        <div class="card">
          <div class="card-title">Вход по приглашению</div>
          <label class="field-label" for="invite-code">Код приглашения</label>
          <input id="invite-code" type="text" value="${esc(state.inviteCode)}" placeholder="Например, ABCD2345" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="next" />
          <label class="field-label" for="invite-name" style="margin-top:8px">Как вас зовут <span aria-hidden="true">*</span></label>
          <input id="invite-name" type="text" placeholder="Имя (обязательно)" maxlength="80" autocomplete="given-name" enterkeyhint="done" required />
          <div class="tiny" style="margin-top:6px">Имя увидят участники в комнатах.</div>
          <button class="btn" style="margin-top:8px" data-action="claim-invite">Присоединиться</button>
        </div>
        <label class="field-label" for="pair-code" style="margin-top:12px">Код из Telegram</label>
        <input id="pair-code" type="text" placeholder="ABCD-EFGH" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" inputmode="text" enterkeyhint="done" aria-describedby="pair-code-hint" />
        <div class="tiny" id="pair-code-hint" style="margin-top:6px">Код можно вставить кнопкой ниже — с телефона буфер обмена в поле часто не вставляется.</div>
        <button class="btn sec" type="button" data-action="paste-pair-code" style="margin-top:8px">Вставить код из буфера</button>
        <button class="btn sec" data-action="pair-claim">Войти по коду из Telegram</button>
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
      ...(room.persona ? { persona: room.persona } : {}),
      announcementsOnly: room.postingMode === "owners_only",
      aiMode: room.aiMode === "off" ? "silent" : room.aiMode,
      updatedAt: room.updatedAt,
    };
  }
  return state.conversations.find((c) => c.id === state.conversationId);
}

function threadTimelineModel(): ThreadTimelineModel {
  const active = activeConversation();
  const isRoom = Boolean(active?.roomKey);
  return {
    active,
    isRoom,
    messages: state.messages,
    sending: state.sending,
    streamingText: state.streamingText,
    activity: state.activity,
    approvals: state.approvals,
    turnFeedback: state.turnFeedback,
    currentUserId: state.me?.user.id,
    currentUserDisplayName: state.me?.user.displayName,
    roomHasMore: state.roomHasMore,
    roomBefore: state.roomBefore,
    error: state.error,
    onboardingDismissed: state.onboardingDismissed,
    selectedMessageId: state.selectedMessageId,
    canDeleteAnyMessage: !isRoom || state.roomAccess?.canManageRoom === true,
    roomReceipts: state.roomReceipts,
  };
}

function threadComposerModel(): ThreadComposerModel {
  const active = activeConversation();
  return {
    mobile: isFlagEnabled("design2027") && isMobile2027(),
    viewer: state.me?.user.role === "viewer",
    activeRoomId: state.activeRoomId,
    roomCanReply: state.roomAccess?.canReply === true,
    roomArchived: Boolean(state.activeRoom?.archivedAt),
    sending: state.sending,
    turnId: state.turnId,
    recording: state.recording,
    voiceTranscribing: state.voiceTranscribing,
    liveVoice: state.liveVoice,
    liveStatus: state.liveStatus,
    livePartial: state.livePartial,
    liveMicLevel: state.liveMicLevel,
    liveHalfDuplex: state.liveHalfDuplex,
 liveApproval: state.liveApproval,
 liveToolStatus: state.liveToolStatus,
 liveArtifact: state.liveArtifact,
 liveDiagnostics: liveDiag.lines(80),
 liveDiagnosticsCount: liveDiag.count(),
 voiceTimerLabel: state.voiceTimerLabel,
    continuousVoiceActive: state.continuousVoice,
    continuousVoiceAvailable: state.meta?.features.continuousVoice === true,
    voiceActive: state.voiceActive,
    composerText: state.composerText,
    pendingAttachments: state.pendingAttachments,
    shareInviteUrl: state.shareInviteUrl,
    shareTelegramUrl: state.shareTelegramUrl,
    replyToPreview: state.replyTo?.preview ?? null,
    roomThread: Boolean(state.roomThread),
    slashHelp: state.slashHelp,
    microphoneError: state.microphoneError,
    outboxCount: state.outbox.length,
    online: state.online,
    isGroup: active?.kind === "group",
    isRoom: Boolean(active?.roomKey),
    dialogueMode: state.dialogueMode,
    realtimeVoice: state.meta?.features.realtimeVoice === true,
    modelLabel: activeModelLabel(),
    noteVoiceAvailable: state.meta?.features.voiceNotes === true,
    noteVideoAvailable: state.meta?.features.videoNotes === true,
    noteCameraOpen: state.noteCameraOpen,
    noteRecordingKind: state.noteRecording,
    noteElapsedMs: state.noteElapsedMs,
    noteCameraFacing: state.noteCameraFacing,
    noteUploading: state.noteUploading,
    noteHoldHint,
    queuedCount: state.queueCount,
    queueMode: (active as Conversation | undefined)?.queueMode ?? "normal",
  };
}

function peopleModel(): PeopleScreenModel | null {
  if (!isTenantAdminUser()) return null;
  return {
    data: state.peopleData,
    loading: state.peopleLoading,
    search: state.peopleSearch,
    filter: state.peopleFilter,
    currentUserId: state.me?.user.id ?? "",
    modal: state.peopleModal,
    selectedPersonId: state.selectedPersonId,
    candidates: state.peopleCandidates,
    inviteResult: state.peopleInviteResult,
    reentryResult: state.peopleReentryResult,
  };
}

function roomPanelModel(): RoomPanelModel {
  const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
  return {
    activeRoomId: state.activeRoomId,
    panel: state.roomPanel,
    canManageMembers: isAdmin && state.roomAccess?.canManageMembers === true,
    canManageInvites: isAdmin && state.roomAccess?.canManageMembers === true,
    canManageRoom: state.roomAccess?.canManageRoom === true,
    spaceMembers: isAdmin ? state.spaceMembers : [],
    roomMembers: state.roomMembers,
    telegram: state.roomTelegram,
    invites: isAdmin ? state.roomInvites : [],
  };
}

function roomAgentModalModel(): RoomAgentModalModel {
  return {
    open: state.roomAgentOpen,
    loading: state.roomAgentLoading,
    canEdit: state.roomAgentCanEdit,
    ...(state.activeRoom?.title ? { roomTitle: state.activeRoom.title } : {}),
    instructions: state.roomAgentInstructions,
    examples: state.roomAgentExamples,
    updatedAt: state.roomAgentUpdatedAt,
    personaName: state.roomAgentPersonaName,
    personaAvatar: state.roomAgentPersonaAvatar,
    personaColor: state.roomAgentPersonaColor,
    personaIcon: state.roomAgentPersonaIcon,
    personaPublic: state.roomAgentPersonaPublic,
  };
}

function intentsModalModel(): IntentsModalModel {
  return { open: state.intentsOpen, loading: state.intentsLoading, intents: state.intents };
}

function chatBulkModalModel(): ChatBulkModalModel {
  return {
    open: state.chatBulkOpen,
    conversations: state.conversations.filter((conv) => !conv.roomKey),
    selection: state.chatBulkSelection,
    hasUndo: Boolean(state.chatBulkUndo && state.chatBulkUndo.expiresAt > Date.now()),
  };
}

function roomThreadModel(): RoomThreadModel {
  return {
    thread: state.roomThread,
    currentUserId: state.me?.user.id,
    currentUserDisplayName: state.me?.user.displayName,
    selectedMessageId: state.selectedMessageId,
    canDeleteAnyMessage: state.roomAccess?.canManageRoom === true,
  };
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

/** W-P3: полоса прогресса прокрутки треда (transform, без reflow). */
function updateScrollProgress(scroll: HTMLElement): void {
  const bar = document.getElementById("scroll-progress-bar");
  if (!bar) return;
  const max = scroll.scrollHeight - scroll.clientHeight;
  const ratio = max <= 0 ? 1 : Math.min(1, Math.max(0, scroll.scrollTop / max));
  bar.style.transform = `scaleX(${ratio.toFixed(4)})`;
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
  el.style.height = `${Math.max(38, next)}px`;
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
  const hasContent = state.composerText.trim().length > 0 || state.pendingAttachments.length > 0;
  const voiceAvailable = state.meta?.features.voiceNotes === true;
  const disabled = !streaming && (state.recording || state.voiceTranscribing || (!hasContent && !voiceAvailable));
  const mode = streaming ? "stop" : "send";
  if (send.dataset.mode !== mode) {
    send.dataset.mode = mode;
    setInnerHtml(send, mode === "stop" ? icon("stop") : icon("send"));
  }
  send.classList.toggle("stop", mode === "stop");
  send.classList.remove("voice");
  send.classList.toggle("voice-hold", voiceAvailable && !streaming);
  send.dataset.action = mode === "stop" ? "cancel-turn" : "send-message";
  send.disabled = disabled;
  send.setAttribute("aria-label", mode === "stop" ? "Остановить ответ" : voiceAvailable ? "Отправить или удерживайте для записи голосового" : "Отправить");
  send.title = mode === "stop" ? "Остановить ответ" : voiceAvailable ? "Нажмите — отправить · удерживайте — записать голосовое" : "Отправить";
  const voiceChip = document.querySelector<HTMLButtonElement>('[data-action="toggle-voice"]');
  if (voiceChip) {
    voiceChip.classList.toggle("recording", state.recording);
    voiceChip.disabled = state.voiceTranscribing;
    setInnerHtml(voiceChip, state.recording ? icon("stop") : icon("mic"));
    voiceChip.setAttribute("aria-label", state.recording ? "Остановить голосовой ввод" : "Голосовой ввод в текст");
    voiceChip.title = state.recording ? "Остановить голосовой ввод" : "Голосовой ввод в текст";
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
  if (isFlagEnabled("smoothScroll2027") && typeof document !== "undefined" && document.hidden) return;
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

/** Отступ кнопки «вниз» над доком (календарь + композер + навигация): считаем по факту, а не константой. */
function syncScrollBottomOffset(): void {
  const shell = document.getElementById("app-shell");
  const thread = document.getElementById("thread-scroll");
  if (!shell || !thread) return;
  const dock = Math.max(0, Math.round(shell.getBoundingClientRect().bottom - thread.getBoundingClientRect().bottom));
  document.documentElement.style.setProperty("--dock-h", `${dock + 12}px`);
}

function afterThreadRender(): void {
  const input = document.getElementById("composer-input") as HTMLTextAreaElement | null;
  if (input) {
    if (document.activeElement?.id !== "composer-input") input.value = state.composerText;
    autoGrowComposer(input);
  }
  syncScrollBottomOffset();
  const scroll = document.getElementById("thread-scroll");
  if (scroll) {
    scroll.addEventListener(
      "scroll",
      () => {
        state.chatPinnedToBottom = isThreadPinnedToBottom(scroll);
        updateThreadScrollButton();
        updateScrollProgress(scroll);
        if (state.chatPinnedToBottom) markVisibleRoomReadIfNeeded();
      },
      { passive: true },
    );
    if (isFlagEnabled("smoothScroll2027") && pendingScrollPlan) {
      applyScrollPlan(scroll);
    } else if (state.chatPinnedToBottom) {
      scrollThreadToBottom(false);
    } else if (pendingThreadScrollTop !== null) {
      const restored = restoreThreadScrollTop(pendingThreadScrollTop, {
        scrollTop: scroll.scrollTop,
        scrollHeight: scroll.scrollHeight,
        clientHeight: scroll.clientHeight,
      });
      if (restored !== null) scroll.scrollTop = restored;
    }
  }
  pendingThreadScrollTop = null;
  updateComposerControlsDOM();
  updateThreadScrollButton();
  if (scroll) updateScrollProgress(scroll);
  setupRoomReadObserver();
  void markConversationReadIfNeeded();
  markVisibleThreadRead();
  bindNoteMedia();
  attachNotePreview();
  window.GrihaWidgets?.mountAll();
}

function offlineBannerHtml(): string {
  return state.online
    ? ""
    : `<div class="offline-banner" role="status">Нет соединения — показаны сохранённые данные. Отправка возобновится после восстановления сети.</div>`;
}

let pendingThreadScrollTop: number | null = null;

/** W9.1 / W-P1: колонка «Чаты» из комнат и личного чата (поиск + подвал). */
function chatColumnEntries(): { entries: ChatListEntry[]; activeId: string | undefined } {
  const personal = state.conversations.find((c) => !c.roomKey && c.kind !== "group");
  const entries: ChatListEntry[] = buildChatListEntries({
    personal: { id: "grisha", title: "Гриша", pinned: true, updatedAt: personal?.updatedAt, preview: "Личный чат с Гришей" },
    rooms: state.rooms.map((room) => ({ id: room.id, title: room.title, unreadCount: room.unreadCount ?? 0, lastMessage: room.lastMessage, updatedAt: room.updatedAt })),
  });
  return { entries, activeId: state.activeRoomId ?? (state.screen === "chat" ? "grisha" : undefined) };
}

function chatColumnHtml(): string {
  const { entries, activeId } = chatColumnEntries();
  return chatsColumnHtml(entries, { activeId, query: state.chatQuery });
}

/** W-P1: перерисовка только списка чатов при поиске (инпут не теряет фокус). */
function refreshChatColumn(): void {
  const list = document.getElementById("chats-list-2027");
  if (!list) return;
  const { entries, activeId } = chatColumnEntries();
  setInnerHtml(list, chatRowsHtml(entries, activeId, state.chatQuery));
}

function calendarDayViews(): CalendarDayView[] {
  return (state.calendar?.days ?? []) as unknown as CalendarDayView[];
}

function selectedCalendarDay(): CalendarDayView {
  const days = calendarDayViews();
  const date = state.calendar?.selected ?? state.calendar?.today ?? new Date().toISOString().slice(0, 10);
  return days.find((day) => day.date === date) ?? { date, items: [], counts: { meeting: 0, task: 0, order: 0, reminder: 0 } };
}

/** W9.5-W9.6: док календаря и попап агенды над composer. */
function calendarDockSlotHtml(): string {
  if (!isFlagEnabled("design2027") || !isFlagEnabled("calendarDock")) return "";
  const day = selectedCalendarDay();
  const days = calendarDayViews();
  const today = state.calendar?.today ?? day.date;
  if (isMobile2027()) {
    const next = day.items.find((item) => item.startsAt);
    return `<div class="ph-caldock"><div class="bar"><button class="go" type="button" data-action="calendar-open-screen">Сегодня<span class="n">${esc(day.items.length)}</span></button><div class="nx">${next ? `<b>${esc(formatTime(next.startsAt))}</b> — ${esc(next.title)}` : "На сегодня пусто"}</div><button class="ar" type="button" data-action="calendar-open-screen" aria-label="Открыть календарь"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button></div></div>`;
  }
  const pop = state.caldockPop?.open
    ? `<div class="caldock-pop" role="dialog" aria-modal="false" aria-label="Повестка дня"><div class="caldock-pop-head"><b>${esc(day.date)}</b><button class="btn small sec" type="button" data-action="calendar-open-screen">Открыть календарь</button><button class="btn small sec" type="button" data-action="caldock-close" aria-label="Закрыть">✕</button></div>${agendaHtml(day)}</div>`
    : "";
  if (!state.calendar) return `<div class="caldock caldock-skeleton" aria-hidden="true"><div class="caldock-inner"></div></div>${pop}`;
  return `<div class="caldock-wrap${isMobile2027() ? " ph-caldock" : ""}">${calendarDockHtml(day, days, today)}${pop}</div>`;
}

let viewportResizeBound = false;
/** Клавиатура не считается открытой в первые 1.2 с после старта: visualViewport ещё не стабилизирована. */
const KEYBOARD_BOOT_GRACE_MS = 1200;
function keyboardOpenNow(): boolean {
  if (typeof performance !== "undefined" && performance.now() < KEYBOARD_BOOT_GRACE_MS) return false;
  return isKeyboardOpen(window.innerHeight, window.visualViewport?.height);
}

function syncMobileNavVisibility(): void {
  const bar = document.getElementById("mobile-nav-2027");
  if (!bar) return;
  const keyboardOpen = keyboardOpenNow();
  state.keyboardOpen = keyboardOpen;
  bar.hidden = !mobileNavVisibility({
    flag: isFlagEnabled("roomsMobileTab"),
    design: isFlagEnabled("design2027"),
    width: window.innerWidth,
    height: window.innerHeight,
    keyboardOpen,
    lightboxOpen: document.body.classList.contains("lightbox-open"),
  });
}

function bindViewportTracking(): void {
  if (viewportResizeBound || typeof window === "undefined") return;
  viewportResizeBound = true;
  const handler = (): void => {
    syncMobileNavVisibility();
    syncScrollBottomOffset();
  };
  window.addEventListener("resize", handler, { passive: true });
  window.visualViewport?.addEventListener("resize", handler, { passive: true });
}

/** W9.4: нижний мобильный бар 2027. */
function mobileNavSlotHtml(): string {
  if (!isFlagEnabled("design2027") || !isFlagEnabled("roomsMobileTab")) return "";
  if (typeof window === "undefined") return "";
  const active = state.screen === "chat" || state.screen === "calendar" || state.screen === "tasks" || state.screen === "memory" ? state.screen : "";
  const visible = mobileNavVisibility({
    flag: true,
    design: true,
    width: window.innerWidth,
    height: window.innerHeight,
    keyboardOpen: state.keyboardOpen ?? keyboardOpenNow(),
    lightboxOpen: document.body.classList.contains("lightbox-open"),
  });
  return `<div id="mobile-nav-2027"${visible ? "" : " hidden"}>${mobileNavHtml(active)}</div>`;
}

/** 2027: мобильный каркас прототипа (max-width: 760px, как в CSS эталона). */
function isMobile2027(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  // Телефон в альбомной ориентации (широкий и низкий) — тоже мобильный каркас:
  // десктопная витрина с min-height:760px не помещается в 390px по высоте.
  return window.matchMedia("(max-width: 760px), (max-height: 500px) and (max-width: 1000px)").matches;
}

function calendarAllItems(): CalendarItemView[] {
  return ((state.calendar?.days ?? []) as unknown as CalendarDayView[]).flatMap((day) => day.items);
}

function currentCalendarDetailItem(): CalendarItemView | undefined {
  if (!state.calendarDetailId) return undefined;
  return calendarAllItems().find((item) => item.id === state.calendarDetailId);
}

function calendarOverlaysHtml(): string {
  if (!isFlagEnabled("design2027")) return "";
  const rooms = state.rooms.map((room) => ({ id: room.id, title: room.title }));
  return `${calendarEventModalHtml({ form: state.calendarEventForm, rooms })}${calendarDetailHtml(currentCalendarDetailItem())}`;
}

function toIsoFromLocal(value: string): string {
  const raw = value.trim();
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

async function saveCalendarEvent(): Promise<void> {
  const form = state.calendarEventForm;
  const title = (document.getElementById("calendar-event-title") as HTMLInputElement | null)?.value.trim() ?? form.title.trim();
  const startsRaw = (document.getElementById("calendar-event-starts") as HTMLInputElement | null)?.value ?? form.startsAt;
  const endsRaw = (document.getElementById("calendar-event-ends") as HTMLInputElement | null)?.value ?? form.endsAt;
  const allDay = Boolean((document.getElementById("calendar-event-allday") as HTMLInputElement | null)?.checked);
  const notes = (document.getElementById("calendar-event-notes") as HTMLTextAreaElement | null)?.value ?? form.notes;
  const location = (document.getElementById("calendar-event-location") as HTMLInputElement | null)?.value ?? form.location;
  const roomId = (document.getElementById("calendar-event-room") as HTMLSelectElement | null)?.value ?? form.roomId;
  const timezone = form.timezone || state.calendar?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow";
  if (!title) {
    state.calendarEventForm = { ...form, title, error: "Укажите название события" };
    render();
    return;
  }
  const startsAt = toIsoFromLocal(startsRaw);
  if (!startsAt) {
    state.calendarEventForm = { ...form, title, startsAt: startsRaw, error: "Укажите дату и время начала" };
    render();
    return;
  }
  let endsAt = toIsoFromLocal(endsRaw);
  if (!endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) {
    endsAt = new Date(Date.parse(startsAt) + 3_600_000).toISOString();
  }
  state.calendarEventForm = { ...form, open: true, title, startsAt, endsAt, allDay, notes, location, roomId, timezone, busy: true, error: "" };
  render();
  try {
    const body = {
      title,
      startsAt,
      endsAt,
      allDay,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(location.trim() ? { location: location.trim() } : {}),
      ...(roomId ? { roomId } : {}),
      timezone,
    };
    if (form.mode === "edit" && form.id) {
      await apiFetch(`/calendar/events/${encodeURIComponent(form.id)}`, { method: "PATCH", body: JSON.stringify(body) });
      toast("Событие обновлено");
    } else {
      await apiFetch("/calendar/events", { method: "POST", body: JSON.stringify(body) });
      toast("Событие создано");
    }
    state.calendarEventForm = emptyEventForm(timezone);
    state.calendarDetailId = null;
    await loadCalendar().catch(() => undefined);
  } catch (error) {
    state.calendarEventForm = { ...state.calendarEventForm, busy: false, error: errorText(error) };
  }
  render();
}

/** W10.3: якорь ленты до мутации — первое видимое сообщение. */
let pendingScrollPlan: { pinned: boolean; prevScrollTop: number; anchorId: string | null; anchorOffset: number } | null = null;
let lastThreadMessageIds: Set<string> = new Set();

function captureScrollAnchor(scroll: HTMLElement): void {
  if (!isFlagEnabled("smoothScroll2027")) {
    pendingScrollPlan = null;
    return;
  }
  const scrollerTop = scroll.getBoundingClientRect().top;
  const nodes = Array.from(scroll.querySelectorAll<HTMLElement>("[data-message-id]"));
  const firstVisible = nodes.find((node) => node.getBoundingClientRect().bottom > scrollerTop + 1);
  pendingScrollPlan = {
    pinned: state.chatPinnedToBottom,
    prevScrollTop: scroll.scrollTop,
    anchorId: firstVisible?.dataset.messageId ?? null,
    anchorOffset: firstVisible ? firstVisible.getBoundingClientRect().top - scrollerTop : 0,
  };
}

function applyScrollPlan(scroll: HTMLElement): void {
  const plan = pendingScrollPlan;
  pendingScrollPlan = null;
  if (!plan) return;
  const scrollerTop = scroll.getBoundingClientRect().top;
  const anchorNode = plan.anchorId ? scroll.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(plan.anchorId)}"]`) : null;
  const nextTop = planScrollAfterMutation({
    pinned: plan.pinned,
    prevScrollTop: plan.prevScrollTop,
    nextScrollHeight: scroll.scrollHeight,
    nextClientHeight: scroll.clientHeight,
    anchorBefore: plan.anchorId ? { id: plan.anchorId, offsetTop: plan.anchorOffset } : null,
    anchorAfter: anchorNode && plan.anchorId ? { id: plan.anchorId, offsetTop: anchorNode.getBoundingClientRect().top - scrollerTop } : null,
  });
  if (nextTop !== null) scroll.scrollTop = nextTop;
}

function currentThreadMessageIds(): string[] {
  const list = state.activeRoomId ? state.roomMessages : state.messages;
  return list.map((message) => message.id).filter(Boolean);
}

/** W10.4: считаем новые сообщения, пришедшие пока пользователь не внизу. */
function trackNewMessages(): void {
  const ids = currentThreadMessageIds();
  const added = ids.filter((id) => !lastThreadMessageIds.has(id)).length;
  if (state.chatPinnedToBottom) state.newMessagesCount = 0;
  else if (added > 0 && lastThreadMessageIds.size > 0) state.newMessagesCount += added;
  lastThreadMessageIds = new Set(ids);
}

function newMessagesPillSlotHtml(): string {
  if (!isFlagEnabled("smoothScroll2027")) return "";
  if (!shouldShowNewMessagesPill(state.chatPinnedToBottom, state.newMessagesCount, Boolean(state.streamingText))) return "";
  return `<div class="new-pill-wrap">${newMessagesPillHtml(state.newMessagesCount)}</div>`;
}

function renderThread(app: HTMLElement): void {
  const body = state.booting
    ? `<div class="skeleton"></div><div class="skeleton short"></div>`
    : threadTimelineScreenHtml(threadTimelineModel());
  const preview = state.imagePreview;
  const pdf = state.pdfPreview;
  document.body.classList.toggle("lightbox-open", Boolean(preview || pdf));
  const previewQuery = preview ? (preview.url.includes("?") ? "&" : "?") : "";
  const lightbox = preview
    ? `<div class="image-lightbox" role="dialog" aria-modal="true" aria-label="Просмотр изображения">
        <button class="image-lightbox-backdrop" type="button" data-action="close-image-lightbox" aria-label="Закрыть"></button>
        <div class="image-lightbox-panel">
          <img src="${esc(preview.url)}" alt="${esc(preview.name)}" />
          <div class="image-lightbox-actions">
            <a class="btn small" href="${esc(`${preview.url}${previewQuery}download=1`)}" target="_blank" rel="noopener">Скачать</a>
            <button class="btn small sec" type="button" data-action="close-image-lightbox">Закрыть</button>
          </div>
        </div>
      </div>`
    : "";
  const pdfModal = pdf
    ? `<div class="pdf-viewer" role="dialog" aria-modal="true" aria-label="Просмотр PDF">
        <button class="image-lightbox-backdrop" type="button" data-action="close-pdf" aria-label="Закрыть"></button>
        <div class="pdf-viewer-panel">
          <div class="pdf-viewer-bar"><b>${esc(pdf.name)}</b><span class="tiny">${pdf.page} / ${pdf.pages}</span></div>
          <div class="pdf-viewer-stage"><img src="/api/app/attachments/${encodeURIComponent(pdf.id)}/pages/${pdf.page}" loading="eager" decoding="async" alt="${esc(pdf.name)}" /></div>
          <div class="pdf-viewer-actions">
            <button class="btn small sec" type="button" data-action="pdf-page" data-delta="-1" ${pdf.page <= 1 ? "disabled" : ""}>← Назад</button>
            <button class="btn small sec" type="button" data-action="pdf-page" data-delta="1" ${pdf.page >= pdf.pages ? "disabled" : ""}>Вперёд →</button>
            <a class="btn small" href="/api/app/attachments/${encodeURIComponent(pdf.id)}?download=1" target="_blank" rel="noopener">Скачать</a>
            <button class="btn small" type="button" data-action="close-pdf">Закрыть</button>
          </div>
        </div>
      </div>`
    : "";
  const roomAgentModal = roomAgentModalHtml(roomAgentModalModel());
  const intentsModal = intentsModalHtml(intentsModalModel());
  const chatBulkModal = chatBulkModalHtml(chatBulkModalModel());
  const bulkUndoBanner = state.chatBulkUndo && state.chatBulkUndo.expiresAt > Date.now()
    ? `<div class="outbox-strip bulk-undo-banner" role="status"><span>Чаты обновлены (${state.chatBulkUndo.ids.length})</span><button class="btn small" type="button" data-action="bulk-undo">Отменить</button></div>`
    : "";
  const previousScroll = document.getElementById("thread-scroll");
  if (previousScroll) captureScrollAnchor(previousScroll);
  trackNewMessages();
  pendingThreadScrollTop = captureThreadScroll(
    previousScroll
      ? {
          scrollTop: previousScroll.scrollTop,
          scrollHeight: previousScroll.scrollHeight,
          clientHeight: previousScroll.clientHeight,
        }
      : null,
    state.chatPinnedToBottom,
  );
  if (typeof document !== "undefined") document.title = "Гриша-Секретарь";
  const design2027 = isFlagEnabled("design2027");
  const mobile2027 = design2027 && isMobile2027();
  const hubColumn = design2027 && isFlagEnabled("chatHub") && !state.activeRoomId && !mobile2027 ? chatColumnHtml() : "";
  const shellClass = mobile2027 ? "scr app-shell" : shellClasses({ design2027, threadMode: true, withChats: Boolean(hubColumn) });
  setInnerHtml(app, `<a class="skip" href="#thread-scroll">Перейти к сообщениям</a>${mobile2027 ? "" : `<div class="page">`}<div class="${shellClass}" id="app-shell">
    ${mobile2027 ? "" : sidebarHtml()}${hubColumn}
    <section class="app-main thread-main main${state.activeRoomId ? " room" : ""}">
      ${threadAppBarScreenHtml({
        conv: activeConversation(),
        conversations: state.conversations,
        conversationId: state.conversationId,
        activeRoomId: state.activeRoomId,
        chatMenuOpen: state.chatMenuOpen,
        roomPanel: state.roomPanel,
        roomAgentOpen: state.roomAgentOpen,
        canInvite: (state.me?.user.role === "owner" || state.me?.user.role === "admin") && state.roomAccess?.canManageMembers === true,
        theme: state.theme,
        installAvailable: installPrompt?.isAvailable() ?? false,
        modelLabel: activeModelLabel(),
        permissionMode: (activeConversation() as { permissionMode?: string } | undefined)?.permissionMode ?? "ask",
        canFullPermission: state.me?.user.role === "owner" || state.me?.user.role === "admin",
        roomMembersCount: state.roomMembers?.length ?? 0,
      })}
      ${offlineBannerHtml()}
      ${bulkUndoBanner}
      <div data-popover="room-panel">${roomPanelScreenHtml(roomPanelModel())}</div>
      <div class="scroll-progress" aria-hidden="true"><i id="scroll-progress-bar"></i></div>
      <main id="thread-scroll" tabindex="-1" class="thread-scroll thread${state.activeRoomId ? " rmessages" : ""}${design2027 && isMobile2027() ? " ph-thread" : ""}${isFlagEnabled("contentVisibility") ? " cv-on" : ""}">${body}</main>
      ${roomThreadScreenHtml(roomThreadModel())}
      <button class="scroll-bottom-btn" id="scroll-bottom" type="button" data-action="scroll-bottom" hidden aria-label="Вниз">↓</button>
      ${newMessagesPillSlotHtml()}
      ${calendarDockSlotHtml()}
      ${state.booting ? "" : threadComposerScreenHtml(threadComposerModel())}
      ${mobileNavSlotHtml()}
      ${state.toast ? `<div class="toast ${state.toast.kind === "error" ? "error" : ""}" role="${state.toast.kind === "error" ? "alert" : "status"}" aria-live="${state.toast.kind === "error" ? "assertive" : "polite"}"><span>${esc(state.toast.text)}</span></div>` : ""}
    </section>
    ${mobile2027 ? "" : inspectorHtml()}
  </div>${mobile2027 ? "" : "</div>"}
  ${lightbox}
  ${pdfModal}
  ${roomAgentModal}
  ${intentsModal}
  ${chatBulkModal}
  ${taskDetailOverlayHtml()}
  ${calendarOverlaysHtml()}
  ${confirmDialogHtml(state.confirm)}`);
  afterThreadRender();
  syncNativeDialogs();
  syncLightboxInert(app);
}

/** F5: самодельные оверлеи (лайтбокс/PDF) — фон inert, фокус внутрь диалога. */
function syncLightboxInert(app: HTMLElement): void {
  const shell = app.querySelector<HTMLElement>("#app-shell");
  if (!shell) return;
  const dialog = app.querySelector<HTMLElement>(".image-lightbox, .pdf-viewer");
  if (!dialog) {
    shell.removeAttribute("inert");
    return;
  }
  shell.setAttribute("inert", "");
  if (typeof document !== "undefined" && !dialog.contains(document.activeElement)) {
    dialog.querySelector<HTMLElement>("button, a")?.focus({ preventScroll: true });
  }
}

async function loadJobs(): Promise<void> {
  const res = await apiFetch<{ jobs: BackgroundJob[] }>("/jobs");
  state.jobs = res.jobs;
}

async function loadDevices(): Promise<void> {
  const res = await apiFetch<{ devices: typeof state.devices }>("/devices");
  state.devices = res.devices;
  try {
    const pending = await apiFetch<{ codes: typeof state.devicesPairPending }>("/devices/pair/pending");
    state.devicesPairPending = pending.codes;
  } catch {
    state.devicesPairPending = [];
  }
}

async function loadPrograms(): Promise<void> {
  state.programsLoading = true;
  try {
    const res = await apiFetch<{ orders: typeof state.programsOrders }>("/standing-orders");
    state.programsOrders = res.orders;
  } catch {
    state.programsOrders = [];
  } finally {
    state.programsLoading = false;
  }
}

async function loadWorkingChats(): Promise<void> {
  const res = await apiFetch<{ chats: WorkingChatSummary[] }>("/observability/chats");
  state.workingChats = res.chats;
}

async function loadTrace(traceId: string): Promise<void> {
  const res = await apiFetch<{ trace: WorkingTrace }>(`/observability/traces/${encodeURIComponent(traceId)}`);
  state.selectedTrace = res.trace;
}

async function loadAutomationsScreen(): Promise<void> {
  const [automationsRes, goalsRes, progressRes] = await Promise.all([
    apiFetch<{ automations: typeof state.control.automations }>("/automations").catch(() => ({ automations: [] })),
    apiFetch<{ goals: typeof state.control.goals }>("/goals").catch(() => ({ goals: [] })),
    apiFetch<{ progress: typeof state.control.progress }>("/progress").catch(() => ({ progress: null })),
  ]);
  state.control.automations = automationsRes.automations;
  state.control.goals = goalsRes.goals;
  state.control.progress = progressRes.progress;
}

async function loadPlansScreen(): Promise<void> {
  const [plansRes, profilesRes, workspacesRes] = await Promise.all([
    apiFetch<{ plans: typeof state.control.plans }>("/plans").catch(() => ({ plans: [] })),
    apiFetch<{ profiles: typeof state.control.agentProfiles }>("/agent-profiles").catch(() => ({ profiles: [] })),
    apiFetch<{ workspaces: typeof state.control.workspaces }>("/workspaces").catch(() => ({ workspaces: [] })),
  ]);
  state.control.plans = plansRes.plans;
  state.control.agentProfiles = profilesRes.profiles;
  state.control.workspaces = workspacesRes.workspaces;
  if (!state.control.selectedWorkspaceId && state.control.workspaces[0]) state.control.selectedWorkspaceId = state.control.workspaces[0].id;
}

async function loadGovernanceScreen(): Promise<void> {
  const [hooksRes, pluginsRes, permissionsRes, runtimeRes, policyRes, cacheRes, reviewsRes] = await Promise.all([
    apiFetch<{ hooks: typeof state.control.hooks }>("/hooks").catch(() => ({ hooks: [] })),
    apiFetch<{ plugins: typeof state.control.plugins }>("/plugins").catch(() => ({ plugins: [] })),
    apiFetch<{ profiles: typeof state.control.permissionProfiles }>("/permissions/profiles").catch(() => ({ profiles: [] })),
    apiFetch<{ profiles: typeof state.control.runtimeProfiles }>("/runtime/profiles").catch(() => ({ profiles: [] })),
    apiFetch<{ sets: typeof state.control.policySets }>("/policy/exec-policy/sets").catch(() => ({ sets: [] })),
    apiFetch<{ policies: typeof state.control.cachePolicies }>("/policy/cache-policies").catch(() => ({ policies: [] })),
    apiFetch<{ reviews: typeof state.control.guardianReviews }>("/permissions/guardian/reviews").catch(() => ({ reviews: [] })),
  ]);
  state.control.hooks = hooksRes.hooks;
  state.control.plugins = pluginsRes.plugins;
  state.control.permissionProfiles = permissionsRes.profiles;
  state.control.runtimeProfiles = runtimeRes.profiles;
  state.control.policySets = policyRes.sets;
  state.control.cachePolicies = cacheRes.policies;
  state.control.guardianReviews = reviewsRes.reviews;
}

async function loadWorkspaceOpsScreen(): Promise<void> {
  const [workspacesRes, tasksRes, watchRes, qaRes] = await Promise.all([
    apiFetch<{ workspaces: typeof state.control.workspaces }>("/workspaces").catch(() => ({ workspaces: [] })),
    apiFetch<{ tasks: typeof state.control.kanbanTasks }>("/kanban/tasks").catch(() => ({ tasks: [] })),
    apiFetch<{ rules: typeof state.control.watchRules }>("/watch/rules").catch(() => ({ rules: [] })),
    apiFetch<{ runs: typeof state.control.qaRuns }>("/qa/runs").catch(() => ({ runs: [] })),
  ]);
  state.control.workspaces = workspacesRes.workspaces;
  if (!state.control.selectedWorkspaceId || !state.control.workspaces.some((workspace) => workspace.id === state.control.selectedWorkspaceId)) {
    state.control.selectedWorkspaceId = state.control.workspaces[0]?.id ?? null;
  }
  state.control.kanbanTasks = tasksRes.tasks;
  state.control.watchRules = watchRes.rules;
  state.control.qaRuns = qaRes.runs;
  if (state.control.selectedWorkspaceId) {
    const checkpointsRes = await apiFetch<{ checkpoints: typeof state.control.checkpoints }>(`/workspaces/${encodeURIComponent(state.control.selectedWorkspaceId)}/checkpoints`).catch(() => ({ checkpoints: [] }));
    state.control.checkpoints = checkpointsRes.checkpoints;
  } else {
    state.control.checkpoints = [];
  }
}

async function loadWorkflows(): Promise<void> {
  const res = await apiFetch<{ workflows: typeof workflowRuns }>("/workflows");
  workflowRuns = res.workflows;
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

let noteRecorder: NoteRecorder | null = null;
let activeNoteMedia: HTMLMediaElement | null = null;
let noteHoldHint: string | null = null;
const HOLD_VOICE_DELAY_MS = 260;
interface HoldVoiceIntent {
  pointerId: number;
  startX: number;
  startY: number;
  button: HTMLElement;
  timer: number | null;
  recording: boolean;
  released: boolean;
  cancel: boolean;
}
let holdVoiceIntent: HoldVoiceIntent | null = null;
let holdVoiceSuppressClick = false;

function formatNoteTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function noteFileName(draft: NoteDraft): string {
  const mime = draft.mime.toLowerCase();
  const ext = mime.includes("mp4") ? "mp4" : mime.includes("wav") ? "wav" : mime.includes("ogg") ? "ogg" : "webm";
  return `${draft.kind === "video_note" ? "circle" : "voice"}.${ext}`;
}

function attachNotePreview(): void {
  const video = document.getElementById("note-camera-preview") as HTMLVideoElement | null;
  noteRecorder?.attachPreview(video);
}

function updateNoteTimerDOM(): void {
  const timer = document.getElementById("note-timer");
  if (timer) timer.textContent = formatNoteTime(state.noteElapsedMs);
}

function getNoteRecorder(): NoteRecorder {
  if (noteRecorder) return noteRecorder;
  noteRecorder = new NoteRecorder({
    onChange: (snapshot) => {
      const wasStage = state.noteCameraOpen || Boolean(state.noteRecording);
      const wasRecording = Boolean(state.noteRecording);
      state.noteRecording = snapshot.recording ? snapshot.kind : null;
      state.noteCameraOpen = snapshot.cameraOpen;
      state.noteCameraFacing = snapshot.facing;
      state.noteElapsedMs = snapshot.elapsedMs;
      const isStage = state.noteCameraOpen || Boolean(state.noteRecording);
      if (!snapshot.recording) noteHoldHint = null;
      if (wasStage !== isStage || wasRecording !== Boolean(state.noteRecording)) {
        render();
      } else {
        updateNoteTimerDOM();
        if (isStage) attachNotePreview();
      }
    },
    onDraft: (draft) => {
      void sendNoteDraft(draft);
    },
    onError: (message) => {
      state.noteUploading = false;
      toast(message, "error");
      render();
    },
  });
  return noteRecorder;
}

async function uploadNoteAttachment(draft: NoteDraft): Promise<AttachmentMeta> {
  return new Promise<AttachmentMeta>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/attachments/notes`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", draft.mime || "application/octet-stream");
    xhr.setRequestHeader("X-Note-Type", draft.kind);
    xhr.setRequestHeader("X-Note-Duration-Ms", String(draft.durationMs));
    xhr.setRequestHeader("X-Note-File-Name", noteFileName(draft));
    xhr.onload = () => {
      let data: { ok?: boolean; error?: string; attachment?: AttachmentMeta } | null = null;
      try {
        data = JSON.parse(xhr.responseText) as { ok?: boolean; error?: string; attachment?: AttachmentMeta };
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.ok && data.attachment) {
        resolve(data.attachment);
      } else {
        reject(new ApiError(xhr.status, data?.error ?? `http_${xhr.status}`, data ?? undefined));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "network_error"));
    xhr.send(draft.blob);
  });
}

async function sendNoteDraft(draft: NoteDraft): Promise<void> {
  state.noteUploading = true;
  render();
  try {
    const attachment = await uploadNoteAttachment(draft);
    const room = Boolean(state.activeRoomId || activeConversation()?.roomKey);
    const replyTarget = state.replyTo ?? (state.roomThread
      ? { id: state.roomThread.rootId, preview: state.roomThread.root?.content.slice(0, 80) ?? "" }
      : null);
    const ok = await deliverMessage({
      text: "",
      attachments: [attachment],
      replyTarget,
      room,
      fromOutbox: false,
      wantsVoice: false,
    });
    if (!ok) toast("Не удалось отправить запись", "error");
    await loadMessages().catch(() => undefined);
  } catch (error) {
    handleError(error);
  } finally {
    state.noteUploading = false;
    render();
  }
}

async function startVoiceNoteRecording(): Promise<void> {
  if (!state.meta?.features.voiceNotes) {
    toast("Голосовые сообщения недоступны", "error");
    return;
  }
  if (state.recording || state.voiceTranscribing || state.noteUploading) return;
  stopSpeech();
  if (state.sending) void cancelTurn();
  try {
    await getNoteRecorder().startVoice();
  } catch (error) {
    toast(noteRecorderErrorMessage(error), "error");
  }
}

async function openVideoNoteCamera(): Promise<void> {
  if (!state.meta?.features.videoNotes) {
    toast("Видео-кружки недоступны", "error");
    return;
  }
  if (state.recording || state.voiceTranscribing || state.noteUploading) return;
  stopSpeech();
  if (state.sending) void cancelTurn();
  try {
    await getNoteRecorder().openCamera(state.noteCameraFacing);
  } catch (error) {
    toast(noteRecorderErrorMessage(error), "error");
  }
}

async function startVideoNoteRecording(): Promise<void> {
  try {
    await getNoteRecorder().startVideoRecording();
  } catch (error) {
    toast(noteRecorderErrorMessage(error), "error");
  }
}

async function switchNoteCamera(): Promise<void> {
  try {
    await getNoteRecorder().switchCamera();
  } catch (error) {
    toast(noteRecorderErrorMessage(error), "error");
  }
}

function cancelNoteSession(): void {
  noteRecorder?.cancel();
}

function stopActiveNoteMedia(): void {
  if (activeNoteMedia) {
    activeNoteMedia.pause();
    activeNoteMedia = null;
  }
}

function noteMediaElement(id: string): HTMLMediaElement | null {
  return document.getElementById(`note-media-${id}`) as HTMLMediaElement | null;
}

function updateNotePlayButton(media: HTMLMediaElement, playing: boolean): void {
  const id = media.id.replace(/^note-media-/, "");
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-action="note-toggle"]')) {
    if (button.dataset.id !== id) continue;
    setInnerHtml(button, icon(playing ? "pause" : "play"));
    button.setAttribute("aria-label", playing ? "Пауза" : "Воспроизвести");
  }
}

function updateNoteProgress(media: HTMLMediaElement): void {
  const wrapper = media.closest<HTMLElement>("[data-note-id]");
  const id = wrapper?.dataset.noteId ?? media.id.replace(/^note-media-/, "");
  const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
  const ratio = duration > 0 ? Math.max(0, Math.min(1, media.currentTime / duration)) : 0;
  for (const seek of document.querySelectorAll<HTMLElement>('[data-action="note-seek"]')) {
    if (seek.dataset.id !== id) continue;
    const bars = seek.querySelectorAll<HTMLElement>(".wave-bar");
    bars.forEach((bar, index) => bar.classList.toggle("played", index < Math.round(ratio * bars.length)));
    seek.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
  }
  const ring = wrapper?.querySelector<SVGCircleElement>(".video-note-ring-progress");
  if (ring) ring.style.strokeDashoffset = String(100 - ratio * 100);
}

function bindNoteMedia(): void {
  for (const media of document.querySelectorAll<HTMLMediaElement>(".note-media")) {
    if (media.dataset.bound === "1") continue;
    media.dataset.bound = "1";
    media.addEventListener("timeupdate", () => updateNoteProgress(media));
    media.addEventListener("play", () => {
      if (activeNoteMedia && activeNoteMedia !== media) activeNoteMedia.pause();
      activeNoteMedia = media;
      updateNotePlayButton(media, true);
    });
    media.addEventListener("pause", () => updateNotePlayButton(media, false));
    media.addEventListener("ended", () => {
      updateNotePlayButton(media, false);
      if (activeNoteMedia === media) activeNoteMedia = null;
    });
  }
}

function toggleNotePlayback(id: string): void {
  const media = noteMediaElement(id);
  if (!media) return;
  if (media.paused) {
    if (activeNoteMedia && activeNoteMedia !== media) activeNoteMedia.pause();
    activeNoteMedia = media;
    void media.play().catch(() => {
      toast("Не удалось воспроизвести запись", "error");
      updateNotePlayButton(media, false);
    });
  } else {
    media.pause();
    if (activeNoteMedia === media) activeNoteMedia = null;
  }
}

function seekNote(id: string, ratio: number): void {
  const media = noteMediaElement(id);
  if (!media) return;
  const clamped = Math.max(0, Math.min(1, ratio));
  if (Number.isFinite(media.duration) && media.duration > 0) media.currentTime = media.duration * clamped;
  else {
    const wrapper = media.closest<HTMLElement>("[data-note-id]");
    const durationText = wrapper?.querySelector<HTMLElement>(".note-duration, .video-note-duration")?.textContent ?? "0:00";
    const [minutes, seconds] = durationText.split(":").map((part) => Number(part) || 0);
    media.currentTime = (minutes * 60 + seconds) * clamped;
  }
  updateNoteProgress(media);
}

function cycleNoteSpeed(id: string): void {
  const media = noteMediaElement(id);
  if (!media) return;
  const rates = [1, 1.5, 2];
  const current = rates.findIndex((rate) => Math.abs(rate - media.playbackRate) < 0.01);
  const next = rates[(current + 1) % rates.length] ?? 1;
  media.playbackRate = next;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-action="note-speed"]')) {
    if (button.dataset.id === id) button.textContent = `${next}×`;
  }
}

function toggleNoteMute(id: string): void {
  const media = noteMediaElement(id);
  if (!media) return;
  media.muted = !media.muted;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-action="note-mute"]')) {
    if (button.dataset.id !== id) continue;
    setInnerHtml(button, icon(media.muted ? "volumeMute" : "volume"));
    button.setAttribute("aria-label", media.muted ? "Включить звук" : "Выключить звук");
  }
}

function toggleNoteTranscript(id: string): void {
  const panel = document.getElementById(`note-transcript-${id}`);
  if (!panel) return;
  panel.hidden = !panel.hidden;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-action="note-transcript"]')) {
    if (button.dataset.id === id) button.setAttribute("aria-expanded", String(!panel.hidden));
  }
}

async function transcribeNote(id: string, button: HTMLButtonElement | null): Promise<void> {
  if (button) button.disabled = true;
  try {
    await apiFetch(`/attachments/${encodeURIComponent(id)}/transcribe`, { method: "POST" });
    await loadMessages();
    render();
  } catch (error) {
    if (button) button.disabled = false;
    handleError(error);
  }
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
      const thumbnail = await createImageThumbnail(file);
      if (thumbnail) {
        form.append("thumbnail", thumbnail.blob, "thumb.jpg");
        form.append("width", String(thumbnail.width));
        form.append("height", String(thumbnail.height));
      }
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
  const [res, packsRes, cliRes, cliExecRes] = await Promise.all([
    apiFetch<{ skills: SkillSummary[] }>(`/skills${query}`),
    apiFetch<{ packs: SkillPack[] }>("/skills/packs").catch(() => ({ packs: [] })),
    apiFetch<{ skills: CliSkillItem[] }>("/skills/cli-skills").catch(() => ({ skills: [] })),
    apiFetch<{ executions: CliSkillExecutionItem[] }>("/skills/cli-skills/executions?limit=20").catch(() => ({ executions: [] })),
  ]);
  state.skills = res.skills;
  state.skillPacks = packsRes.packs;
  state.cliSkills = cliRes.skills;
  state.cliSkillExecutions = cliExecRes.executions;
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

async function loadConnectors(): Promise<void> {
  const res = await apiFetch<{ connectors: ConnectorSummary[] }>("/connectors");
  state.connectors = res.connectors;
}

async function loadEnvironments(): Promise<void> {
  const [envRes, mcpRes] = await Promise.allSettled([
    apiFetch<{ environments: EnvironmentSummary[] }>("/environments"),
    apiFetch<{ tools: McpToolSummary[] }>("/mcp"),
  ]);
  if (envRes.status === "fulfilled") state.environments = envRes.value.environments;
  if (mcpRes.status === "fulfilled") state.mcpTools = mcpRes.value.tools;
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

async function loadAssistantStyle(): Promise<void> {
  try {
    const res = await apiFetch<{ style: AssistantStyle | null }>("/assistant-style");
    state.assistantStyle = res.style ?? null;
  } catch {
    state.assistantStyle = null;
  }
}

async function loadPushState(): Promise<void> {
  const [subs, notes, status, prefs, summary] = await Promise.all([
    apiFetch<{ subscriptions: Array<{ id: string }> }>("/push/subscriptions"),
    apiFetch<{ notifications: AppNotification[] }>("/push/notifications"),
    apiFetch<NonNullable<AppState["pushStatus"]>>("/push/status").catch(() => null),
    apiFetch<{ preferences: AppState["notificationPreferences"] }>("/push/preferences").catch(() => null),
    apiFetch<{ badgeCount: number }>("/push/summary").catch(() => null),
  ]);
  state.pushSubscribed = subs.subscriptions.length > 0;
  state.notifications = notes.notifications;
  state.pushStatus = status;
  if (prefs?.preferences) state.notificationPreferences = prefs.preferences;
  if (summary) applyNotificationSummary(summary);
  else refreshAppBadge();
}

async function loadSecretaryAccess(): Promise<void> {
  try {
    const res = await apiFetch<{ ok: boolean; enabled: boolean; available: boolean }>("/settings/secretary-access");
    state.secretaryCrossRoomAccess = res.enabled === true;
    state.canManageSecretaryAccess = res.available === true;
  } catch {
    state.secretaryCrossRoomAccess = false;
    state.canManageSecretaryAccess = false;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

function pushClientInfo(): NonNullable<SettingsModel["pushClient"]> {
  const nav = navigator as Navigator & { standalone?: boolean };
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches === true || nav.standalone === true;
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const permission = "Notification" in window ? Notification.permission : "unsupported";
  return { ios, standalone, permission, supported, secureContext: window.isSecureContext };
}

async function getPushRegistration(): Promise<ServiceWorkerRegistration> {
  if (!("serviceWorker" in navigator)) throw new Error("Service Worker недоступен");
  if (!navigator.serviceWorker.controller) {
    await navigator.serviceWorker.register(toTrustedScriptUrl("./sw.js"), { scope: "./" }).catch(() => undefined);
  }
  const timeout = Promise.withResolvers<never>();
  const timer = window.setTimeout(() => timeout.reject(new Error("Service Worker не запустился. Обновите страницу и попробуйте снова.")), 15_000);
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

async function enablePush(): Promise<void> {
  try {
    if (!state.meta?.features.push) {
      toast(state.pushStatus?.source === "invalid" ? "Push: ошибка VAPID-ключей на сервере" : "Push не настроен на сервере (нужен VAPID)", "error");
      return;
    }
    const client = pushClientInfo();
    if (!client.secureContext) {
      toast("Уведомления работают только по HTTPS", "error");
      return;
    }
    if (!client.supported) {
      toast("Браузер не поддерживает Web Push", "error");
      return;
    }
    if (client.ios && !client.standalone) {
      toast("На iPhone добавьте приложение на экран «Домой» и откройте его оттуда", "error");
      return;
    }
    if (client.permission === "denied") {
      toast("Уведомления запрещены в настройках браузера/телефона", "error");
      return;
    }
    const permission = client.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (permission !== "granted") {
      toast("Разрешите уведомления в браузере", "error");
      return;
    }
    const registration = await getPushRegistration();
    const keyRes = await apiFetch<{ publicKey: string }>("/push/vapid-public-key");
    const applicationServerKey = urlBase64ToUint8Array(keyRes.publicKey);
    let existing = await registration.pushManager.getSubscription();
    if (existing?.options?.applicationServerKey) {
      const raw: unknown = existing.options.applicationServerKey;
      const currentBytes = raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : raw && typeof raw === "object" && "buffer" in raw
          ? new Uint8Array((raw as ArrayBufferView).buffer, (raw as ArrayBufferView).byteOffset, (raw as ArrayBufferView).byteLength)
          : null;
      const sameKey = currentBytes !== null && currentBytes.length === applicationServerKey.length && currentBytes.every((value, index) => value === applicationServerKey[index]);
      if (!sameKey) {
        await existing.unsubscribe();
        existing = null;
      }
    }
    const subscription = existing ?? (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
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
  } catch (error) {
    toast(error instanceof Error ? error.message : "Не удалось включить уведомления", "error");
  }
}

async function savePushPreferences(): Promise<void> {
  try {
    const roomEl = document.getElementById("notify-room-mode") as HTMLSelectElement | null;
    const checked = (id: string): boolean => (document.getElementById(id) as HTMLInputElement | null)?.checked === true;
    const roomMessages = roomEl?.value === "mentions" || roomEl?.value === "muted" ? roomEl.value : "all";
    const result = await apiFetch<{ preferences: AppState["notificationPreferences"] }>("/push/preferences", {
      method: "PUT",
      body: JSON.stringify({
        roomMessages,
        repeatImportant: checked("notify-repeat-important"),
        personalMessages: checked("notify-personal-messages"),
        reminders: checked("notify-reminders"),
        approvals: checked("notify-approvals"),
        tasks: checked("notify-tasks"),
        digests: checked("notify-digests"),
        invites: checked("notify-invites"),
        system: checked("notify-system"),
      }),
    });
    state.notificationPreferences = result.preferences;
    render();
    toast("Настройки уведомлений сохранены");
  } catch (error) {
    toast(error instanceof Error ? error.message : "Не удалось сохранить настройки уведомлений", "error");
  }
}

async function testPush(): Promise<void> {
  try {
    const result = await apiFetch<{ ok: boolean; status?: string; error?: string | null }>("/push/test", { method: "POST" });
    await loadPushState();
    render();
    if (result.ok) toast("Тестовое уведомление отправлено");
    else toast(`Уведомление не доставлено: ${result.error ?? result.status ?? "ошибка"}`, "error");
  } catch (error) {
    toast(error instanceof Error ? error.message : "Не удалось отправить тестовое уведомление", "error");
  }
}

async function disablePush(): Promise<void> {
  try {
    if ("serviceWorker" in navigator && "PushManager" in window) {
      const registration = await getPushRegistration();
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
  } catch (error) {
    toast(error instanceof Error ? error.message : "Не удалось отключить уведомления", "error");
  }
}

async function loadCalendar(): Promise<void> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow";
  const today = new Date().toISOString().slice(0, 10);
  const from = state.calendar?.from ?? today;
  const to = state.calendar?.to ?? new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
  try {
    const res = await apiFetch<{ from: string; to: string; tz: string; days: Array<{ date: string; items: Array<Record<string, unknown>>; counts: Record<string, number> }> }>(`/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&tz=${encodeURIComponent(tz)}`);
    state.calendar = { from: res.from, to: res.to, tz: res.tz, days: res.days as never, selected: state.calendar?.selected ?? today, today };
  } catch (error) {
    state.calendar = { from, to, tz, days: [], selected: today, today, error: error instanceof Error ? error.message : "Не удалось загрузить календарь" };
  }
}

/** W-P2: источники календаря (Google-коннектор + .ics-подписки). */
async function loadCalendarSources(): Promise<void> {
  try {
    const res = await apiFetch<unknown>("/calendar/sources");
    state.calendarSources = parseCalendarSources(res);
  } catch {
    state.calendarSources = null;
  }
}

/** W-P2: догрузка произвольного диапазона (вид «Месяц» — 42 дня). */
async function loadCalendarRange(from: string, to: string): Promise<void> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow";
  try {
    const res = await apiFetch<{ from: string; to: string; tz: string; days: Array<{ date: string; items: Array<Record<string, unknown>>; counts: Record<string, number> }> }>(`/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&tz=${encodeURIComponent(tz)}`);
    state.calendar = { from: res.from, to: res.to, tz: res.tz, days: res.days as never, selected: state.calendar?.selected ?? state.calendar?.today ?? new Date().toISOString().slice(0, 10), today: state.calendar?.today ?? new Date().toISOString().slice(0, 10) };
  } catch {
    // тихо: остаётся прежний диапазон
  }
}

async function loadMembers(): Promise<void> {
  const res = await apiFetch<{ members: MemberSummary[] }>("/members");
  state.members = res.members;
}

async function loadAssignments(): Promise<void> {
  const role = state.me?.user.role;
  const [res] = await Promise.all([
    apiFetch<{ assignments: AssignmentSummary[] }>("/assignments"),
    role === "owner" || role === "admin" ? loadMembers() : Promise.resolve(),
  ]);
  state.assignments = res.assignments;
}

function screenHtml(): string {
  if (state.error) {
    return `<div class="error-banner">${esc(state.error)} <button class="btn small sec" data-action="retry" style="margin-left:8px">Повторить</button></div>${screenBodyHtml()}`;
  }
  return screenBodyHtml();
}

function screenBodyHtml(): string {
  switch (state.screen) {
    case "chat": return threadTimelineScreenHtml(threadTimelineModel());
    case "rooms":
      return roomsScreenHtml({
        spaces: state.spaces,
        activeSpaceId: state.activeSpaceId,
        spacesLoading: state.spacesLoading,
        rooms: state.rooms,
        spaceMembers: state.spaceMembers,
        currentUserId: state.me?.user.id,
        createRoomOpen: state.createRoomOpen,
        createRoomMode: state.createRoomMode,
        canManage: state.me?.user.role === "owner" || state.me?.user.role === "admin",
        activeTab: state.roomsTab,
        people: peopleModel(),
        query: state.roomsQuery,
        mobile: isFlagEnabled("design2027") && isMobile2027(),
      });
    case "calendar":
      return calendarScreenHtml(state.calendar as never, {
        dock: isFlagEnabled("calendarDock"),
        view: state.calendarView,
        sources: state.calendarSources ?? undefined,
        sourcesForm: state.calendarSourcesForm,
        mobile: isFlagEnabled("design2027") && isMobile2027(),
        inlineSources: !isFlagEnabled("design2027"),
      });
    case "tasks":
      return tasksScreenHtml({
        tasks: state.tasks,
        reminders: state.reminders,
        programs: { orders: state.programsOrders, loading: state.programsLoading },
      });
    case "memory":
      return memoryScreenHtml({ items: state.memory, query: state.memoryQuery });
    case "providers":
      return providersScreenHtml({ providers: state.providers });
    case "widgets":
      return widgetsScreenHtml({ widgets: state.widgets, widgetDoc: state.widgetDoc });
    case "approvals":
      return approvalsScreenHtml({ approvals: state.approvals });
    case "inbox":
      return inboxScreenHtml({
        items: state.inboxItems,
        approvals: state.inboxApprovals,
        counts: state.inboxCounts,
        filter: state.inboxFilter,
      });
    case "action-center":
      return actionCenterScreenHtml({ snapshot: state.actionCenter, loading: state.actionCenterLoading, tab: state.actionCenterTab });
    case "run-detail":
      return runDetailScreenHtml({ detail: state.selectedRun, loading: state.selectedRunLoading });
    case "artifacts":
      return artifactsScreenHtml({ artifacts: state.artifacts, apiBase: API_BASE });
    case "jobs":
      return jobsScreenHtml({ jobs: state.jobs });
    case "connectors":
      return connectorsScreenHtml({ connectors: state.connectors, result: state.connectorResult });
    case "environments":
      return environmentsScreenHtml({ environments: state.environments, mcpTools: state.mcpTools });
    case "skills":
      return skillsScreenHtml({
        owner: state.me?.user.role === "owner",
        canManage: state.spaces.some(
          (space) => space.id === state.skillSpaceId && (space.role === "space_owner" || space.role === "space_admin"),
        ),
        spaces: state.spaces,
        spaceId: state.skillSpaceId,
        rooms: state.skillRooms,
        roomId: state.skillRoomId,
        skills: state.skills,
        packs: state.skillPacks,
        importPreview: state.skillImportPreview,
        importApprovalId: state.skillImportApprovalId,
        cliSkills: {
          skills: state.cliSkills,
          executions: state.cliSkillExecutions,
          canManage: state.me?.user.role === "owner" || state.me?.user.role === "admin",
          viewerId: state.me?.user.id ?? null,
        },
      });
    case "finance":
      return financeScreenHtml({
        summary: state.financeSummary,
        mixed: state.financeMixed,
        expenses: state.financeExpenses,
        invoices: state.financeInvoices,
      });
    case "members":
      return membersScreenHtml({ members: state.members });
    case "assignments":
      return assignmentsScreenHtml({
        canManage: state.me?.user.role === "owner" || state.me?.user.role === "admin",
        canInvite: state.me?.user.role === "owner",
        members: state.members,
        assignments: state.assignments,
        shareInviteUrl: state.shareInviteUrl,
        shareTelegramUrl: state.shareTelegramUrl,
        assignmentEvents: state.assignmentEvents,
        assignmentEventsTitle: state.assignmentEventsTitle,
      });
    case "search":
      return searchScreenHtml({ query: state.searchQuery, results: state.searchResults as never });
  case "digest":
    return digestScreenHtml({ digest: state.digest });
  case "host":
    return hostScreenHtml({ proposals: hostProposals, operations: hostOperations, workflowRuns });
  case "devices":
    return devicesScreenHtml({
      devices: state.devices,
      pairCode: state.devicesPairCode,
      pairExpiresAt: state.devicesPairCodeExpiresAt,
      pending: state.devicesPairPending,
    });
    case "workflows":
      return workflowsScreenHtml({ workflowRuns });
    case "traces": return tracesScreenHtml({ chats: state.workingChats, trace: state.selectedTrace });
    case "automations": return automationsScreenHtml({
      automations: state.control.automations,
      goals: state.control.goals,
      progress: state.control.progress,
      ...(automationDeepLinkDraft ? { draft: automationDeepLinkDraft } : {}),
      conversations: state.conversations.map((item) => ({ id: item.id, ...(item.title ? { title: item.title } : {}) })),
    });
    case "plans": return plansScreenHtml({ plans: state.control.plans, profiles: state.control.agentProfiles, workspaces: state.control.workspaces });
    case "governance":
      return governanceScreenHtml({
        hooks: state.control.hooks,
        plugins: state.control.plugins,
        permissionProfiles: state.control.permissionProfiles,
        guardianReviews: state.control.guardianReviews,
        runtimeProfiles: state.control.runtimeProfiles,
        policySets: state.control.policySets,
        cachePolicies: state.control.cachePolicies,
      });
    case "workspace-ops":
      return workspaceOpsScreenHtml({
        workspaces: state.control.workspaces,
        selectedWorkspaceId: state.control.selectedWorkspaceId,
        tasks: state.control.kanbanTasks,
        watchRules: state.control.watchRules,
        qaRuns: state.control.qaRuns,
        checkpoints: state.control.checkpoints,
      });
    case "settings": {
      const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
      return settingsScreenHtml({
        user: state.me?.user,
        permissionMode: state.permissionMode,
        canManagePolicy: isAdmin,
        usage: state.usage,
        dailyTokenBudget: state.dailyTokenBudget,
        meta: state.meta,
        voiceSettings: state.voiceSettings,
        pushSubscribed: state.pushSubscribed,
        notificationPreferences: state.notificationPreferences,
        pushStatus: state.pushStatus,
        pushClient: pushClientInfo(),
        notifications: state.notifications,
        unreadNotificationCount: state.notificationBadgeCount,
        secretaryCrossRoomAccess: state.secretaryCrossRoomAccess,
        canManageSecretaryAccess: state.canManageSecretaryAccess,
        origin: location.origin,
        builtinAi: detectBuiltinAi(),
        assistantStyle: state.assistantStyle,
        canEditAssistantStyle: isAdmin,
        installAvailable: installPrompt?.isAvailable() ?? false,
        themePreference: readThemePreference(),
        design2027: isFlagEnabled("design2027"),
      });
    }
    case "design":
      return designGalleryScreenHtml();
    case "more":
      return moreScreenHtml({
        canUse,
        isOwner: state.me?.user.role === "owner",
        isAdmin: state.me?.user.role === "owner" || state.me?.user.role === "admin",
      });
  }
}

function backdropCloseAction(backdrop: string | undefined): string {
  if (backdrop === "room-agent") return "close-room-agent";
  if (backdrop === "intents") return "close-intents";
  if (backdrop === "chat-bulk") return "close-chat-bulk";
  if (backdrop === "person" || backdrop === "people-add" || backdrop === "people-invite" || backdrop === "people-invite-result" || backdrop === "people-reentry-result") return "people-close-modal";
  return "close-create-room";
}

function syncNativeDialogs(): void {
  document.querySelectorAll<HTMLDialogElement>("dialog[data-native-dialog]").forEach((dialog) => {
    if (dialog.open) return;
    if (typeof dialog.showModal === "function") {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute("open", "");
      }
    } else {
      dialog.setAttribute("open", "");
    }
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      void handleAction(backdropCloseAction(dialog.dataset.backdrop), dialog);
    }, { once: true });
  });
}

let devicesExpiryTimer: number | null = null;

function scheduleDevicePairRefresh(): void {
  if (devicesExpiryTimer !== null) {
    clearTimeout(devicesExpiryTimer);
    devicesExpiryTimer = null;
  }
  if (state.screen !== "devices") return;
  const now = Date.now();
  const upcoming = [state.devicesPairCodeExpiresAt, ...state.devicesPairPending.map((item) => item.expiresAt)]
    .filter(Boolean)
    .map((value) => Date.parse(String(value)))
    .filter((value) => Number.isFinite(value) && value > now);
  if (upcoming.length === 0) return;
  const delay = Math.max(50, Math.min(Math.min(...upcoming) - now + 150, 10 * 60_000));
  devicesExpiryTimer = window.setTimeout(() => {
    devicesExpiryTimer = null;
    render();
  }, delay);
}

/** F2: заголовок документа и вкладки/истории — по текущему экрану. */
function documentTitle(): string {
  if (!state.me) return "Гриша-Секретарь";
  const title = screenTitle();
  return title === "Гриша-Секретарь" ? title : `${title} — Гриша`;
}

function render(): void {
  const app = document.getElementById("app");
  if (!app) return;
  document.body.classList.remove("lightbox-open");
  if (typeof document !== "undefined") document.title = documentTitle();
  if (!state.me) {
    setInnerHtml(app, state.booting ? loginBootHtml() : loginHtml());
    return;
  }
  if (state.screen === "chat") {
    renderThread(app);
    return;
  }
  const design = isFlagEnabled("design2027");
  const toastHtml = state.toast ? `<div class="toast ${state.toast.kind === "error" ? "error" : ""}" role="${state.toast.kind === "error" ? "alert" : "status"}" aria-live="${state.toast.kind === "error" ? "assertive" : "polite"}"><span>${esc(state.toast.text)}</span></div>` : "";
  if (design) {
    const mobile = isMobile2027();
    const rawBody = state.booting ? `<div class="skeleton sk"></div><div class="skeleton sk short"></div>` : screenHtml();
    const body = rawBody.includes('class="screen') ? rawBody : `<div class="screen">${rawBody}</div>`;
    if (mobile) {
      const mobileActions = `<div class="grow"></div><button class="iconb" type="button" data-action="open-command-palette" aria-label="Поиск и команды" data-tip="Поиск и команды">${icon("search")}</button><button class="iconb" type="button" data-action="go-screen" data-screen="more" aria-label="Ещё" data-tip="Ещё">${icon("more")}</button>`;
      const mobileHead = /<h1[\s>]/.test(body) ? "" : `<header class="ph-top"><div><h1 class="ph-title">${esc(screenTitle())}</h1><small>${esc(screenSubtitle())}</small></div>${mobileActions}</header>`;
      setInnerHtml(app, `<a class="skip" href="#content">Перейти к содержимому</a><div class="scr app-shell">
        ${offlineBannerHtml()}
        ${mobileHead}
        <main class="content" id="content" tabindex="-1">${body}</main>
        ${toastHtml}
        ${mobileNavSlotHtml()}
      </div>${calendarOverlaysHtml()}${taskDetailOverlayHtml()}${confirmDialogHtml(state.confirm)}`);
      syncNativeDialogs();
      scheduleDevicePairRefresh();
      return;
    }
    if (state.screen === "design") {
      setInnerHtml(app, `<a class="skip" href="#content">Перейти к содержимому</a><div class="page design-page">
        <div class="topline">
          <div class="brand"><div class="orb" aria-hidden="true"></div><div><b>Гриша — визуальный концепт 2027</b><small>«Тёплый графит + редакционная типографика» · компоненты, тред, мобайл</small></div></div>
          <div class="themer" role="group" aria-label="Тема">
            <button type="button" class="${state.theme === "light" ? "on" : ""}" data-action="set-theme" data-theme="light">Светлая</button>
            <button type="button" class="${state.theme === "dark" ? "on" : ""}" data-action="set-theme" data-theme="dark">Тёмная</button>
          </div>
          <button class="tech-btn" type="button" popovertarget="techTip" data-popover-target="techTip"><span class="dot"></span>Технологии</button>
          <div id="techTip" popover class="tip" style="anchor-name: --techanchor">View Transitions · scroll-driven · popover/anchor · container queries · field-sizing · text-box · color-mix · @starting-style</div>
          <button class="btn sec" type="button" data-action="go-screen" data-screen="more">← В меню</button>
        </div>
        <div class="caption">Компоненты</div>
        ${body}
      </div>${confirmDialogHtml(state.confirm)}`);
      syncNativeDialogs();
      scheduleDevicePairRefresh();
      return;
    }
    setInnerHtml(app, `<a class="skip" href="#content">Перейти к содержимому</a>
    <div class="page">
    <div class="${shellClasses({ design2027: true, threadMode: false })}">
      ${sidebarHtml()}
      <section class="main">
        ${state.screen === "calendar" ? "" : `<header class="appbar">
          <h1>${esc(screenTitle())}<small>${esc(screenSubtitle())}</small></h1>
          <div class="grow"></div>
          <button class="cmdk appbar-search-btn" type="button" data-action="open-command-palette" aria-label="Поиск и команды" data-tip="Поиск и команды">${icon("search")}<span>Поиск и команды</span><kbd>⌘K</kbd></button>
          ${installPrompt?.isAvailable() ? `<button class="iconb" type="button" data-action="install-pwa" aria-label="Установить приложение" data-tip="Установить приложение">⤓</button>` : ""}
          ${swUpdateAvailable ? `<button class="iconb" type="button" data-action="apply-update" aria-label="Обновить приложение" data-tip="Доступна новая версия">⟳</button>` : ""}
          <button class="iconb" type="button" data-action="toggle-theme" aria-label="Тема" data-tip="Тема">${state.theme === "dark" ? icon("sun") : icon("moon")}</button>
        </header>`}
        ${offlineBannerHtml()}
        <main class="content" id="content" tabindex="-1">${body}</main>
        ${toastHtml}
        ${mobileNavSlotHtml()}
      </section>
      ${inspectorHtml()}
    </div>
    </div>${calendarOverlaysHtml()}${taskDetailOverlayHtml()}${confirmDialogHtml(state.confirm)}`);
    syncNativeDialogs();
    scheduleDevicePairRefresh();
    return;
  }
  // Legacy (flag design2027 off) — без изменений.
  const nav = navButtonsHtml();
  setInnerHtml(app, `<a class="skip-link" href="#content">Перейти к содержимому</a><div class="${shellClasses({ design2027: false, threadMode: false })}">
    ${sidebarHtml()}
    <div class="app-main">
      <header class="topbar">
        <h1 class="title">${esc(screenTitle())}<small>${esc(screenSubtitle())}</small></h1>
        <button class="ov-command-trigger" type="button" data-action="open-command-palette" aria-label="Команды и поиск">${icon("search")}<span class="ov-command-trigger-label">Поиск и команды</span><kbd>⌘K</kbd></button>
        ${installPrompt?.isAvailable() ? `<button class="icon-btn" type="button" data-action="install-pwa" aria-label="Установить приложение" title="Установить приложение">⤓</button>` : ""}
        ${swUpdateAvailable ? `<button class="icon-btn" type="button" data-action="apply-update" aria-label="Обновить приложение" title="Доступна новая версия">⟳</button>` : ""}
        <button class="icon-btn" data-action="toggle-theme" aria-label="Тема">${state.theme === "dark" ? icon("sun") : icon("moon")}</button>
      </header>
      ${offlineBannerHtml()}
      <main class="content" id="content" tabindex="-1">
        ${state.booting ? `<div class="skeleton"></div><div class="skeleton short"></div>` : screenHtml()}
        ${toastHtml}
      </main>
      <nav class="bottomnav">${nav}</nav>
      ${mobileNavSlotHtml()}
    </div>
  </div>${confirmDialogHtml(state.confirm)}`);
  syncNativeDialogs();
  scheduleDevicePairRefresh();
  const input = document.getElementById("composer-input") as HTMLTextAreaElement | null;
  if (input && document.activeElement?.id !== "composer-input") input.value = state.composerText;
}

// ---------- events ----------
function adminActionContext() {
  return {
    apiFetch,
    render,
    toast,
    readValue,
    kickDevWorker,
    openScreen,
    openWidget,
    loadTrace,
    loadJobs,
    loadDevices,
    loadHost,
    loadConnectors,
    loadEnvironments,
    loadSkills,
    loadApprovals,
    loadInbox,
    loadUsage,
    loadSearch,
    loadDigest,
    loadFinance,
    loadMembers,
    loadAssignments,
    loadWidgets,
    loadActionCenter,
    loadRunDetail,
    openRunDetail,
    loadArtifactsList,
    showArtifact,
    deleteArtifact,
    createKernelRun,
  };
}

function roomsActionContext() {
  return {
    apiFetch,
    render,
    toast,
    readValue,
    handleError,
    openScreen,
    openRoom,
    loadOlderRoomMessages,
    createRoom,
    openDirectRoom,
    createSpace,
    loadRooms,
    loadRoomThread,
    loadMessages,
    loadActiveRoom,
    activeConversation,
    focusComposer,
    scrollThreadToBottom,
    updateThreadScrollButton,
    setComposerText,
    newChat,
  };
}

function peopleActionContext() {
  return {
    apiFetch,
    render,
    toast,
    loadPeople,
    loadPeopleCandidates,
    openRoom,
    openScreen: (screen: "rooms") => openScreen(screen),
  };
}

function workspaceActionContext() {
  return {
    apiFetch,
    render,
    toast,
    readValue,
    openScreen,
    openCommandPalette,
    openRoom,
    activeConversation,
    setComposerText,
    focusComposer,
    scrollThreadToBottom,
    boot,
    loadCurrent,
    kickDevWorker,
    subscribeTurn,
    sendMessage,
    cancelTurn,
    toggleVoice,
    toggleContinuousVoice,
    toggleLiveVoice,
    speak,
    loadTasks,
    createTask,
    createReminder,
    loadMemory,
    addMemory,
    createProvider,
    loadProviders,
    loadWidgets,
    enablePush,
    disablePush,
    testPush,
  };
}

/** W9: действия оболочки 2027 (колонка чатов, док календаря, попап агенды). */
async function handleDesign2027Action(action: string, el: HTMLElement): Promise<boolean> {
  if (action === "chat-open") {
    const kind = el.dataset.kind === "grisha" ? "grisha" : "room";
    const id = el.dataset.chatId ?? "";
    if (kind === "grisha") {
      await openScreen("chat");
      const conversation = state.conversations[0];
      if (conversation && state.conversationId !== conversation.id) {
        state.conversationId = conversation.id;
        await loadChat();
      }
      render();
      document.getElementById("composer-input")?.focus({ preventScroll: true });
      return true;
    }
    const target = resolveChatOpen("room", id);
    if (target.openRoomId) {
      await openRoom(target.openRoomId);
      render();
    }
    return true;
  }
  if (action === "calendar-day" || action === "calendar-today") {
    if (!state.calendar) return true;
    const date = action === "calendar-today" ? state.calendar.today : (el.dataset.date ?? "");
    if (!date) return true;
    state.calendar = { ...state.calendar, selected: date };
    render();
    return true;
  }
  if (action === "calendar-open") {
    if (!state.calendar) return true;
    const date = el.dataset.date ?? state.calendar.selected;
    state.caldockPop = caldockPopReducer(state.caldockPop ?? { open: false, date }, { type: "toggle", date });
    render();
    return true;
  }
  if (action === "caldock-close" || action === "caldock-dismiss") {
    if (!state.caldockPop) return true;
    state.caldockPop = caldockPopReducer(state.caldockPop, { type: "close" });
    render();
    return true;
  }
  if (action === "calendar-open-screen") {
    state.caldockPop = null;
    await openScreen("calendar");
    return true;
  }
  if (action === "composer-set") {
    const text = el.dataset.text ?? "";
    const field = document.getElementById("composer-input") as HTMLTextAreaElement | null;
    if (field) {
      field.value = text;
      field.focus();
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  }
  if (action === "calendar-item-open") {
    const id = el.dataset.id ?? "";
    const item = calendarAllItems().find((candidate) => candidate.id === id);
    if (!item) {
      toast("Событие не найдено", "error");
      return true;
    }
    state.calendarDetailId = id;
    render();
    return true;
  }
  if (action === "calendar-detail-close") {
    state.calendarDetailId = null;
    render();
    return true;
  }
  if (action === "calendar-event-close") {
    state.calendarEventForm = emptyEventForm(state.calendar?.tz ?? "");
    render();
    return true;
  }
  if (action === "calendar-item-open-room") {
    const roomId = el.dataset.roomId ?? "";
    state.calendarDetailId = null;
    if (roomId) await openRoom(roomId).catch(() => undefined);
    return true;
  }
  if (action === "calendar-item-edit") {
    const id = el.dataset.id ?? "";
    const item = calendarAllItems().find((candidate) => candidate.id === id);
    if (!item || item.kind !== "meeting" || item.source?.type !== "event") {
      toast("Редактирование доступно для событий календаря", "error");
      return true;
    }
    const start = item.startsAt ?? `${item.date}T10:00`;
    const end = item.endsAt ?? new Date((Number.isNaN(Date.parse(start)) ? Date.now() : Date.parse(start)) + 3_600_000).toISOString();
    state.calendarDetailId = null;
    state.calendarEventForm = {
      ...emptyEventForm(state.calendar?.tz ?? "", item.date),
      open: true,
      mode: "edit",
      id: item.source.id,
      title: item.title,
      startsAt: start,
      endsAt: end,
      allDay: item.allDay,
      roomId: item.roomId ?? "",
      timezone: state.calendar?.tz ?? item.date.slice(0, 10),
    };
    render();
    return true;
  }
  if (action === "calendar-item-delete") {
    const sourceId = el.dataset.sourceId ?? el.dataset.id ?? "";
    if (!sourceId) return true;
    state.confirm = {
      title: "Удалить событие?",
      text: "Событие будет удалено из календаря. Это действие нельзя отменить.",
      confirmLabel: "Удалить",
      action: "calendar-event-delete-confirm",
      payload: { id: sourceId.replace(/^event:/, "") },
      tone: "danger",
    };
    render();
    return true;
  }
  if (action === "calendar-event-delete-confirm") {
    const id = (el.dataset.id ?? "").replace(/^event:/, "");
    state.confirm = null;
    if (!id) return true;
    try {
      await apiFetch(`/calendar/events/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.calendarDetailId = null;
      toast("Событие удалено");
      await loadCalendar().catch(() => undefined);
    } catch (error) {
      toast(errorText(error), "error");
    }
    render();
    return true;
  }
  if (action === "task-open") {
    const taskId = el.dataset.taskId ?? "";
    if (!taskId) return true;
    state.taskDetailId = taskId;
    state.taskDetailTab = "overview";
    if (!state.tasks.some((task) => task.id === taskId)) await loadTasks().catch(() => undefined);
    render();
    return true;
  }
  if (action === "task-detail-tab") {
    state.taskDetailTab = el.dataset.tab === "activity" || el.dataset.tab === "files" ? el.dataset.tab : "overview";
    render();
    return true;
  }
  if (action === "task-detail-close") {
    state.taskDetailId = null;
    render();
    return true;
  }
  if (action === "design-toggle") {
    const next = !isFlagEnabled("design2027");
    setFlagOverride("design2027", next);
    applyDesignAttr(next);
    render();
    return true;
  }
  if (action === "task-accept" || action === "task-decline" || action === "task-complete") {
    const taskId = el.dataset.taskId ?? "";
    if (!taskId) return true;
    try {
      if (action === "task-accept") await apiFetch(`/tasks/${encodeURIComponent(taskId)}/accept`, { method: "POST", body: JSON.stringify({}) });
      else if (action === "task-decline") await apiFetch(`/tasks/${encodeURIComponent(taskId)}/decline`, { method: "POST", body: JSON.stringify({ reason: "Отклонено из карточки поручения" }) });
      else await apiFetch(`/tasks/${encodeURIComponent(taskId)}/status`, { method: "POST", body: JSON.stringify({ status: "done" }) });
      toast(action === "task-accept" ? "Поручение принято" : action === "task-decline" ? "Поручение отклонено" : "Поручение выполнено");
      await loadTasks().catch(() => undefined);
      if (state.screen === "calendar") await loadCalendar().catch(() => undefined);
      render();
    } catch (error) {
      toast(errorText(error), "error");
    }
    return true;
  }
  if (action === "code-copy") {
    const wrap = el.closest(".code-wrap");
    const code = wrap?.querySelector("code")?.textContent ?? "";
    if (!code) return true;
    try {
      await navigator.clipboard.writeText(code);
      el.textContent = "Скопировано";
      window.setTimeout(() => { el.textContent = "Копировать"; }, 1500);
    } catch {
      toast("Не удалось скопировать", "error");
    }
    return true;
  }
  if (action === "calendar-reload") {
    await Promise.all([loadCalendar(), loadCalendarSources()]);
    render();
    return true;
  }
  if (action === "calendar-view") {
    const view = el.dataset.view === "month" ? "month" : el.dataset.view === "day" ? "day" : "week";
    state.calendarView = view;
    if (view === "month") {
      const anchor = state.calendar?.selected ?? state.calendar?.today ?? new Date().toISOString().slice(0, 10);
      const first = `${anchor.slice(0, 7)}-01`;
      const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
      await loadCalendarRange(shiftDate(first, -lead), shiftDate(first, -lead + 41));
    }
    render();
    return true;
  }
  if (action === "calendar-ics-add") {
    state.calendarSourcesForm = { adding: true, provider: "ics", url: "", name: "", username: "", password: "", busy: false, error: "" };
    render();
    return true;
  }
  if (action === "calendar-caldav-add") {
    state.calendarSourcesForm = { adding: true, provider: "caldav", url: "", name: "", username: "", password: "", busy: false, error: "" };
    render();
    return true;
  }
  if (action === "calendar-ics-cancel") {
    state.calendarSourcesForm = { adding: false, url: "", name: "", busy: false, error: "" };
    render();
    return true;
  }
  if (action === "calendar-ics-save") {
    const form = state.calendarSourcesForm;
    if (!(form.url ?? "").trim()) {
      state.calendarSourcesForm = { ...form, error: "Укажите ссылку на .ics" };
      render();
      return true;
    }
    const caldav = form.provider === "caldav";
    if (caldav && (!form.username?.trim() || !form.password)) {
      state.calendarSourcesForm = { ...form, error: "Укажите логин и пароль CalDAV" };
      render();
      return true;
    }
    state.calendarSourcesForm = { ...form, busy: true, error: "" };
    render();
    try {
      const created = await apiFetch<{ connection: { id: string } }>("/calendar/connections", {
        method: "POST",
        body: JSON.stringify({
          url: (form.url ?? "").trim(),
          ...((form.name ?? "").trim() ? { name: (form.name ?? "").trim() } : {}),
          ...(caldav ? { provider: "caldav", username: form.username?.trim() ?? "", password: form.password ?? "" } : {}),
        }),
      });
      await apiFetch(`/calendar/connections/${encodeURIComponent(created.connection.id)}/sync`, { method: "POST", body: JSON.stringify({}) }).catch(() => undefined);
      state.calendarSourcesForm = { adding: false, url: "", name: "", busy: false, error: "" };
      await Promise.all([loadCalendarSources(), loadCalendar()]);
      toast("Календарь подключён");
    } catch (error) {
      state.calendarSourcesForm = { ...state.calendarSourcesForm, busy: false, error: errorText(error) };
    }
    render();
    return true;
  }
  if (action === "calendar-ics-sync") {
    const id = el.dataset.id ?? "";
    if (!id) return true;
    try {
      const res = await apiFetch<{ imported: number; skipped: number }>(`/calendar/connections/${encodeURIComponent(id)}/sync`, { method: "POST", body: JSON.stringify({}) });
      toast(`Синхронизировано: ${res.imported} новых, ${res.skipped} уже было`);
      await Promise.all([loadCalendarSources(), loadCalendar()]);
    } catch (error) {
      toast(errorText(error), "error");
    }
    render();
    return true;
  }
  if (action === "calendar-ics-delete") {
    const id = el.dataset.id ?? "";
    if (!id) return true;
    state.confirm = {
      title: "Удалить подписку?",
      text: "События из этого источника останутся в календаре, синхронизация остановится.",
      confirmLabel: "Удалить",
      action: "calendar-ics-delete-confirm",
      payload: { id },
      tone: "danger",
    };
    render();
    return true;
  }
  if (action === "confirm-cancel") {
    state.confirm = null;
    render();
    return true;
  }
  if (action === "calendar-ics-delete-confirm") {
    const id = el.dataset.id ?? "";
    state.confirm = null;
    if (!id) return true;
    try {
      await apiFetch(`/calendar/connections/${encodeURIComponent(id)}`, { method: "DELETE" });
      toast("Подписка удалена");
      await loadCalendarSources();
    } catch (error) {
      toast(errorText(error), "error");
    }
    render();
    return true;
  }
  if (action === "reminder-done") {
    const id = el.dataset.id ?? "";
    if (!id) return true;
    try {
      await apiFetch(`/reminders/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
      toast("Напоминание выполнено");
      await Promise.all([loadCalendar().catch(() => undefined), loadTasks().catch(() => undefined)]);
    } catch (error) {
      toast(errorText(error), "error");
    }
    render();
    return true;
  }
  if (action === "calendar-new") {
    const tz = state.calendar?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "Europe/Moscow";
    const date = state.calendar?.selected ?? state.calendar?.today ?? new Date().toISOString().slice(0, 10);
    state.calendarDetailId = null;
    state.calendarEventForm = { ...emptyEventForm(tz, date), open: true, mode: "create", timezone: tz };
    render();
    return true;
  }
  if (action === "calendar-event-save") {
    await saveCalendarEvent();
    return true;
  }
  return false;
}

async function handleAction(action: string, el: HTMLElement): Promise<void> {
  try {
    // Push permission must be requested while the user gesture is still active (iOS Safari).
    if (action === "push-enable") {
      await enablePush();
      return;
    }
    if (action === "push-disable") {
      await disablePush();
      return;
    }
    if (await handleDesign2027Action(action, el)) return;
    if (action === "push-test") {
      await testPush();
      return;
    }
    if (action === "push-save-prefs") {
      await savePushPreferences();
      return;
    }
    if (action === "push-read-all") {
      await markAllNotificationsRead();
      return;
    }
    if (await handleControlAction(action, el, { apiFetch, render, toast, readValue, loadCurrent })) return;
    if (await handleAdminAction(action, el, adminActionContext())) return;
    if (await handleRoomsAction(action, el, roomsActionContext())) return;
    if (await handlePeopleAction(action, el, peopleActionContext())) return;
    if (await handleWorkspaceAction(action, el, workspaceActionContext())) return;
    switch (action) {
      case "record-voice-note": {
        await startVoiceNoteRecording();
        return;
      }
      case "record-video-note": {
        await openVideoNoteCamera();
        return;
      }
      case "note-camera-start": {
        await startVideoNoteRecording();
        return;
      }
      case "note-camera-switch": {
        await switchNoteCamera();
        return;
      }
      case "note-stop": {
        noteRecorder?.stopAndSend();
        return;
      }
      case "note-cancel": {
        cancelNoteSession();
        return;
      }
      case "note-toggle": {
        toggleNotePlayback(el.dataset.id ?? "");
        return;
      }
      case "note-speed": {
        cycleNoteSpeed(el.dataset.id ?? "");
        return;
      }
      case "note-mute": {
        toggleNoteMute(el.dataset.id ?? "");
        return;
      }
      case "note-transcript": {
        toggleNoteTranscript(el.dataset.id ?? "");
        return;
      }
      case "note-transcribe": {
        if (el instanceof HTMLButtonElement) await transcribeNote(el.dataset.id ?? "", el);
        return;
      }
      case "note-seek": {
        return;
      }
      case "open-command-palette": {
        openCommandPalette();
        return;
      }
      case "summarize-chat": {
        const text = state.messages
          .slice(-12)
          .map((message) => `${message.role === "user" ? "Пользователь" : "Гриша"}: ${message.content}`)
          .join("\n");
        const summary = await localSummarize(text);
        if (!summary) {
          toast("Локальный AI недоступен в этом браузере", "error");
          return;
        }
        await openScreen("chat");
        state.composerText = summary;
        setComposerText(summary);
        focusComposer();
        toast("Локальная сводка вставлена в поле ввода");
        return;
      }
      case "palette-run": {
        const id = el.dataset.id ?? "";
        const query = paletteQuery.trim();
        closeOverlay("command-palette");
        if (id === "nav:people") {
          if (!isTenantAdminUser()) {
            toast("Недоступно для вашей роли", "error");
            return;
          }
          state.roomsTab = "people";
          state.peopleModal = null;
          state.selectedPersonId = null;
          await openScreen("rooms");
          return;
        }
        if (id.startsWith("nav:")) {
          const screen = el.dataset.screen as Screen | undefined;
          if (screen === "rooms") state.roomsTab = "rooms";
          if (screen) await openScreen(screen);
          return;
        }
        if (id === "ai:ask" || query) {
          await openScreen("chat");
          if (query) {
            state.composerText = query;
            setComposerText(query);
            focusComposer();
          }
          return;
        }
        return;
      }
      case "apply-update": {
        swUpdates?.requestUpdate();
        return;
      }
      case "flush-outbox": {
        await flushOutbox();
        render();
        return;
      }
      case "install-pwa": {
        if (!installPrompt) return;
        const outcome = await installPrompt.prompt();
        if (outcome === "unavailable") return;
        toast(outcome === "accepted" ? "Приложение устанавливается" : "Установка отложена");
        return;
      }
      case "onboarding-dismiss": {
        state.onboardingDismissed = true;
        dismissOnboarding();
        render();
        return;
      }
      case "toggle-theme": {
        const next = state.theme === "dark" ? "light" : "dark";
        localStorage.setItem(THEME_STORAGE_KEY, next);
        state.theme = applyDocumentTheme(next);
        render();
        return;
      }
      case "set-theme": {
        const pref = el.dataset.theme as ThemePreference | undefined;
        if (pref !== "light" && pref !== "dark" && pref !== "system") return;
        localStorage.setItem(THEME_STORAGE_KEY, pref);
        state.theme = applyDocumentTheme(pref);
        render();
        return;
      }
      case "detect-timezone": {
        const select = document.getElementById("profile-tz") as HTMLSelectElement | null;
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (!select || !tz) return;
        if (![...select.options].some((option) => option.value === tz)) {
          const option = document.createElement("option");
          option.value = tz;
          option.textContent = tz;
          select.append(option);
        }
        select.value = tz;
        return;
      }
      case "nav": {
        const screen = el.dataset.screen as Screen | undefined;
        if (screen === "rooms") state.roomsTab = "rooms";
        if (screen) await openScreen(screen);
        return;
      }
  case "go-screen": {
    const screen = el.dataset.screen as Screen | undefined;
    if (screen) await openScreen(screen);
    return;
  }
  case "barge-in-live": {
    triggerLiveBargeIn("manual");
    return;
  }
  case "live-approval-approve":
  case "live-approval-reject": {
    const approvalId = el.dataset.id ?? "";
    if (approvalId) {
      sendLiveJson({ type: "approval.decision", approvalId, decision: action === "live-approval-approve" ? "approve" : "reject" });
    }
    return;
  }
  case "live-diag-copy": {
   const text = liveDiag.text(200);
   void navigator.clipboard?.writeText(text).then(() => toast("Диагностика скопирована"), () => toast("Не удалось скопировать диагностику", "error"));
   return;
 }
 case "live-diag-upload": {
   uploadLiveDiagnostics("manual");
   toast("Диагностика отправлена инженеру");
   return;
 }
  case "live-artifact-open": {
    const id = el.dataset.id ?? "";
    if (id) void showArtifact(id);
    return;
  }
  case "artifact-share": {
    const id = el.dataset.id ?? "";
    const artifact = state.artifacts.find((item) => item.id === id) ?? (state.selectedArtifact?.id === id ? state.selectedArtifact : null);
    if (!artifact) return;
    const outcome = await shareOutbound({
      title: "Артефакт Гриши",
      text: [artifact.kind, artifact.summary].filter(Boolean).join("\n"),
    });
    if (outcome === "shared") toast("Отправлено");
    else if (outcome === "copied") toast("Описание артефакта скопировано");
    else if (outcome === "cancelled") toast("Отправка отменена");
    else toast("Не удалось поделиться", "error");
    return;
  }
  case "toggle-live-echo-mode": {
    state.liveHalfDuplex = !state.liveHalfDuplex;
    localStorage.setItem("griha_live_half_duplex", state.liveHalfDuplex ? "1" : "0");
    render();
    toast(state.liveHalfDuplex ? "Полудуплекс: микрофон ждёт окончания ответа" : "Дуплекс: можно перебивать голосом");
    return;
  }
  default:
        return;
    }
  } catch (error) {
    handleError(error);
  }
}

/** W-P6: перерисовка только списка комнат при поиске. */
function refreshRoomsList(): void {
  const list = document.getElementById("rooms-list-2027");
  if (!list) return;
  const filtered = filterRooms([...state.rooms].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)), state.roomsQuery);
  setInnerHtml(list, filtered.length ? roomsListHtml(filtered) : `<div class="empty"><div class="tiny">Ничего не найдено</div></div>`);
}

function inputEventContext() {
  return {
    refreshChatColumn,
    refreshRoomsList,
    apiFetch,
    updatePersonRooms: async (userId: string, roomIds: string[]) => {
      const spaceId = state.peopleData?.space.id ?? state.activeSpaceId;
      if (!spaceId) return;
      await apiFetch(`/spaces/${encodeURIComponent(spaceId)}/people/${encodeURIComponent(userId)}/rooms`, {
        method: "PUT",
        body: JSON.stringify({ roomIds }),
      });
      await loadPeople();
      render();
      toast("Комнаты обновлены");
    },
    setPersonChatAccess: async (userId: string, enabled: boolean) => {
      await apiFetch(`/members/${encodeURIComponent(userId)}/chat-access`, {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
      await loadPeople();
      render();
      toast(enabled ? "Доступ к личному чату выдан" : "Доступ к личному чату отозван");
    },
    render,
    handleError,
    selectSpace,
    loadSkills,
    subscribeConversation,
    loadMessages,
    scrollThreadToBottom,
    newChat,
    uploadAttachmentFiles,
    autoGrowComposer,
    updateComposerControlsDOM,
    sendMessage,
    loadMemory,
    loadSearch,
    openScreen,
    openCommandPalette,
  };
}

function beginSendPress(event: PointerEvent, button: HTMLElement): void {
  if (event.button !== 0 && event.pointerType === "mouse") return;
  if (button.dataset.mode !== "send") return;
  if (state.meta?.features.voiceNotes !== true) return;
  if (state.recording || state.voiceTranscribing || state.noteUploading || state.noteRecording) return;
  if (holdVoiceIntent) return;
  holdVoiceSuppressClick = false;
  const intent: HoldVoiceIntent = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    button,
    timer: null,
    recording: false,
    released: false,
    cancel: false,
  };
  holdVoiceIntent = intent;
  intent.timer = window.setTimeout(() => {
    if (holdVoiceIntent !== intent || intent.cancel || intent.released) return;
    intent.timer = null;
    intent.recording = true;
    holdVoiceSuppressClick = true;
    noteHoldHint = "Отпустите — отправить · сдвиньте влево/вверх — отмена";
    button.classList.add("pressing");
    const hint = document.getElementById("note-hold-hint");
    if (hint) hint.textContent = noteHoldHint;
    void startVoiceNoteRecording().then(() => {
      if (holdVoiceIntent !== intent) return;
      button.classList.remove("pressing", "cancel");
      if (intent.cancel) {
        noteRecorder?.cancel();
        holdVoiceIntent = null;
        return;
      }
      if (intent.released) {
        if (noteRecorder?.isRecording) noteRecorder.stopAndSend();
        holdVoiceIntent = null;
      }
    });
  }, HOLD_VOICE_DELAY_MS);
}

function finishSendPress(cancel: boolean): void {
  const intent = holdVoiceIntent;
  if (!intent) return;
  if (intent.timer !== null) {
    clearTimeout(intent.timer);
    intent.timer = null;
  }
  if (!intent.recording) {
    if (cancel || intent.cancel) holdVoiceSuppressClick = true;
    holdVoiceIntent = null;
    return;
  }
  intent.cancel = intent.cancel || cancel;
  intent.released = true;
  holdVoiceSuppressClick = true;
  const hint = document.getElementById("note-hold-hint");
  if (hint) hint.textContent = intent.cancel ? "Отпустите — отменить запись" : "Отпустите — отправить";
  if (noteRecorder?.isRecording) {
    if (intent.cancel) noteRecorder.cancel();
    else noteRecorder.stopAndSend();
    holdVoiceIntent = null;
  }
}

document.addEventListener("pointerdown", (event) => {
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>("#send-btn") : null;
  if (!target || target.dataset.action !== "send-message") return;
  beginSendPress(event, target);
});
window.addEventListener("pointermove", (event) => {
  const intent = holdVoiceIntent;
  if (!intent || event.pointerId !== intent.pointerId) return;
  const dx = event.clientX - intent.startX;
  const dy = event.clientY - intent.startY;
  if (!intent.cancel && (dx < -80 || dy < -80)) {
    intent.cancel = true;
    if (intent.recording) {
      intent.button.classList.add("cancel");
      const hint = document.getElementById("note-hold-hint");
      if (hint) hint.textContent = "Отпустите — отменить запись";
    }
  }
});
window.addEventListener("pointerup", (event) => {
  if (!holdVoiceIntent || event.pointerId !== holdVoiceIntent.pointerId) return;
  finishSendPress(false);
});
window.addEventListener("pointercancel", (event) => {
  if (!holdVoiceIntent || event.pointerId !== holdVoiceIntent.pointerId) return;
  finishSendPress(true);
});

document.addEventListener("click", (event) => {
  const clicked = event.target as HTMLElement | null;
  if (!clicked) return;
  const backdrop = clicked.closest<HTMLElement>("[data-backdrop]");
if (backdrop && clicked === backdrop) {
  void handleAction(backdropCloseAction(backdrop.dataset.backdrop), backdrop);
  return;
}
  const target = clicked.closest<HTMLElement>("[data-action]");
  const action = target?.dataset.action;
  if (holdVoiceSuppressClick) {
    holdVoiceSuppressClick = false;
    event.preventDefault();
    return;
  }
  if (action === "note-seek" && target) {
    const rect = target.getBoundingClientRect();
    seekNote(target.dataset.id ?? "", (event.clientX - rect.left) / Math.max(1, rect.width));
  }
  const triggerRoomPanel = action === "room-members" || action === "room-invite" || action === "room-telegram";
  const inChatMenu = Boolean(clicked.closest('[data-popover="chat-menu"]') || action === "chat-menu");
  const inRoomPanel = Boolean(clicked.closest('[data-popover="room-panel"]') || triggerRoomPanel);
  let overlaysChanged = false;
  if (!inChatMenu && state.chatMenuOpen) {
    state.chatMenuOpen = false;
    overlaysChanged = true;
  }
  if (clicked.closest('[data-popover="chat-menu"]') && action && action !== "chat-menu") {
    state.chatMenuOpen = false;
    overlaysChanged = true;
  }
  if (!inRoomPanel && state.roomPanel) {
    state.roomPanel = null;
    overlaysChanged = true;
  }
  if (!target || !action) {
    if (overlaysChanged) render();
    return;
  }
  event.preventDefault();
  if (action === "hold-voice-note") return;
  if (overlaysChanged && action !== "open-create-room") render();
  void handleAction(action, target);
});
document.addEventListener("change", (event) => {
  const el = event.target;
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) handleChangeElement(el, inputEventContext());
});
document.addEventListener("input", (event) => {
  const el = event.target;
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) handleInputElement(el, inputEventContext());
});
document.addEventListener("keydown", (event) => handleKeydownEvent(event, inputEventContext()));
document.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (form.dataset.form === "composer") {
    event.preventDefault();
    void sendMessage();
  } else if (form.dataset.form === "calendar-event") {
    event.preventDefault();
    void saveCalendarEvent();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && state.recording) toggleVoice();
  if (document.hidden && noteRecorder && (state.noteRecording || state.noteCameraOpen)) noteRecorder.cancel();
  if (!document.hidden) {
    refreshPeopleIfVisible();
    void refreshNotificationBadge();
    setupNotificationSync();
    if (state.activeRoomId) {
      markVisibleRoomReadIfNeeded();
      markVisibleThreadRead();
    } else void markConversationReadIfNeeded(true);
  }
});
window.addEventListener("focus", () => {
  if (!state.me || !isReadingVisible()) return;
  void refreshNotificationBadge();
  if (state.activeRoomId) {
    markVisibleRoomReadIfNeeded();
    markVisibleThreadRead();
  } else void markConversationReadIfNeeded(true);
});
window.addEventListener("pageshow", () => {
  if (state.me) void refreshNotificationBadge();
});

function refreshPeopleIfVisible(): void {
  if (document.hidden || state.screen !== "rooms" || state.roomsTab !== "people" || !isTenantAdminUser() || !state.activeSpaceId) return;
  if (state.peopleLoading || state.peopleModal) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.matches("input, textarea, select, [contenteditable='true']")) return;
  void loadPeople()
    .then(() => {
      if (!peopleDataChanged || state.screen !== "rooms" || state.roomsTab !== "people" || state.peopleModal) return;
      const content = document.getElementById("content");
      const scrollTop = content?.scrollTop ?? 0;
      render();
      const nextContent = document.getElementById("content");
      if (nextContent) nextContent.scrollTop = scrollTop;
    })
    .catch(() => undefined);
}

window.setInterval(refreshPeopleIfVisible, 15_000);

installPrompt = createInstallPromptController({
  onChange: () => render(),
  onInstalled: () => toast("Приложение установлено"),
});
registerConnectivity((online) => {
  state.online = online;
  render();
  if (online) {
    void flushOutbox();
    void refreshNotificationBadge();
    setupNotificationSync();
    if (state.activeRoomId) markVisibleRoomReadIfNeeded();
    else void markConversationReadIfNeeded();
  } else void requestOutboxSync();
});
observeWebVitals((sample) => {
  perfSamples = [...perfSamples.slice(-19), sample];
  (window as Window & { __grihaVitals?: PerfSample[] }).__grihaVitals = perfSamples;
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    const data = event.data && typeof event.data === "object" ? event.data as Record<string, unknown> : null;
    if (!data) return;
    if (data.type === "griha-badge" && typeof data.badgeCount === "number") {
      state.notificationBadgeCount = Math.max(0, Math.floor(data.badgeCount));
      refreshAppBadge();
    } else if (data.type === "griha-notification-click" && typeof data.notificationId === "string") {
      void markNotificationRead(data.notificationId);
    } else if (data.type === "griha-push") {
      void refreshNotificationBadge();
    }
  });
  window.addEventListener("load", () => {
    swUpdates = setupServiceWorkerUpdates({
      swUrl: "./sw.js",
      onChange: (available) => {
        swUpdateAvailable = available;
        render();
        if (available) toast("Доступна новая версия — нажмите ⟳ в шапке");
      },
    });
  });
}
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    event.stopPropagation();
    openCommandPalette();
  }
}, true);
window.addEventListener("griha-outbox-sync", () => {
  void flushOutbox();
});
registerLaunchQueue(({ files }) => {
  if (files.length === 0) return;
  void (async () => {
    const dt = new DataTransfer();
    for (const item of files.slice(0, 5)) {
      try {
        dt.items.add(await item.file());
      } catch {
        // ignore malformed launch file
      }
    }
    await openScreen("chat");
    await uploadAttachmentFiles(dt.files);
    render();
  })();
});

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

installViewportLock();
initViewport();
void boot();
