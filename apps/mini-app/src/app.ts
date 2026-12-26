/**
 * Пульт Гриши — Telegram Mini App frontend.
 * Vanilla TS + shadcn/ui (base-nova · neutral) styles.
 */
import { isRecord } from "./guards.js";
import {
  ApiError,
  api,
  authWithTelegram,
  authWidgetSession,
  setApiToken,
  setWidgetSession,
  widgetApi,
  type WidgetBlockView,
  type WidgetView,
  type AssistantState,
  type AuditEntry,
  type ChatDetail,
  type ChatSummary,
  type Diagnostics,
  type EffectiveSetting,
  type InboxResponse,
  type InsightResponse,
  type IntegrationItem,
  type Me,
  type MemoryItem,
  type MetaResponse,
  type KernelActionCenterResponse,
  type OverviewResponse,
  type SimulationResult,
  type WidgetItem,
} from "./api.js";

interface TelegramWebApp {
  initData?: string;
  initDataUnsafe?: { start_param?: string };
  colorScheme?: "light" | "dark";
  ready?: () => void;
  expand?: () => void;
  close?: () => void;
  BackButton?: {
    show?: () => void;
    hide?: () => void;
    onClick?: (cb: () => void) => void;
  };
  onEvent?: (event: string, cb: () => void) => void;
}

const tg = (window as unknown as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;

const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/></svg>',
  chats: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.3 8.7 8.7 0 0 1-3.8-.9L3 21l1.8-4.8A8.2 8.2 0 0 1 3.5 11.5 8.4 8.4 0 0 1 12 3.2a8.4 8.4 0 0 1 9 8.3Z"/></svg>',
  assistant: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.2L19 10l-5.1 1.8L12 17l-1.9-5.2L5 10l5.1-1.8L12 3Z"/><path d="M19 16.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v16H4z"/><path d="M4 7l8 6 8-6"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
};

const ROOT_SCREENS = new Set(["home", "chats", "assistant", "inbox", "more", "runs"]);
const SCREEN_TITLES: Record<string, string> = {
  home: "Пульт Гриши",
  chats: "Группы",
  chat: "Группа",
  assistant: "Гриша",
  inbox: "Входящие",
  more: "Ещё",
  rules: "Правила",
  memory: "Память",
  insights: "Аналитика",
  widgets: "Виджеты и отчёты",
  integrations: "Интеграции",
  settings: "Настройки и диагностика",
  runs: "Запуски",
};
const KIND_LABELS: Record<string, string> = {
  decision: "Решение",
  question: "Вопрос",
  follow_up: "Follow-up",
  note: "Заметка",
};
const STATUS_LABELS: Record<string, string> = {
  confirmed: "Подтверждено",
  open: "Открыто",
  candidate: "Кандидат",
  answered: "Отвечено",
  done: "Выполнено",
  cancelled: "Отменено",
  superseded: "Заменено",
};
const CHAT_STATUS_LABELS: Record<string, string> = {
  active: "Активна",
  pending: "Требует настройки",
  archived: "Архив",
  disabled: "Отключена",
};
const CHAT_STATUS_CLASS: Record<string, string> = {
  active: "ok",
  pending: "warn",
  archived: "",
  disabled: "danger",
};

interface ToastState {
  message: string;
  undo?: (() => void) | null;
}

interface AppState {
  me: Me | null;
  authError: string | null;
  meta: MetaResponse | null;
  screen: string;
  chatId: string | null;
  chatTab: string;
  loading: boolean;
  error: string | null;
  theme: "light" | "dark";
  overview: OverviewResponse | null;
  inboxCounts: { approvals: number; moderation: number; learning: number; handoffs: number };
  chats: ChatSummary[] | null;
  chatSearch: string;
  chatFilter: string;
  chatDetail: ChatDetail | null;
  assistant: AssistantState | null;
  assistantRequiresRestart: boolean;
  inbox: InboxResponse | null;
  inboxFilter: string;
  actionCenter: KernelActionCenterResponse | null;
  memory: MemoryItem[] | null;
  memoryKind: string;
  insights: InsightResponse | null;
  widgets: WidgetItem[] | null;
  integrations: IntegrationItem[] | null;
  diagnostics: Diagnostics | null;
  audit: AuditEntry[] | null;
  simText: string;
  simFlags: { mention: boolean; reply: boolean; owner: boolean; bot: boolean; otherMention: boolean };
  simResult: SimulationResult | null;
  customRuleText: string;
  widgetTitle: string;
  widgetMode: boolean;
  widgetId: string | null;
  widgetLaunchToken: string;
  widget: WidgetView | null;
  widgetError: string | null;
  widgetFilters: Record<string, string>;
  widgetTabs: Record<string, number>;
  widgetCalendarMonth: Record<string, string>;
  widgetSelectedDay: Record<string, string>;
  widgetActionBusy: string | null;
  toast: ToastState | null;
  dialog: string | null;
}

const state: AppState = {
  me: null,
  authError: null,
  meta: null,
  screen: "home",
  chatId: null,
  chatTab: "overview",
  loading: true,
  error: null,
  theme: "light",
  overview: null,
  inboxCounts: { approvals: 0, moderation: 0, learning: 0, handoffs: 0 },
  chats: null,
  chatSearch: "",
  chatFilter: "all",
  chatDetail: null,
  assistant: null,
  assistantRequiresRestart: false,
  inbox: null,
  inboxFilter: "all",
  actionCenter: null,
  memory: null,
  memoryKind: "all",
  insights: null,
  widgets: null,
  integrations: null,
  diagnostics: null,
  audit: null,
  simText: "",
  simFlags: { mention: false, reply: false, owner: true, bot: false, otherMention: false },
  simResult: null,
  customRuleText: "",
  widgetTitle: "",
  widgetMode: false,
  widgetId: null,
  widgetLaunchToken: "",
  widget: null,
  widgetError: null,
  widgetFilters: {},
  widgetTabs: {},
  widgetCalendarMonth: {},
  widgetSelectedDay: {},
  widgetActionBusy: null,
  toast: null,
  dialog: null,
};

let navStack: string[] = [];
let routeSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] ?? char));
}

function mask(value: string, keep = 4): string {
  if (value.length <= keep * 2) return value;
  return `${value.slice(0, keep)}…${value.slice(-keep)}`;
}

function fmtDate(iso?: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function fmtRelative(iso?: string): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "—";
  if (ms < 60_000) return "только что";
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} мин назад`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} ч назад`;
  return new Date(iso).toLocaleDateString("ru-RU", { day: "2-digit", month: "short" });
}

function statusClass(status: string): string {
  return CHAT_STATUS_CLASS[status] ?? "";
}

function chatById(id: string): ChatSummary | undefined {
  return state.chats?.find((c) => c.chatId === id);
}

function chatTitle(id?: string): string {
  if (!id) return "Личный чат";
  return chatById(id)?.title ?? id;
}

function getSetting(detail: ChatDetail, id: string): EffectiveSetting | undefined {
  return detail.settings.find((s) => s.id === id);
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const map: Record<string, string> = {
      network_error: "Нет соединения. Проверьте сеть и попробуйте ещё раз.",
      revision_conflict: "Настройки уже изменились. Данные обновлены.",
      live_executor_unavailable: "Автоматическая модерация пока недоступна: live-исполнитель не подключён.",
      chat_not_found: "Группа не найдена или недоступна.",
      not_owner: "Доступ к Пульту есть только у владельца.",
      session_expired: "Сессия истекла. Закройте и откройте Пульт заново из Telegram.",
      session_invalid: "Сессия недействительна. Откройте Пульт заново из Telegram.",
      session_missing: "Откройте Пульт из Telegram.",
      initdata_expired: "Сессия Telegram устарела. Закройте и откройте Пульт заново.",
      initdata_invalid: "Не удалось подтвердить вход через Telegram.",
      owner_not_configured: "Владелец не настроен на сервере.",
      mini_auth_not_configured: "Telegram-бот не настроен на сервере.",
      rule_text_invalid: "Текст правила должен быть от 2 до 500 символов.",
      widget_title_invalid: "Название должно быть от 2 до 120 символов.",
      widget_not_found: "Страница не найдена.",
      approval_expired: "Срок подтверждения истёк.",
      already_decided: "Решение уже принято.",
      not_authorized_approver: "Вы не можете подтвердить это действие.",
    };
    return map[error.code] ?? `Не удалось выполнить действие (${error.code}).`;
  }
  return "Что-то пошло не так. Попробуйте ещё раз.";
}

async function handleError(error: unknown, retry?: () => void): Promise<void> {
  if (error instanceof ApiError && (error.status === 401 || error.code === "not_owner")) {
    sessionStorage.removeItem("griha_mini_token");
    setApiToken("");
    state.me = null;
    state.authError = error.code;
    render();
    return;
  }
  state.error = errorMessage(error);
  render();
  if (retry) state.dialog = null;
}

/* ============================== AUTH & ROUTING ============================== */

function applyTheme(): void {
  const saved = localStorage.getItem("griha_mini_theme");
  const scheme = tg?.colorScheme;
  state.theme = saved === "dark" || saved === "light" ? saved : scheme === "dark" ? "dark" : "light";
  document.body.classList.toggle("dark", state.theme === "dark");
}

function toggleTheme(): void {
  state.theme = state.theme === "dark" ? "light" : "dark";
  localStorage.setItem("griha_mini_theme", state.theme);
  document.body.classList.toggle("dark", state.theme === "dark");
  render();
}

function parseWidgetRoute(route: string): { widgetId: string; token?: string } | null {
  const match = /^(w_[a-z0-9]+)(?:_([A-Za-z0-9_-]+))?$/.exec(route.trim());
  if (!match) return null;
  return { widgetId: match[1]!, ...(match[2] ? { token: match[2] } : {}) };
}

function detectWidgetTarget(): { widgetId: string; token?: string } | null {
  const raw = location.hash.replace(/^#\/?/, "");
  if (raw) {
    const parts = raw.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts[0] === "w" && parts[1]) {
      return { widgetId: parts[1]!, ...(parts[2] ? { token: parts[2] } : {}) };
    }
    if (parts[0]?.startsWith("w_")) {
      const parsed = parseWidgetRoute(parts[0]);
      if (parsed) return parsed;
    }
    // Explicit non-widget hash wins over a stale Telegram start_param.
    if (raw !== "griha") return null;
  }
  const startParam = tg?.initDataUnsafe?.start_param?.trim();
  if (startParam?.startsWith("w_")) return parseWidgetRoute(startParam);
  return null;
}

function parseHash(): { screen: string; chatId: string | null; chatTab: string } {
  const raw = location.hash.replace(/^#\/?/, "");
  const parts = raw.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  const first = parts[0] ?? "griha";
  if (first === "griha" || first === "") return { screen: "home", chatId: null, chatTab: "overview" };
  if (first === "chat" && parts[1]) {
    return { screen: "chat", chatId: parts[1], chatTab: parts[2] ?? "overview" };
  }
  const known = ["home", "chats", "assistant", "inbox", "more", "rules", "memory", "runs", "insights", "widgets", "integrations", "settings"];
  if (known.includes(first)) return { screen: first, chatId: null, chatTab: "overview" };
  const fromStart = tg?.initDataUnsafe?.start_param;
  if (fromStart && known.includes(fromStart)) return { screen: fromStart, chatId: null, chatTab: "overview" };
  return { screen: "home", chatId: null, chatTab: "overview" };
}

function hashForScreen(screen: string): string {
  if (screen === "chat") return `#/chat/${encodeURIComponent(state.chatId ?? "")}/${state.chatTab}`;
  return `#/${screen === "home" ? "griha" : screen}`;
}

function go(hash: string, opts: { root?: boolean; replace?: boolean } = {}): void {
  if (opts.root) navStack = [];
  else if (!opts.replace && location.hash !== hash) navStack.push(location.hash || "#/griha");
  if (opts.replace) {
    history.replaceState(null, "", hash);
    applyRoute();
    return;
  }
  if (location.hash === hash) applyRoute();
  else location.hash = hash;
}

function goBack(): void {
  if (state.widgetMode) {
    tg?.close?.();
    return;
  }
  const prev = navStack.pop();
  if (prev && prev !== location.hash) {
    history.replaceState(null, "", prev);
    applyRoute();
    return;
  }
  if (state.screen === "chat") {
    go("#/chats", { root: true });
    return;
  }
  if (ROOT_SCREENS.has(state.screen)) {
    tg?.close?.();
    return;
  }
  go("#/more", { root: true });
}

function updateTelegramBackButton(): void {
  const nested = state.widgetMode || !ROOT_SCREENS.has(state.screen);
  if (nested) tg?.BackButton?.show?.();
  else tg?.BackButton?.hide?.();
}

function applyRoute(): void {
  const parsed = parseHash();
  const prevChat = state.chatId;
  state.screen = parsed.screen;
  state.chatId = parsed.chatId;
  state.chatTab = parsed.chatTab;
  state.error = null;
  if (state.screen === "chat" && prevChat !== state.chatId) {
    state.chatDetail = null;
    state.simText = "";
    state.simFlags = { mention: false, reply: false, owner: true, bot: false, otherMention: false };
    state.simResult = null;
    state.customRuleText = "";
  }
  updateTelegramBackButton();
  void loadCurrent();
}

function initDataAvailable(): string {
  return tg?.initData ?? "";
}

function widgetErrorMessage(code: string): string {
  const map: Record<string, string> = {
    no_telegram: "Откройте виджет через Telegram: без Telegram-авторизации он недоступен.",
    widget_forbidden: "У вас нет доступа к этому виджету.",
    owner_only: "Этот виджет доступен только владельцу.",
    not_chat_member: "Виджет доступен только участникам чата.",
    membership_unverified: "Не удалось подтвердить, что вы участник чата. Попробуйте открыть виджет из группы ещё раз.",
    launch_token_required: "Ссылка на виджет неполная или устарела. Откройте виджет из сообщения в чате.",
    widget_revoked: "Виджет отозван владельцем.",
    widget_expired: "Срок действия виджета истёк.",
    widget_not_found: "Виджет не найден.",
    widget_auth_required: "Откройте виджет через Telegram.",
    session_invalid: "Сессия недействительна. Закройте и откройте виджет заново.",
    session_expired: "Сессия истекла. Закройте и откройте виджет заново.",
    network_error: "Нет соединения. Проверьте сеть и попробуйте ещё раз.",
  };
  return map[code] ?? "Не удалось открыть виджет. Попробуйте ещё раз.";
}

async function loadWidgetData(silent = false): Promise<void> {
  if (!state.widgetId) return;
  if (!silent) {
    state.loading = true;
    state.widgetError = null;
    render();
  }
  try {
    const res = await widgetApi.get(state.widgetId);
    state.widget = res.widget;
    state.widgetError = null;
    state.error = null;
  } catch (error) {
    if (error instanceof ApiError) {
      state.widgetError = error.code;
    } else {
      state.widgetError = "network_error";
    }
  } finally {
    state.loading = false;
    render();
  }
}

async function bootWidget(): Promise<void> {
  applyTheme();
  tg?.ready?.();
  tg?.expand?.();
  state.loading = true;
  state.widgetError = null;
  state.widget = null;
  state.error = null;
  updateTelegramBackButton();
  render();
  const initData = initDataAvailable();
  if (!initData) {
    state.loading = false;
    state.widgetError = "no_telegram";
    render();
    return;
  }
  try {
    const auth = await authWidgetSession(initData);
    setWidgetSession(auth.token, state.widgetLaunchToken);
    await loadWidgetData(true);
  } catch (error) {
    state.loading = false;
    state.widgetError = error instanceof ApiError ? error.code : "network_error";
    render();
  }
}

async function bootAuth(): Promise<void> {
  applyTheme();
  tg?.ready?.();
  tg?.expand?.();
  const widgetTarget = detectWidgetTarget();
  if (widgetTarget) {
    state.widgetMode = true;
    state.widgetId = widgetTarget.widgetId;
    state.widgetLaunchToken = widgetTarget.token ?? "";
    await bootWidget();
    return;
  }
  state.loading = true;
  state.authError = null;
  render();
  const saved = sessionStorage.getItem("griha_mini_token") ?? "";
  if (saved) {
    setApiToken(saved);
    try {
      const res = await api.me();
      state.me = res.me;
    } catch (error) {
      setApiToken("");
      sessionStorage.removeItem("griha_mini_token");
      if (!(error instanceof ApiError && (error.status === 401 || error.code === "not_owner"))) {
        // fall through to Telegram auth
      }
    }
  }
  if (!state.me) {
    const initData = initDataAvailable();
    if (!initData) {
      state.loading = false;
      state.authError = "no_telegram";
      render();
      return;
    }
    try {
      const res = await authWithTelegram(initData);
      setApiToken(res.token);
      sessionStorage.setItem("griha_mini_token", res.token);
      state.me = res.me;
    } catch (error) {
      state.loading = false;
      state.authError = error instanceof ApiError ? error.code : "auth_failed";
      render();
      return;
    }
  }
  try {
    const [meta, overview] = await Promise.all([api.meta(), api.overview()]);
    state.meta = meta;
    state.overview = overview;
    applyOverviewCounts(overview);
  } catch (error) {
    state.loading = false;
    await handleError(error);
    return;
  }
  state.loading = false;
  // initial hash: use start_param if hash is empty
  if (!location.hash) {
    const code = tg?.initDataUnsafe?.start_param;
    const route = code === "griha" || code === "" ? "#/griha" : `#/${code}`;
    history.replaceState(null, "", route);
  }
  applyRoute();
  tg?.onEvent?.("themeChanged", () => {
    if (!localStorage.getItem("griha_mini_theme")) applyTheme();
  });
}

function applyOverviewCounts(overview: OverviewResponse): void {
  state.inboxCounts = {
    approvals: overview.counts.approvals,
    moderation: overview.counts.moderation,
    learning: overview.counts.learning,
    handoffs: overview.counts.handoffs,
  };
}

function applyInboxCounts(inbox: InboxResponse): void {
  state.inboxCounts = {
    approvals: inbox.approvals.filter((a) => a.status === "pending").length,
    moderation: inbox.moderation.filter((m) => m.status === "queued").length,
    learning: inbox.learning.filter((l) => l.status === "pending").length,
    handoffs: inbox.handoffs.filter((h) => h.status === "open" || h.status === "assigned").length,
  };
}

function hasDataForScreen(): boolean {
  switch (state.screen) {
    case "home": return state.overview !== null;
    case "chats": return state.chats !== null;
    case "chat": return state.chatDetail !== null && state.chatDetail.chat.chatId === state.chatId;
    case "assistant": return state.assistant !== null;
    case "inbox": return state.inbox !== null;
    case "runs": return state.actionCenter !== null;
    case "more": return true;
    case "rules": return state.meta !== null;
    case "memory": return state.memory !== null;
    case "insights": return state.insights !== null;
    case "widgets": return state.widgets !== null;
    case "integrations": return state.integrations !== null;
    case "settings": return state.diagnostics !== null;
    default: return true;
  }
}

async function loadCurrent(): Promise<void> {
  const seq = ++routeSeq;
  if (!hasDataForScreen()) state.loading = true;
  state.error = null;
  render();
  try {
    switch (state.screen) {
      case "home": {
        const res = await api.overview();
        if (seq !== routeSeq) return;
        state.overview = res;
        applyOverviewCounts(res);
        break;
      }
      case "chats": {
        const res = await api.chats();
        if (seq !== routeSeq) return;
        state.chats = res.chats;
        break;
      }
      case "chat": {
        if (!state.chatId) {
          state.screen = "chats";
          break;
        }
        const [detailRes, chatsRes] = await Promise.all([api.chat(state.chatId), api.chats()]);
        if (seq !== routeSeq) return;
        state.chatDetail = detailRes.detail;
        state.chats = chatsRes.chats;
        if (state.chatTab === "insights") {
          const ins = await api.insights(state.chatId);
          if (seq !== routeSeq) return;
          state.insights = ins.insights;
        }
        break;
      }
      case "assistant": {
        const res = await api.assistant();
        if (seq !== routeSeq) return;
        state.assistant = res.assistant;
        break;
      }
       case "inbox": {
        const res = await api.inbox();
        if (seq !== routeSeq) return;
        state.inbox = res.inbox;
        applyInboxCounts(res.inbox);
        break;
      }
      case "runs": {
        const res = await api.actionCenter();
        if (seq !== routeSeq) return;
        state.actionCenter = res;
        break;
      }
      case "more":
      case "rules": {
        if (!state.meta) {
          const meta = await api.meta();
          if (seq !== routeSeq) return;
          state.meta = meta;
        }
        break;
      }
      case "memory": {
        const [mem, chats] = await Promise.all([api.memory(), api.chats()]);
        if (seq !== routeSeq) return;
        state.memory = mem.items;
        state.chats = chats.chats;
        break;
      }
      case "insights": {
        const res = await api.insights();
        if (seq !== routeSeq) return;
        state.insights = res.insights;
        break;
      }
      case "widgets": {
        const res = await api.widgets();
        if (seq !== routeSeq) return;
        state.widgets = res.widgets;
        break;
      }
      case "integrations": {
        const res = await api.integrations();
        if (seq !== routeSeq) return;
        state.integrations = res.integrations;
        break;
      }
      case "settings": {
        const [diag, audit] = await Promise.all([api.diagnostics(), api.audit(100)]);
        if (seq !== routeSeq) return;
        state.diagnostics = diag.diagnostics;
        state.audit = audit.entries;
        break;
      }
    }
  } catch (error) {
    if (seq !== routeSeq) return;
    state.loading = false;
    await handleError(error);
    return;
  }
  if (seq !== routeSeq) return;
  state.loading = false;
  render();
}

/* ============================== UI HELPERS ============================== */

function showToast(message: string, undo?: () => void): void {
  state.toast = { message, undo: undo ?? null };
  renderOverlay();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    renderOverlay();
  }, undo ? 7000 : 3200);
}

function openDialog(html: string): void {
  state.dialog = html;
  renderOverlay();
}

function closeDialog(): void {
  state.dialog = null;
  renderOverlay();
}

function renderOverlay(): void {
  const host = document.getElementById("overlay");
  if (!host) return;
  let html = "";
  if (state.toast) {
    html += `<div class="toast" role="status">${esc(state.toast.message)}${state.toast.undo ? `<button data-action="toast-undo">Отменить</button>` : ""}</div>`;
  }
  if (state.dialog) html += state.dialog;
  host.innerHTML = html;
}

function confirmDialog(title: string, bodyHtml: string, confirmLabel: string, confirmAction: string, data: Record<string, string> = {}, danger = false): string {
  const attrs = Object.entries(data).map(([key, value]) => `data-${esc(key)}="${esc(value)}"`).join(" ");
  return `<div class="sheet-backdrop" data-backdrop="1">
    <div class="sheet" role="dialog" aria-modal="true">
      <h2>${esc(title)}</h2>
      <div class="muted" style="margin-top:4px">${bodyHtml}</div>
      <div class="btn-row" style="margin-top:16px">
        <button class="btn ${danger ? "danger" : ""} small" style="flex:1" data-action="${esc(confirmAction)}" ${attrs}>${esc(confirmLabel)}</button>
        <button class="btn sec small" style="flex:1" data-action="close-dialog">Отмена</button>
      </div>
    </div>
  </div>`;
}

function sourceChip(setting: EffectiveSetting): string {
  if (setting.source === "default") return `<span class="source-chip">По умолчанию</span>`;
  return `<span class="source-chip ${esc(setting.source)}">${esc(setting.sourceLabel)}</span>`;
}

function segmentedControl(setting: EffectiveSetting, action: string, extraAttrs = ""): string {
  const options = (setting.options ?? []).filter((opt) => !opt.disabled);
  return `<div class="segmented">${options.map((opt) => `
    <button class="${opt.value === setting.value ? "active" : ""}" data-action="${action}" data-key="${esc(setting.id)}" data-value="${esc(opt.value)}" ${extraAttrs}>${esc(opt.label)}</button>
  `).join("")}</div>`;
}

function settingRowHtml(setting: EffectiveSetting, opts: { readonly?: boolean; showReset?: boolean } = {}): string {
  const metaParts: string[] = [sourceChip(setting)];
  if (setting.risk === "high") metaParts.push(`<span class="chip danger" style="padding:0 5px;font-size:10px">опасно</span>`);
  else if (setting.risk === "medium") metaParts.push(`<span class="chip warn" style="padding:0 5px;font-size:10px">внимание</span>`);
  const canReset = setting.overridden && setting.id !== "visibility" && opts.showReset !== false;
  const reset = canReset ? `<button class="reset-link" data-action="reset-chat-setting" data-key="${esc(setting.id)}" ${opts.readonly ? "disabled" : ""}>Вернуть как у всех</button>` : "";
  if (setting.type === "toggle") {
    return `<div class="setting">
      <div class="s-text">
        <div class="s-title">${esc(setting.label)}</div>
        <div class="s-desc">${esc(setting.description)}</div>
        <div class="s-meta">${metaParts.join("")}${reset}</div>
      </div>
      <input type="checkbox" class="switch" role="switch" aria-label="${esc(setting.label)}" data-change="chat-toggle" data-key="${esc(setting.id)}" ${setting.value === true ? "checked" : ""} ${opts.readonly ? "disabled" : ""}>
    </div>`;
  }
  return `<div class="setting" style="display:block">
    <div class="s-title">${esc(setting.label)}</div>
    <div class="s-desc">${esc(setting.description)}</div>
    ${segmentedControl(setting, opts.readonly ? "noop" : "set-chat-setting", opts.readonly ? "disabled" : "")}
    <div class="s-meta">${metaParts.join("")}${reset}</div>
  </div>`;
}

function chatCardHtml(chat: ChatSummary): string {
  const warning = chat.visibilityMode === "shared_group" && !(chat.capabilities.botIsAdmin || chat.capabilities.botCanReadAll);
  return `<div class="card chat-card" data-action="open-chat" data-id="${esc(chat.chatId)}">
    <div class="row">
      <div class="avatar">${esc(chat.title.trim().charAt(0).toUpperCase() || "?")}</div>
      <div class="grow">
        <div class="row between"><h3 class="card-title">${esc(chat.title)}</h3><span class="chip ${statusClass(chat.status)}">${esc(CHAT_STATUS_LABELS[chat.status] ?? chat.status)}</span></div>
        <div class="tiny" style="margin-top:3px">${esc(chat.behaviorSummary)}</div>
        <div class="chips" style="margin-top:6px">
          <span class="chip" style="padding:0 6px">${esc(chat.presetTitle)}</span>
          ${chat.visibilityMode === "archive_only" ? `<span class="chip" style="padding:0 6px">Только чтение</span>` : ""}
        </div>
      </div>
    </div>
    ${warning ? `<div class="tiny" style="color:var(--warning);margin-top:8px">⚠ Для режима «Свободно в группе» нужны права администратора или доступ ко всем сообщениям.</div>` : ""}
    ${chat.lastSeenAt ? `<div class="tiny" style="margin-top:8px">Активность: ${esc(fmtRelative(chat.lastSeenAt))}</div>` : ""}
  </div>`;
}

function skeletonHtml(): string {
  return `<div class="loading" aria-busy="true"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton short"></div></div>`;
}

function errorBannerHtml(): string {
  if (!state.error) return "";
  return `<div class="error-banner" role="alert">${esc(state.error)} <button class="link-btn" data-action="retry">Повторить</button></div>`;
}

/* ============================== SCREENS ============================== */

function screenHome(): string {
  const o = state.overview;
  if (!o) return skeletonHtml();
  const style = o.assistant.style;
  const styleText = [style.tone, style.length, style.language].filter(Boolean).join(" · ");
  const a = o.counts;
  return `
    <div class="card">
      <div class="row between">
        <div>
          <div class="tiny">Гриша на связи</div>
          <h2 class="card-title" style="margin-top:3px">${esc(o.assistant.provider)} / ${esc(o.assistant.model)}</h2>
          <div class="muted" style="margin-top:3px">${o.chats.active} активных групп · ${o.chats.total} всего</div>
          ${styleText ? `<div class="tiny" style="margin-top:4px">Стиль: ${esc(styleText)}</div>` : ""}
        </div>
        <span class="chip ok">Онлайн</span>
      </div>
      <div class="btn-row">
        <button class="btn small" data-action="nav" data-screen="assistant">Настроить Гришу</button>
        <button class="btn small sec" data-action="nav" data-screen="chats">Открыть группы</button>
      </div>
    </div>

    <div class="section-row"><div class="section-title">Требует внимания</div><button class="link-btn" data-action="nav" data-screen="inbox" data-filter="all">Все →</button></div>
    <div class="stat-grid">
      <div class="stat ${a.approvals ? "attention" : ""}" data-action="nav" data-screen="inbox" data-filter="approvals" style="cursor:pointer"><div class="n">${a.approvals}</div><div class="l">Подтверждения</div></div>
      <div class="stat ${a.moderation ? "attention" : ""}" data-action="nav" data-screen="inbox" data-filter="moderation" style="cursor:pointer"><div class="n">${a.moderation}</div><div class="l">Модерация</div></div>
      <div class="stat" data-action="nav" data-screen="inbox" data-filter="learning" style="cursor:pointer"><div class="n">${a.learning}</div><div class="l">Обучение</div></div>
      <div class="stat" data-action="nav" data-screen="inbox" data-filter="handoff" style="cursor:pointer"><div class="n">${a.handoffs}</div><div class="l">Handoff</div></div>
    </div>
    ${a.approvals + a.moderation + a.learning + a.handoffs === 0 ? `<div class="card flat"><div class="muted">Всё спокойно — новых запросов нет.</div></div>` : ""}

    <div class="section-title">Быстрые действия</div>
    <div class="card">
      <div class="btn-row" style="margin-top:0">
        <button class="btn sec small" data-action="nav" data-screen="chats">Настроить группу</button>
        <button class="btn sec small" data-action="nav" data-screen="assistant">Стиль и модель</button>
        <button class="btn sec small" data-action="nav" data-screen="rules">Правила</button>
        <button class="btn sec small" data-action="nav" data-screen="memory">Память</button>
      </div>
    </div>

    <div class="section-row"><div class="section-title">Группы</div><button class="link-btn" data-action="nav" data-screen="chats">Все →</button></div>
    ${o.chats.recent.length ? o.chats.recent.map(chatCardHtml).join("") : `<div class="empty"><div class="big">🗂</div><div>Пока нет групп</div><div class="tiny" style="margin-top:4px">Добавьте Гришу в группу — она появится здесь после первого сообщения.</div></div>`}

    <div class="section-title">Последние изменения</div>
    <div class="card">
      ${o.recentAudit.length ? o.recentAudit.slice(0, 4).map(auditRowHtml).join("") : `<div class="muted">Изменений пока нет.</div>`}
    </div>
    <div class="phone-note">Доступ только владельцу · Telegram ID ${esc(state.me?.userId ?? "")}</div>
  `;
}

function auditRowHtml(entry: AuditEntry): string {
  const actionText: Record<string, string> = {
    "setting.updated": "настройка изменена",
    "setting.undo": "изменение отменено",
    "preset.applied": "сценарий применён",
    "rule.added": "правило добавлено",
    "rule.updated": "правило изменено",
    "rule.deleted": "правило удалено",
    "approval.approve": "подтверждение одобрено",
    "approval.deny": "подтверждение отклонено",
    "moderation.approve": "модерация одобрена",
    "moderation.reject": "модерация отклонена",
    "learning.approve": "урок одобрен",
    "learning.reject": "предложение обучения отклонено",
    "handoff.assign": "handoff взят в работу",
    "handoff.close": "handoff закрыт",
    "memory.status": "статус памяти изменён",
    "memory.deleted": "запись памяти удалена",
    "assistant.updated": "настройки Гриши изменены",
    "widget.created": "страница создана",
    "widget.deleted": "страница удалена",
    "integration.enabled": "интеграция включена",
    "integration.disabled": "интеграция выключена",
  };
  const text = actionText[entry.action] ?? entry.action;
  const target = entry.targetId ? ` · ${entry.targetId}` : "";
  return `<div class="audit-item"><div class="what">${esc(text)}${esc(target)}</div><div class="when">${esc(fmtRelative(entry.at))}</div></div>`;
}

function screenChats(): string {
  if (!state.chats) return skeletonHtml();
  const query = state.chatSearch.trim().toLowerCase();
  let list = state.chats.filter((chat) => !query || chat.title.toLowerCase().includes(query));
  if (state.chatFilter !== "all") list = list.filter((chat) => chat.status === state.chatFilter);
  return `
    <input class="search" id="chat-search" type="text" placeholder="Поиск по группам" value="${esc(state.chatSearch)}" data-input="chat-search" />
    <div class="chip-scroll">
      ${[["all", "Все"], ["active", "Активные"], ["pending", "Требуют настройки"], ["archived", "Архив"]].map(([value, label]) =>
        `<button class="chip ${state.chatFilter === value ? "active" : ""}" data-action="chat-filter" data-value="${value}">${label}</button>`).join("")}
    </div>
    ${list.length ? list.map(chatCardHtml).join("") : `<div class="empty"><div class="big">🗂</div><div>Группы не найдены</div><div class="tiny" style="margin-top:4px">Измените фильтр или добавьте Гришу в группу.</div></div>`}
    <div class="card flat"><div class="muted">Группа появляется здесь после первого сообщения. Если Гриша добавлен, но группы нет — подождите минуту и обновите экран.</div></div>
  `;
}

function chatTopHtml(detail: ChatDetail): string {
  const chat = detail.chat;
  const warning = chat.visibilityMode === "shared_group" && !(chat.capabilities.botIsAdmin || chat.capabilities.botCanReadAll);
  return `<div class="card" style="margin-top:8px">
    <div class="row">
      <div class="avatar">${esc(chat.title.trim().charAt(0).toUpperCase() || "?")}</div>
      <div class="grow">
        <div class="row between"><h2 class="card-title">${esc(chat.title)}</h2><span class="chip ${statusClass(chat.status)}">${esc(CHAT_STATUS_LABELS[chat.status] ?? chat.status)}</span></div>
        <div class="tiny" style="margin-top:3px">${esc(chat.chatType)} · ${esc(chat.workspaceId ?? "без проекта")}${chat.lastSeenAt ? ` · ${esc(fmtRelative(chat.lastSeenAt))}` : ""}</div>
      </div>
    </div>
    <div class="muted" style="margin-top:10px"><b>${esc(chat.behaviorSummary)}</b></div>
    ${warning ? `<div class="card warn flat" style="margin-top:10px;padding:9px 10px"><div class="tiny" style="color:var(--warning)">⚠ Режим «Свободно в группе» не сработает, пока Гриша не администратор и не читает все сообщения.</div></div>` : ""}
    ${chat.status === "pending" ? `<div class="card warn flat" style="margin-top:10px;padding:9px 10px"><div class="tiny" style="color:var(--warning)">Группа ещё не настроена. Выберите сценарий, чтобы Гриша начал работать.</div></div>` : ""}
  </div>`;
}

function screenChat(): string {
  if (state.loading && !state.chatDetail) return skeletonHtml();
  const detail = state.chatDetail;
  if (!detail) return `<div class="empty"><div class="big">🔍</div><div>Группа не найдена</div><button class="btn small sec" data-action="nav" data-screen="chats" style="margin-top:10px">К списку групп</button></div>`;
  const tabs = [["overview", "Обзор"], ["rules", "Правила"], ["moderation", "Модерация"], ["memory", "Память"], ["insights", "Аналитика"], ["diagnostics", "Диагностика"]];
  let body = "";
  if (state.chatTab === "overview") body = chatOverviewHtml(detail);
  else if (state.chatTab === "rules") body = chatRulesHtml(detail);
  else if (state.chatTab === "moderation") body = chatModerationHtml(detail);
  else if (state.chatTab === "memory") body = chatMemoryHtml(detail);
  else if (state.chatTab === "insights") body = chatInsightsHtml();
  else body = chatDiagnosticsHtml(detail);
  return `${chatTopHtml(detail)}
    <div class="tabs">${tabs.map(([id, label]) => `<button class="${state.chatTab === id ? "active" : ""}" data-action="chat-tab" data-tab="${id}">${label}</button>`).join("")}</div>
    ${body}`;
}

function chatOverviewHtml(detail: ChatDetail): string {
  const visibility = getSetting(detail, "visibility");
  const behavior = detail.settings.filter((s) => s.group === "behavior" && s.id !== "visibility");
  const primaryBehaviorIds: Record<string, true> = { only_my_messages: true, ignore_bots: true, ignore_if_other_mention: true, listen_only: true };
  const primaryBehavior = behavior.filter((s) => primaryBehaviorIds[s.id] === true);
  const extraBehavior = behavior.filter((s) => primaryBehaviorIds[s.id] !== true);
  const advanced = detail.settings.filter((s) => s.group === "advanced");
  const style = detail.settings.filter((s) => s.group === "style");
  const presetDesc = detail.presets.find((p) => p.id === detail.chat.presetId)?.description ?? "Правила заданы вручную.";
  return `
    ${visibility ? `<div class="section-title">Как отвечает в группе</div>
    <div class="card">
      ${segmentedControl(visibility, "set-chat-setting")}
      <div class="tiny" style="margin-top:7px">${esc(visibility.description)}</div>
    </div>` : ""}

    <div class="section-title">Сценарий группы</div>
    <div class="card">
      <div class="row between">
        <div class="grow">
          <h3 class="card-title">${esc(detail.chat.presetTitle)}</h3>
          <div class="muted">${esc(presetDesc)}</div>
        </div>
        <button class="btn small sec" data-action="open-presets">Сменить</button>
      </div>
    </div>

    <div class="section-title">Быстрая настройка</div>
    <div class="card">
      ${primaryBehavior.map((setting) => settingRowHtml(setting)).join("")}
      <details class="detail" style="margin-top:6px"><summary>Дополнительные переключатели</summary>
        ${extraBehavior.map((setting) => settingRowHtml(setting)).join("")}
        ${advanced.map((setting) => settingRowHtml(setting)).join("")}
        ${style.map((setting) => settingRowHtml(setting)).join("")}
      </details>
    </div>

    <div class="section-title">Проверить поведение</div>
    <div class="card">
      <div class="muted">Введите пример сообщения — Гриша покажет, ответит ли он и почему. Ничего не отправляется.</div>
      <textarea id="sim-text" data-input="sim-text" placeholder="Например: @griha, какие решения приняли вчера?">${esc(state.simText)}</textarea>
      <div class="inline-radio">
        <label><input type="checkbox" data-sim-flag="mention" ${state.simFlags.mention ? "checked" : ""}> Упомянут Гриша</label>
        <label><input type="checkbox" data-sim-flag="reply" ${state.simFlags.reply ? "checked" : ""}> Reply на Гришу</label>
        <label><input type="checkbox" data-sim-flag="owner" ${state.simFlags.owner ? "checked" : ""}> Написал владелец</label>
        <label><input type="checkbox" data-sim-flag="bot" ${state.simFlags.bot ? "checked" : ""}> Написал бот</label>
        <label><input type="checkbox" data-sim-flag="otherMention" ${state.simFlags.otherMention ? "checked" : ""}> Упомянут другой</label>
      </div>
      <button class="btn small" style="margin-top:10px" data-action="simulate">Проверить</button>
      ${state.simResult ? simResultHtml(state.simResult) : ""}
    </div>
  `;
}

function simResultHtml(result: SimulationResult): string {
  const title = result.decision === "reply" ? "Гриша ответит" : result.decision === "archive" ? "В архив без ответа" : "Гриша не ответит";
  const chip = result.decision === "reply" ? "ok" : result.decision === "archive" ? "warn" : "danger";
  const chipText = result.decision === "reply" ? "Ответит" : result.decision === "archive" ? "Архив" : "Молчит";
  return `<div class="sim-result ${esc(result.decision)}">
    <div class="row between"><b>${title}</b><span class="chip ${chip}">${chipText}</span></div>
    <div class="muted" style="margin-top:5px">${esc(result.explanation)}</div>
    <div class="sim-steps">${result.steps.map((step) => `<div class="sim-step ${step.ok ? "ok" : "bad"}"><span class="dot">${step.ok ? "✓" : "✕"}</span><span>${esc(step.label)}</span></div>`).join("")}</div>
    ${result.usedSettings.length ? `<details class="detail"><summary>Какие настройки использованы</summary>${result.usedSettings.map((u) => `<div class="kv"><span class="k">${esc(u.id)}</span><span class="v">${esc(String(u.value))} · ${esc(u.source)}</span></div>`).join("")}</details>` : ""}
  </div>`;
}

function chatRulesHtml(detail: ChatDetail): string {
  const ruleSettings = detail.settings.filter((s) => !["visibility", "memoryMode", "moderationMode"].includes(s.id));
  return `
    <div class="section-title">Правила чата</div>
    <div class="card">
      <div class="muted">Эти переключатели — переопределения для группы. Источник каждого значения показан рядом с названием.</div>
      ${ruleSettings.map((setting) => settingRowHtml(setting)).join("")}
    </div>
    <div class="section-title">Кастомные правила</div>
    <div class="card">
      ${detail.customRules.length
        ? detail.customRules.map((rule) => `<div class="list-item row between">
            <div class="grow">
              <div style="font-size:13px;line-height:1.4">${esc(rule.text)}</div>
              <div class="tiny" style="margin-top:3px">${rule.enabled ? "включено" : "выключено"} · ${esc(rule.kind)}</div>
            </div>
            <div class="row gap6">
              <input type="checkbox" class="switch" role="switch" aria-label="Правило: ${esc(rule.text)}" data-change="custom-rule-toggle" data-id="${esc(rule.id)}" ${rule.enabled ? "checked" : ""}>
              <button class="btn small sec" data-action="delete-custom-rule" data-id="${esc(rule.id)}">Удалить</button>
            </div>
          </div>`).join("")
        : `<div class="muted">Своих текстовых правил в этой группе нет.</div>`}
      <div class="row" style="margin-top:10px">
        <input type="text" id="custom-rule-input" placeholder="Например: не использовать канцелярит" value="${esc(state.customRuleText)}" data-input="custom-rule" />
        <button class="btn small" data-action="add-custom-rule">Добавить</button>
      </div>
    </div>
    <div class="card flat">
      <div class="muted">Если вы изменили правила вручную, кнопка ниже вернёт набор правил выбранного сценария. Память и аналитика не затрагиваются.</div>
      <div class="btn-row"><button class="btn sec small" data-action="open-presets" data-preset="${esc(detail.chat.presetId ?? "")}" ${detail.chat.presetId ? "" : "disabled"}>Вернуть правила сценария</button></div>
    </div>
  `;
}

function chatModerationHtml(detail: ChatDetail): string {
  const setting = getSetting(detail, "moderationMode");
  return `
    <div class="section-title">Режим модерации</div>
    <div class="card">
      ${setting ? segmentedControl(setting, "set-chat-setting") : ""}
      <div class="muted" style="margin-top:8px">${esc(setting?.description ?? "")}</div>
      ${detail.moderationMode === "auto" ? `<div class="card warn flat" style="margin-top:9px;padding:8px 10px"><div class="tiny" style="color:var(--warning)">Автоматический режим пока недоступен: live-исполнитель не подключён.</div></div>` : ""}
      ${detail.moderationMode === "observe" ? `<div class="tiny" style="margin-top:6px">В режиме наблюдения Гриша только записывает кандидатов в журнал — ничего не удаляет.</div>` : ""}
      ${detail.moderationMode === "ask" ? `<div class="tiny" style="margin-top:6px">Гриша сообщает о нарушении и ждёт вашего решения во «Входящих».</div>` : ""}
    </div>
    <div class="section-title">Правила модерации</div>
    <div class="card">
      ${detail.moderationRules.length
        ? detail.moderationRules.map((rule) => `<div class="list-item">
            <div class="row between"><b>${esc(rule.kind === "links" ? "Ссылки" : rule.kind === "flood" ? "Флуд" : "Ключевые слова")}</b><span class="chip ${rule.enabled ? "ok" : ""}">${rule.enabled ? "вкл" : "выкл"}</span></div>
            <div class="tiny" style="margin-top:4px">Действие: ${esc(rule.action)}${rule.pattern ? ` · шаблон: ${esc(rule.pattern)}` : ""}${rule.threshold != null ? ` · порог: ${rule.threshold}${rule.windowSeconds ? ` за ${rule.windowSeconds} с` : ""}` : ""}</div>
          </div>`).join("")
        : `<div class="empty"><div class="big">🛡</div><div>Правила модерации для этой группы не настроены</div><div class="tiny" style="margin-top:4px">Кандидаты появляются во «Входящих».</div></div>`}
    </div>
    <div class="card flat"><div class="muted">В режиме наблюдения и «Спрашивать меня» Гриша не удаляет сообщения самостоятельно. Live-действия требуют прав администратора и отдельной настройки исполнителя.</div></div>
  `;
}

function memoryItemHtml(item: MemoryItem): string {
  return `<div class="list-item">
    <div class="row between"><span class="chip ${item.status === "confirmed" ? "ok" : "warn"}">${esc(KIND_LABELS[item.kind] ?? item.kind)}</span><span class="tiny">${esc(fmtRelative(item.updatedAt))}</span></div>
    <div style="margin-top:6px;font-size:13px;line-height:1.4">${esc(item.text)}</div>
    <div class="row between" style="margin-top:8px">
      <span class="tiny">${esc(STATUS_LABELS[item.status] ?? item.status)} · уверенность ${Math.round(item.confidence * 100)}%${item.owner ? ` · ${esc(item.owner)}` : ""}</span>
      <span class="row gap6">
        ${item.status !== "confirmed" ? `<button class="btn small sec" data-action="memory-confirm" data-id="${esc(item.id)}">Подтвердить</button>` : ""}
        <button class="btn small sec" data-action="memory-delete" data-id="${esc(item.id)}">Убрать</button>
      </span>
    </div>
  </div>`;
}

function chatMemoryHtml(detail: ChatDetail): string {
  const setting = getSetting(detail, "memoryMode");
  return `
    <div class="section-title">Режим памяти</div>
    <div class="card">
      ${setting ? segmentedControl(setting, "set-chat-setting") : ""}
      <div class="muted" style="margin-top:8px">${esc(setting?.description ?? "")}</div>
      <div class="tiny" style="margin-top:6px">Режим влияет только на новые сообщения. Существующие записи сохраняются.</div>
    </div>
    <div class="section-title">Записи (${detail.memoryItems.length})</div>
    <div class="card">
      ${detail.memoryItems.length ? detail.memoryItems.map(memoryItemHtml).join("") : `<div class="empty"><div class="big">🧠</div><div>Гриша ещё ничего не запомнил в этой группе</div></div>`}
    </div>
  `;
}

function chatInsightsHtml(): string {
  const ins = state.insights;
  if (!ins) return skeletonHtml();
  return `
    <div class="section-title">Сводка по группе</div>
    <div class="stat-grid">
      <div class="stat"><div class="n">${ins.metrics.memoryItems}</div><div class="l">Записей памяти</div></div>
      <div class="stat"><div class="n">${ins.metrics.moderation}</div><div class="l">Решений модерации</div></div>
      <div class="stat"><div class="n">${ins.metrics.handoffs}</div><div class="l">Handoff</div></div>
      <div class="stat"><div class="n">${ins.metrics.approvals}</div><div class="l">Подтверждений</div></div>
    </div>
    <div class="card"><div class="muted">Метрики отражают фактические записи в хранилищах (все сохранённые события).</div></div>
  `;
}

function chatDiagnosticsHtml(detail: ChatDetail): string {
  const chat = detail.chat;
  const overridden = detail.settings.filter((s) => s.overridden).length;
  return `
    <div class="section-title">Состояние</div>
    <div class="card">
      <div class="kv"><span class="k">chatId</span><span class="v">${esc(chat.chatId)}</span></div>
      <div class="kv"><span class="k">Статус</span><span class="v">${esc(CHAT_STATUS_LABELS[chat.status] ?? chat.status)}</span></div>
      <div class="kv"><span class="k">Видимость</span><span class="v">${esc(chat.visibilityMode)}</span></div>
      <div class="kv"><span class="k">Сценарий</span><span class="v">${esc(chat.presetId ?? "—")}</span></div>
      <div class="kv"><span class="k">Переопределения</span><span class="v">${overridden}</span></div>
      <div class="kv"><span class="k">Права администратора</span><span class="v">${chat.capabilities.botIsAdmin ? "есть" : "нет"}</span></div>
      <div class="kv"><span class="k">Читает все сообщения</span><span class="v">${chat.capabilities.botCanReadAll ? "да" : "нет"}</span></div>
      <div class="kv"><span class="k">Ревизия</span><span class="v">${esc(detail.revision)}</span></div>
    </div>
    <div class="section-title">Эффективные настройки</div>
    <div class="card">
      ${detail.settings.map((s) => `<div class="kv"><span class="k">${esc(s.label)}</span><span class="v">${esc(String(s.value))}<div class="tiny">${esc(s.sourceLabel)}</span></div>`).join("")}
    </div>
    <div class="card flat"><div class="muted">Группа в режиме ${esc(chat.visibilityMode)}. Проверить сценарий на сообщении можно во вкладке «Обзор».</div></div>
  `;
}

function previewAnswer(a: AssistantState): string {
  const tone = { business: "Принято. Отчёт будет подготовлен к 18:00.", neutral: "Хорошо, отчёт подготовлю к 18:00.", friendly: "Ок! Подготовлю отчёт к 18:00 👌" }[a.settings.style.tone] ?? "Хорошо, подготовлю.";
  const len = a.settings.style.length === "short" ? "" : a.settings.style.length === "detailed" ? " Сейчас проверю статьи расходов и приложу таблицу с пояснениями по каждой позиции." : " Добавлю краткое пояснение по расходам.";
  const emoji = a.settings.style.emoji === "none" ? "" : a.settings.style.emoji === "low" ? " 🙂" : " 🙂✨";
  const address = a.settings.style.address === "formal" ? "Конечно, я подготовлю." : "Сделаю.";
  return `${address} ${tone}${len}${emoji}`;
}

function assistantSegmented(label: string, path: string, options: Array<[string, string]>, value: string): string {
  return `<label class="field-label">${esc(label)}</label>
    <div class="segmented">${options.map(([val, text]) =>
      `<button class="${val === value ? "active" : ""}" data-action="set-assistant" data-path="${esc(path)}" data-value="${esc(val)}">${esc(text)}</button>`).join("")}</div>`;
}

function screenAssistant(): string {
  const a = state.assistant;
  if (!a) return skeletonHtml();
  const ext = a.extended;
  return `
    ${state.assistantRequiresRestart ? `<div class="card warn flat"><div class="tiny" style="color:var(--warning)">Изменения провайдера или модели применятся после перезапуска агента.</div></div>` : ""}
    <div class="section-title">Стиль общения</div>
    <div class="card">
      ${assistantSegmented("Тон", "style.tone", [["business", "Деловой"], ["neutral", "Нейтральный"], ["friendly", "Дружелюбный"]], a.settings.style.tone)}
      ${assistantSegmented("Длина ответа", "style.length", [["short", "Кратко"], ["balanced", "Сбалансированно"], ["detailed", "Подробно"]], a.settings.style.length)}
      ${assistantSegmented("Язык", "style.language", [["auto", "Авто"], ["ru", "Русский"], ["en", "English"]], a.settings.style.language)}
      ${assistantSegmented("Эмодзи", "style.emoji", [["none", "Без"], ["low", "Немного"], ["normal", "Обычно"]], a.settings.style.emoji)}
      ${assistantSegmented("Обращение", "style.address", [["you", "На «ты»"], ["formal", "На «вы»"]], a.settings.style.address)}
      <div class="preview-box"><b>Пример ответа:</b><br>${esc(previewAnswer(a))}</div>
    </div>

    <div class="section-title">Модель и провайдер</div>
    <div class="card">
      <div class="kv"><span class="k">Провайдер</span><span class="v">${esc(a.settings.provider)}</span></div>
      <div class="kv"><span class="k">Основная модель</span><span class="v">${esc(a.settings.model)}</span></div>
      <div class="kv"><span class="k">Ключ провайдера</span><span class="v"><span class="chip ${a.settings.secrets.providerApiKeyConfigured ? "ok" : "danger"}">${a.settings.secrets.providerApiKeyConfigured ? "настроен" : "не настроен"}</span></span></div>
      <div class="kv"><span class="k">Telegram-бот</span><span class="v"><span class="chip ${a.settings.secrets.telegramBotTokenConfigured ? "ok" : "danger"}">${a.settings.secrets.telegramBotTokenConfigured ? "настроен" : "не настроен"}</span></span></div>
      <div class="kv"><span class="k">Документы / OCR</span><span class="v">${a.settings.documents.provider === "vision" ? "Vision" : "Заглушка"}</span></div>
      <div class="kv"><span class="k">Доступ пользователей</span><span class="v">${a.settings.aclMode === "closed" ? "Только одобренные" : "Открытый"}</span></div>
      <div class="tiny" style="margin-top:6px">Провайдер и модель меняются только через конфигурацию сервера. Стиль и остальные настройки сохраняются сразу.</div>
    </div>

    <div class="section-title">Инструменты</div>
    <div class="card">
      ${a.meta.tools.map((tool) => `<div class="setting">
        <div class="s-text"><div class="s-title">${esc(tool.label)}</div><div class="s-desc">${esc(tool.description)}</div></div>
        <input type="checkbox" class="switch" role="switch" aria-label="${esc(tool.label)}" data-change="assistant-tool" data-key="${esc(tool.id)}" ${tool.enabled ? "checked" : ""}>
      </div>`).join("")}
    </div>

    <div class="section-title">Память и обучение</div>
    <div class="card">
      ${assistantSegmented("Память новых групп", "memoryDefault", [["off", "Выкл"], ["decisions_only", "Решения"], ["full", "Полная"]], ext.memoryDefault)}
      <div class="setting" style="margin-top:6px"><div class="s-text"><div class="s-title">Спрашивать перед записью в память</div><div class="s-desc">Подтверждение перед сохранением важных фактов и решений.</div></div><input type="checkbox" class="switch" role="switch" data-change="assistant-toggle" data-key="memoryConfirm" ${ext.memoryConfirm ? "checked" : ""}></div>
      <div class="setting"><div class="s-text"><div class="s-title">Собирать опыт для обучения</div><div class="s-desc">Анализировать диалоги и предлагать уроки. Не меняет поведение само.</div></div><input type="checkbox" class="switch" role="switch" data-change="assistant-toggle" data-key="learningCollect" ${ext.learningCollect ? "checked" : ""}></div>
      <div class="setting"><div class="s-text"><div class="s-title">Применять уроки автоматически</div><div class="s-desc" style="color:var(--warning)">Опасно: уроки будут применяться без вашего просмотра.</div></div><input type="checkbox" class="switch" role="switch" data-change="assistant-danger-toggle" data-key="learningAuto" ${ext.learningAuto ? "checked" : ""}></div>
    </div>

    <div class="section-title">Подтверждения и лимиты</div>
    <div class="card">
      ${assistantSegmented("Требовать подтверждение действий с риска", "approvalsThreshold", [["medium", "Средний"], ["high", "Высокий"], ["critical", "Критический"]], ext.approvalsThreshold)}
      <label class="field-label">Срок жизни подтверждения</label>
      <div class="row"><input type="number" min="5" max="120" value="${ext.approvalsTtl}" data-assistant-number="approvalsTtl" style="width:90px"><span class="tiny">минут</span></div>
      <label class="field-label">Лимит сообщений в минуту</label>
      <div class="row"><input type="number" min="1" max="120" value="${ext.messagesPerMinute}" data-assistant-number="messagesPerMinute" style="width:90px"></div>
      <label class="field-label">Дневной лимит стоимости</label>
      <div class="row"><input type="number" min="0" value="${ext.dailyCost}" data-assistant-number="dailyCost" style="width:110px"></div>
      <div class="setting" style="margin-top:8px"><div class="s-text"><div class="s-title">Скрывать персональные данные</div><div class="s-desc">Не отправлять провайдеру лишние PII.</div></div><input type="checkbox" class="switch" role="switch" data-change="assistant-toggle" data-key="redactPii" ${ext.redactPii ? "checked" : ""}></div>
    </div>
  `;
}

function inboxApprovalHtml(a: InboxResponse["approvals"][number]): string {
  const argsText = a.args ? Object.entries(a.args).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(" · ") : a.target ?? "";
  return `<div class="card">
    <div class="row between"><span class="chip ${a.risk === "high" || a.risk === "critical" ? "danger" : "warn"}">Подтверждение · ${esc(a.risk)}</span><span class="tiny">${a.expiresAt ? `до ${esc(fmtDate(a.expiresAt))}` : ""}</span></div>
    <h3 class="card-title" style="margin-top:8px">${esc(a.action)}</h3>
    <div class="muted">${a.chatTitle ? `Чат: ${esc(a.chatTitle)}` : a.target ? `Цель: ${esc(a.target)}` : ""}</div>
    ${argsText ? `<div class="card flat" style="margin-top:8px;padding:9px 10px"><div class="tiny">${esc(argsText)}</div></div>` : ""}
    <div class="tiny" style="margin-top:7px">Подтверждение действует только для этого действия. Если аргументы изменятся, потребуется новое.</div>
    <div class="btn-row">
      <button class="btn small ok" data-action="approval-decision" data-id="${esc(a.id)}" data-decision="approve">Подтвердить</button>
      <button class="btn small sec" data-action="approval-decision" data-id="${esc(a.id)}" data-decision="deny">Отклонить</button>
    </div>
  </div>`;
}

function inboxModerationHtml(m: InboxResponse["moderation"][number]): string {
  return `<div class="card">
    <div class="row between"><span class="chip warn">Модерация · ${m.dryRun ? "dry-run" : "live"}</span><span class="tiny">${esc(fmtRelative(m.createdAt))}</span></div>
    <h3 class="card-title" style="margin-top:8px">${esc(m.reason)}</h3>
    <div class="muted">${m.chatTitle ? `Чат: ${esc(m.chatTitle)} · ` : ""}${esc(m.userId)} · действие: ${esc(m.action)}</div>
    <div class="tiny" style="margin-top:6px">${m.dryRun ? "Сообщение не будет изменено: действие в режиме dry-run." : "Решение будет сохранено как одобренное. Live-исполнение ограничено правом бота и настройкой исполнителя."}</div>
    <div class="btn-row">
      <button class="btn small" data-action="moderation-decision" data-id="${esc(m.id)}" data-decision="approve">Одобрить</button>
      <button class="btn small sec" data-action="moderation-decision" data-id="${esc(m.id)}" data-decision="reject">Отклонить</button>
    </div>
  </div>`;
}

function inboxLearningHtml(l: InboxResponse["learning"][number]): string {
  return `<div class="card">
    <div class="row between"><span class="chip">Обучение</span><span class="tiny">${esc(fmtRelative(l.createdAt))}</span></div>
    <h3 class="card-title" style="margin-top:8px">${esc(l.title)}</h3>
    ${l.summary ? `<div class="muted">${esc(l.summary)}</div>` : ""}
    ${l.risk ? `<div class="tiny" style="margin-top:4px">Риск: ${esc(l.risk)}</div>` : ""}
    <div class="btn-row">
      <button class="btn small" data-action="learning-decision" data-id="${esc(l.id)}" data-decision="approve">Одобрить</button>
      <button class="btn small sec" data-action="learning-decision" data-id="${esc(l.id)}" data-decision="reject">Отклонить</button>
    </div>
  </div>`;
}

function inboxHandoffHtml(h: InboxResponse["handoffs"][number]): string {
  return `<div class="card">
    <div class="row between"><span class="chip warn">Handoff · ${esc(h.status)}</span><span class="tiny">${h.slaDueAt ? `до ${esc(fmtDate(h.slaDueAt))}` : ""}</span></div>
    <h3 class="card-title" style="margin-top:8px">${esc(h.reason)}</h3>
    <div class="muted">${h.chatTitle ? `Чат: ${esc(h.chatTitle)} · ` : ""}${esc(fmtRelative(h.createdAt))}${h.assignee ? ` · ${esc(h.assignee)}` : ""}</div>
    <div class="btn-row">
      ${h.status === "open" ? `<button class="btn small" data-action="handoff-action" data-id="${esc(h.id)}" data-decision="assign">Взять в работу</button>` : ""}
      <button class="btn small sec" data-action="handoff-action" data-id="${esc(h.id)}" data-decision="close">Закрыть</button>
    </div>
  </div>`;
}

function screenInbox(): string {
  const inbox = state.inbox;
  if (!inbox) return skeletonHtml();
  const f = state.inboxFilter;
  const counts = {
    approvals: inbox.approvals.filter((a) => a.status === "pending").length,
    moderation: inbox.moderation.filter((m) => m.status === "queued").length,
    learning: inbox.learning.filter((l) => l.status === "pending").length,
    handoffs: inbox.handoffs.filter((h) => h.status === "open" || h.status === "assigned").length,
  };
  const items: string[] = [];
  if (f === "all" || f === "approvals") items.push(...inbox.approvals.filter((a) => a.status === "pending").map(inboxApprovalHtml));
  if (f === "all" || f === "moderation") items.push(...inbox.moderation.filter((m) => m.status === "queued").map(inboxModerationHtml));
  if (f === "all" || f === "learning") items.push(...inbox.learning.filter((l) => l.status === "pending").map(inboxLearningHtml));
  if (f === "all" || f === "handoff") items.push(...inbox.handoffs.filter((h) => h.status === "open" || h.status === "assigned").map(inboxHandoffHtml));
  return `
    <div class="chip-scroll" style="margin-top:8px">
      ${[["all", `Все · ${counts.approvals + counts.moderation + counts.learning + counts.handoffs}`], ["approvals", `Подтверждения · ${counts.approvals}`], ["moderation", `Модерация · ${counts.moderation}`], ["learning", `Обучение · ${counts.learning}`], ["handoff", `Handoff · ${counts.handoffs}`]].map(([value, label]) =>
        `<button class="chip ${f === value ? "active" : ""}" data-action="inbox-filter" data-value="${value}">${label}</button>`).join("")}
    </div>
    ${items.length ? items.join("") : `<div class="empty"><div class="big">✅</div><div>Всё спокойно</div><div class="tiny" style="margin-top:4px">Новые запросы появятся здесь.</div></div>`}
  `;
}

function screenRuns(): string {
  const center = state.actionCenter;
  if (!center) return skeletonHtml();
  const runs = center.runs.length
    ? center.runs.map((run) => `<div class="card">
        <div class="row between"><b>${esc(run.workflowName ?? `Запуск ${run.runId.slice(0, 12)}`)}</b><span class="chip ${run.status === "succeeded" ? "ok" : run.status === "failed" || run.status === "cancelled" ? "danger" : "warn"}">${esc(run.status)}</span></div>
        <div class="tiny" style="margin-top:4px">${esc(run.runId)} · узлов: ${run.nodeCount} · ${esc(run.updatedAt)}</div>
        ${run.error ? `<div class="tiny" style="margin-top:4px">Ошибка: ${esc(run.error)}</div>` : ""}
        <div class="btn-row" style="margin-top:8px">
          ${run.status === "paused" || run.status === "waiting" || run.status === "queued" || run.status === "dead_letter" ? `<button class="btn small sec" data-action="kernel-run-action" data-id="${esc(run.runId)}" data-run-action="resume">Продолжить</button>` : ""}
          ${run.status === "running" || run.status === "waiting" || run.status === "queued" ? `<button class="btn small sec" data-action="kernel-run-action" data-id="${esc(run.runId)}" data-run-action="pause">Пауза</button><button class="btn small sec" data-action="kernel-run-action" data-id="${esc(run.runId)}" data-run-action="cancel">Отменить</button>` : ""}
        </div>
      </div>`).join("")
    : `<div class="card flat"><div class="muted">Запусков пока нет.</div></div>`;
  const approvals = center.approvals.filter((approval) => approval.status === "pending").length
    ? center.approvals.filter((approval) => approval.status === "pending").map((approval) => `<div class="card">
        <div class="row between"><b>${esc(approval.action)}</b><span class="chip warn">pending</span></div>
        <div class="tiny" style="margin-top:4px">${esc(approval.reason)}</div>
        <div class="btn-row" style="margin-top:8px">
          <button class="btn small" data-action="kernel-approval" data-id="${esc(approval.id)}" data-decision="approve">Разрешить</button>
          <button class="btn small sec" data-action="kernel-approval" data-id="${esc(approval.id)}" data-decision="deny">Отклонить</button>
        </div>
      </div>`).join("")
    : `<div class="card flat"><div class="muted">Подтверждений нет.</div></div>`;
  return `
    <div class="stat-grid">
      <div class="stat"><div class="n">${center.counts.active}</div><div class="l">Активные</div></div>
      <div class="stat"><div class="n">${center.counts.waiting}</div><div class="l">Ждут</div></div>
      <div class="stat ${center.counts.pendingApprovals ? "attention" : ""}"><div class="n">${center.counts.pendingApprovals}</div><div class="l">Подтверждения</div></div>
    </div>
    <div class="section-title">Запуски</div>
    ${runs}
    <div class="section-title">Подтверждения</div>
    ${approvals}
  `;
}

function screenMore(): string {
  const links = [
    ["rules", "Правила", "Сценарии и правила по умолчанию"],
    ["memory", "Память", "Решения, вопросы и заметки Гриши"],
    ["runs", "Запуски", "Центр действий: запуски, артефакты и подтверждения"],
    ["insights", "Аналитика", "Активность, модерация и handoff"],
    ["widgets", "Виджеты и отчёты", "Сохранённые страницы"],
    ["integrations", "Интеграции", "Telegram Business, Guest, MCP и календарь"],
    ["settings", "Настройки и диагностика", "Доступ, здоровье, аудит"],
  ];
  return `
    <div class="section-title">Разделы</div>
    <div class="card" style="padding:4px 14px">
      ${links.map(([id, title, desc]) => `<div class="list-item row between" style="cursor:pointer" data-action="nav" data-screen="${id}">
        <div class="grow"><div style="font-weight:500;font-size:13.5px">${title}</div><div class="tiny" style="margin-top:2px">${desc}</div></div>
        <span class="muted">›</span>
      </div>`).join("")}
    </div>
    <div class="section-title">Владелец</div>
    <div class="card">
      <div class="row between"><div><b>${esc(state.me?.firstName ?? "Владелец")}</b><div class="tiny" style="margin-top:2px">Telegram ID: ${esc(mask(state.me?.userId ?? "—", 4))}</div></div><span class="chip ok">owner-only</span></div>
      <div class="muted" style="margin-top:8px">Доступ к Пульту имеют только вы. Открыть Пульт можно только из бота Гриша.</div>
    </div>
    <div class="phone-note">Пульт Гриши · shadcn/ui (base-nova · neutral)</div>
  `;
}

function screenRules(): string {
  const meta = state.meta;
  if (!meta) return skeletonHtml();
  const labelByKey = new Map(meta.settings.map((s) => [s.id, s.label]));
  return `
    <div class="card flat"><div class="muted">Сценарий задаёт базовые правила для группы. В карточке группы можно менять отдельные переключатели — они станут переопределениями.</div></div>
    ${meta.presets.map((preset) => `<div class="card">
      <div class="row between"><h3 class="card-title">${esc(preset.title)}</h3><span class="chip">${esc(preset.id)}</span></div>
      <div class="muted" style="margin-top:3px">${esc(preset.description)}</div>
      <div class="chips" style="margin-top:8px">${preset.rules.slice(0, 8).map((rule) => `<span class="chip" style="padding:0 6px;font-size:10.5px">${esc(labelByKey.get(rule.key) ?? rule.key)}: ${esc(String(rule.value))}</span>`).join("")}</div>
      <div class="btn-row"><button class="btn small sec" data-action="nav" data-screen="chats">Открыть группы</button></div>
    </div>`).join("")}
  `;
}

function screenMemory(): string {
  if (!state.memory) return skeletonHtml();
  const filtered = state.memoryKind === "all" ? state.memory : state.memory.filter((m) => m.kind === state.memoryKind);
  return `
    <div class="chip-scroll" style="margin-top:8px">
      ${[["all", "Все"], ["decision", "Решения"], ["question", "Вопросы"], ["follow_up", "Follow-up"], ["note", "Заметки"]].map(([value, label]) =>
        `<button class="chip ${state.memoryKind === value ? "active" : ""}" data-action="memory-filter" data-value="${value}">${label}</button>`).join("")}
    </div>
    <div class="card flat"><div class="muted">Память хранит решения и договорённости из групп. Владелец может подтвердить или удалить запись.</div></div>
    <div class="card">
      ${filtered.length ? filtered.map((item) => `<div class="list-item">
        <div class="row between"><span class="chip ${item.status === "confirmed" ? "ok" : "warn"}">${esc(KIND_LABELS[item.kind] ?? item.kind)}</span><span class="tiny">${esc(chatTitle(item.chatId))}</span></div>
        <div style="margin-top:6px;font-size:13px;line-height:1.4">${esc(item.text)}</div>
        <div class="row between" style="margin-top:8px">
          <span class="tiny">${esc(STATUS_LABELS[item.status] ?? item.status)} · ${esc(fmtRelative(item.updatedAt))}</span>
          <span class="row gap6">
            ${item.status !== "confirmed" ? `<button class="btn small sec" data-action="memory-confirm" data-id="${esc(item.id)}">Подтвердить</button>` : ""}
            <button class="btn small sec" data-action="memory-delete" data-id="${esc(item.id)}">Убрать</button>
          </span>
        </div>
      </div>`).join("") : `<div class="empty"><div class="big">🧠</div><div>Записей нет</div><div class="tiny" style="margin-top:4px">Гриша сохранит решения, когда они появятся в группах.</div></div>`}
    </div>
  `;
}

function screenInsights(): string {
  const ins = state.insights;
  if (!ins) return skeletonHtml();
  const max = Math.max(1, ...ins.byChat.map((c) => c.memory + c.moderation + c.handoffs));
  return `
    <div class="section-title">Обзор</div>
    <div class="stat-grid">
      <div class="stat"><div class="n">${ins.metrics.chats}</div><div class="l">Групп</div></div>
      <div class="stat"><div class="n">${ins.metrics.memoryItems}</div><div class="l">Записей памяти</div></div>
      <div class="stat"><div class="n">${ins.metrics.moderation}</div><div class="l">Решений модерации</div></div>
      <div class="stat"><div class="n">${ins.metrics.handoffs}</div><div class="l">Handoff</div></div>
    </div>
    <div class="card">
      <h3 class="card-title">Активность по группам</h3>
      ${ins.byChat.length ? `<div class="bar-wrap">${ins.byChat.map((c) => {
        const total = c.memory + c.moderation + c.handoffs;
        const width = Math.round((total / max) * 100);
        return `<div class="bar-row"><span>${esc(c.title)}</span><div class="bar"><i style="width:${width}%"></i></div><span>${total}</span></div>`;
      }).join("")}</div>` : `<div class="muted" style="margin-top:8px">Данных пока нет — статистика появится после первых событий.</div>`}
    </div>
    <div class="card flat"><div class="muted">Метрики построены по фактическим хранилищам: память, модерация, handoff и подтверждения.</div></div>
  `;
}

function screenWidgets(): string {
  if (!state.widgets) return skeletonHtml();
  return `
    <div class="card flat"><div class="muted">Виджеты — интерактивные страницы Mini App. Агент создаёт их из реальных данных и присылает в чат кнопкой. Встроенные HTML-виджеты Telegram в production недоступны.</div></div>
    <div class="section-title">Сохранённые страницы</div>
    ${state.widgets.length ? state.widgets.map((w) => `<div class="card">
      <div class="row between"><h3 class="card-title">${esc(w.title)}</h3><span class="chip ${w.status === "revoked" ? "danger" : w.status === "active" || !w.status ? "ok" : "warn"}">${esc(w.status ?? "active")}</span></div>
      ${w.description ? `<div class="muted" style="margin-top:3px">${esc(w.description)}</div>` : ""}
      <div class="chips" style="margin-top:8px">
        ${w.kind ? `<span class="chip">${esc(w.kind)}</span>` : ""}
        ${w.version ? `<span class="chip">v${w.version}</span>` : ""}
        ${w.access?.mode ? `<span class="chip">${esc(w.access.mode)}</span>` : ""}
        ${w.access?.chatId ? `<span class="chip">${esc(w.access.chatId)}</span>` : ""}
        <span class="chip">${esc(fmtRelative(w.updatedAt))}</span>
      </div>
      <div class="btn-row wrap" style="margin-top:10px">
        <button class="btn small" data-action="open-widget" data-id="${esc(w.id)}">Открыть</button>
        <button class="btn small sec" data-action="delete-widget" data-id="${esc(w.id)}">Удалить</button>
      </div>
    </div>`).join("") : `<div class="empty"><div class="big">📊</div><div>Пока нет сохранённых страниц</div><div class="tiny" style="margin-top:4px">Попроси агента создать виджет, например «сделай интерактивный табель».</div></div>`}
    <div class="section-title">Создать пустую страницу</div>
    <div class="card">
      <label class="field-label">Название страницы</label>
      <input type="text" maxlength="120" placeholder="Например: Расходы за неделю" value="${esc(state.widgetTitle)}" data-input="widget-title" />
      <div class="btn-row"><button class="btn small" data-action="create-widget">Создать страницу</button></div>
    </div>
  `;
}

function screenIntegrations(): string {
  if (!state.integrations) return skeletonHtml();
  return `
    <div class="card flat"><div class="muted">Интеграции включаются только после выполнения условий. Секреты не показываются.</div></div>
    ${state.integrations.map((item) => `<div class="card">
      <div class="row between"><h3 class="card-title">${esc(item.title)}</h3><span class="chip ${item.enabled ? "ok" : ""}">${esc(item.enabled ? "включено" : item.state)}</span></div>
      <div class="muted" style="margin-top:3px">${esc(item.description)}</div>
      <div class="setting" style="border:0;padding-bottom:0">
        <div class="s-text"><div class="s-title">${item.enabled ? "Включено" : "Выключено"}</div><div class="s-desc">${item.enabled ? "Функция отмечена как включённая." : "Включите, чтобы использовать."}</div></div>
        <input type="checkbox" class="switch" role="switch" aria-label="${esc(item.title)}" data-change="integration-toggle" data-id="${esc(item.id)}" ${item.enabled ? "checked" : ""}>
      </div>
    </div>`).join("")}
  `;
}

function screenSettings(): string {
  const diag = state.diagnostics;
  if (!diag) return skeletonHtml();
  const audit = state.audit ?? [];
  return `
    <div class="section-title">Доступ</div>
    <div class="card">
      <div class="row between"><div><b>Только владелец</b><div class="tiny" style="margin-top:2px">Telegram ID: ${esc(mask(state.me?.userId ?? "—", 4))}</div></div><span class="chip ok">owner-only</span></div>
      <div class="muted" style="margin-top:8px">Доступ к Пульту имеют только вы. Открыть Пульт можно только из бота Гриша.</div>
    </div>
    <div class="section-title">Здоровье системы</div>
    <div class="card">
      <div class="check-list">${diag.checks.map((check) => `<div class="check ${check.ok ? "ok" : "warn"}"><span class="mark">${check.ok ? "✓" : "!"}</span><span><b>${esc(check.label)}</b>${check.detail ? `<span class="tiny"> — ${esc(check.detail)}</span>` : ""}</span></div>`).join("")}</div>
      <div class="btn-row"><button class="btn small sec" data-action="reload-settings">Обновить</button></div>
    </div>
    <div class="section-title">Хранилища</div>
    <div class="card">
      ${Object.entries(diag.files).map(([name, ok]) => `<div class="kv"><span class="k">${esc(name)}</span><span class="v">${ok ? "есть" : "нет"}</span></div>`).join("")}
    </div>
    <div class="section-title">Telegram Mini App</div>
    <div class="card">
      <div class="kv"><span class="k">URL</span><span class="v">${esc(diag.miniApp.url ?? "не настроен")}</span></div>
      <div class="kv"><span class="k">Short name</span><span class="v">${esc(diag.miniApp.shortName)}</span></div>
      <div class="kv"><span class="k">Startapp по умолчанию</span><span class="v">${esc(diag.miniApp.defaultStartapp)}</span></div>
      <div class="kv"><span class="k">HTML-виджеты</span><span class="v">${diag.miniApp.widgetsBlocked ? "недоступны в production" : "доступны"}</span></div>
      <div class="tiny" style="margin-top:6px">Node ${esc(diag.node)} · каталог ${esc(diag.configDir)}</div>
    </div>
    <div class="section-title">Аудит изменений</div>
    <div class="card">
      ${audit.length ? audit.map(auditRowHtml).join("") : `<div class="muted">Изменений пока нет.</div>`}
    </div>
  `;
}

function screenLogin(): string {
  const code = state.authError ?? "no_telegram";
  const texts: Record<string, { title: string; body: string }> = {
    no_telegram: {
      title: "Откройте Пульт из Telegram",
      body: "Пульт Гриши доступен только как Telegram Mini App. Нажмите кнопку «Пульт Гриши» в боте Гриша или отправьте /pult.",
    },
    not_owner: {
      title: "Доступ ограничен",
      body: "Пульт Гриши пока доступен только владельцу. Если это ошибка — напишите Грише в Telegram.",
    },
    initdata_expired: {
      title: "Сессия устарела",
      body: "Закройте Пульт и откройте его заново из бота Гриша.",
    },
    session_expired: {
      title: "Сессия истекла",
      body: "Закройте Пульт и откройте его заново из бота Гриша.",
    },
    owner_not_configured: {
      title: "Владелец не настроен",
      body: "На сервере не задан ownerUserId. Настройте владельца и перезапустите сервис.",
    },
    mini_auth_not_configured: {
      title: "Бот не настроен",
      body: "На сервере не задан Telegram bot token. Настройте бота и перезапустите сервис.",
    },
    network_error: {
      title: "Нет соединения",
      body: "Не удалось связаться с сервером. Проверьте сеть и попробуйте ещё раз.",
    },
  };
  const text = texts[code] ?? { title: "Не удалось войти", body: "Откройте Пульт заново из бота Гриша." };
  return `<div class="mini-shell login-shell">
    <div class="login-card">
      <div class="login-icon">${ICONS.lock}</div>
      <h1>${esc(text.title)}</h1>
      <p>${esc(text.body)}</p>
      <div class="card flat"><div class="muted">Пульт Гриши — личный пульт владельца. Вход подтверждается Telegram, прямые ссылки без подписи не дают доступа.</div></div>
      <div class="btn-row" style="justify-content:center"><button class="btn small sec" data-action="retry-auth">Повторить</button></div>
    </div>
  </div>`;
}

function titleForScreen(): { title: string; sub?: string } {
  if (state.screen === "chat") {
    const chat = state.chatDetail?.chat;
    return { title: chat?.title ?? "Группа", sub: chat ? `${chat.chatType} · ${CHAT_STATUS_LABELS[chat.status] ?? chat.status}` : undefined };
  }
  return { title: SCREEN_TITLES[state.screen] ?? "Пульт Гриши" };
}

function badgeTone(value: unknown): string {
  const text = String(value ?? "").toLowerCase();
  if (/ожид|pending|await|warn|вниман/.test(text)) return "warn";
  if (/готов|done|подтвержд|active|success|выполн|approved/.test(text)) return "ok";
  if (/отклон|fail|ошиб|danger|просроч|rejected|denied/.test(text)) return "danger";
  return "";
}

function renderWidgetCell(value: unknown, type?: string): string {
  if (value === null || value === undefined || value === "") return `<span class="muted">—</span>`;
  if (type === "badge") return `<span class="chip ${badgeTone(value)}">${esc(value)}</span>`;
  if (type === "progress") {
    const n = Number(value);
    const width = Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
    return `<div class="bar" style="min-width:80px"><i style="width:${width}%"></i></div>`;
  }
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (type === "money") return `${esc(value)}`;
  return esc(value);
}

function shiftCalendarMonth(ym: string, delta: number): string {
  const [year, month] = ym.split("-").map(Number);
  const date = new Date(Date.UTC(year || 2026, (month || 1) - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function calendarMonthLabel(ym: string): string {
  const [year, month] = ym.split("-").map(Number);
  const raw = new Date(Date.UTC(year || 2026, (month || 1) - 1, 1)).toLocaleString("ru-RU", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function compactShiftTime(value?: string): string {
  const text = (value ?? "").trim();
  const match = /^(\d{2}):(\d{2})\s*[–—-]\s*(\d{2}):(\d{2})$/.exec(text);
  if (!match) return text;
  const start = match[1] === "00" ? "00" : `${Number(match[1])}${match[2] === "00" ? "" : `:${match[2]}`}`;
  const end = `${Number(match[3])}${match[4] === "00" ? "" : `:${match[4]}`}`;
  return `${start}–${end}`;
}

function calendarCells(ym: string, weekStartsOn: number): Array<{ date: string; day: number; inMonth: boolean }> {
  const [year, month] = ym.split("-").map(Number);
  const first = new Date(Date.UTC(year || 2026, (month || 1) - 1, 1));
  const dow = first.getUTCDay();
  const offset = weekStartsOn === 0 ? dow : (dow + 6) % 7;
  const start = new Date(first);
  start.setUTCDate(1 - offset);
  const cells: Array<{ date: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    cells.push({ date, day: d.getUTCDate(), inMonth: d.getUTCMonth() === (month || 1) - 1 });
  }
  return cells;
}

function renderWidgetCalendar(block: WidgetBlockView, key: string): string {
  const events = block.events ?? [];
  const monthFromEvents = events.find((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date))?.date.slice(0, 7);
  const defaultMonth = new Date().toISOString().slice(0, 7);
  const stored = state.widgetCalendarMonth[key];
  const ym = stored && /^\d{4}-\d{2}$/.test(stored) ? stored : (block.month ?? monthFromEvents ?? defaultMonth);
  const weekStartsOn = block.weekStartsOn === 0 ? 0 : 1;
  const weekdays = weekStartsOn === 0 ? ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"] : ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  const byDate = new Map<string, WidgetBlockView["events"]>();
  for (const event of events) {
    const list = byDate.get(event.date) ?? [];
    list!.push(event);
    byDate.set(event.date, list);
  }
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const selected = state.widgetSelectedDay[key] ?? "";
  const selectedEvents = selected ? byDate.get(selected) ?? [] : [];
  const cells = calendarCells(ym, weekStartsOn);
  const monthEvents = events.filter((event) => event.date.startsWith(ym));
  const monthHours = monthEvents.reduce((sum, event) => sum + (typeof event.hours === "number" ? event.hours : 0), 0);
  const monthPending = monthEvents.filter((event) => /ожид|pending/i.test(event.status ?? "")).length;
  return `<div class="calendar-card">
    <div class="calendar-head">
      <button class="icon-btn" data-action="widget-calendar-nav" data-block="${esc(key)}" data-month="${esc(ym)}" data-delta="-1" aria-label="Предыдущий месяц">‹</button>
      <div class="calendar-title">${esc(calendarMonthLabel(ym))}</div>
      <button class="icon-btn" data-action="widget-calendar-nav" data-block="${esc(key)}" data-month="${esc(ym)}" data-delta="1" aria-label="Следующий месяц">›</button>
    </div>
    <div class="calendar-grid">
      ${weekdays.map((day) => `<div class="calendar-weekday">${esc(day)}</div>`).join("")}
      ${cells.map((cell) => {
        const dayEvents = byDate.get(cell.date) ?? [];
        const classes = [
          "calendar-cell",
          cell.inMonth ? "" : "outside",
          cell.date === today ? "today" : "",
          cell.date === selected ? "selected" : "",
        ].filter(Boolean).join(" ");
        return `<button class="${classes}" data-action="widget-calendar-day" data-block="${esc(key)}" data-date="${esc(cell.date)}">
          <span class="calendar-daynum">${cell.day}</span>
          <span class="calendar-events">
            ${dayEvents.slice(0, 3).map((event) => `<span class="calendar-event ${esc(event.tone ?? "")}"${event.color ? ` style="border-left-color:${esc(event.color)}"` : ""}>
              <span class="calendar-event-main"><b class="calendar-event-name">${esc(event.title)}</b>${event.hours !== undefined ? `<span class="calendar-event-hours">${event.hours}ч</span>` : ""}</span>
              ${event.subtitle ? `<span class="calendar-event-sub">${esc(compactShiftTime(event.subtitle))}</span>` : event.status ? `<span class="calendar-event-sub">${esc(event.status)}</span>` : ""}
            </span>`).join("")}
            ${dayEvents.length > 3 ? `<span class="calendar-more">+${dayEvents.length - 3}</span>` : ""}
          </span>
        </button>`;
      }).join("")}
    </div>
    <div class="calendar-summary">
      <span>${monthEvents.length} смен</span>
      <span>${monthHours} ч</span>
      ${monthPending ? `<span class="warn">${monthPending} ожидают</span>` : ""}
    </div>
    ${selected ? `<div class="calendar-day-panel">
      <div class="row between"><b>${esc(selected)}</b><button class="btn small sec" data-action="widget-calendar-day" data-block="${esc(key)}" data-date="${esc(selected)}">Закрыть</button></div>
      ${selectedEvents.length ? selectedEvents.map((event) => `<div class="calendar-detail-row">
        <div class="grow"><div style="font-weight:500;font-size:13px">${esc(event.title)}</div>
        ${event.subtitle ? `<div class="tiny">${esc(event.subtitle)}</div>` : ""}</div>
        ${event.hours !== undefined ? `<span class="chip">${event.hours} ч</span>` : ""}
        ${event.status ? `<span class="chip ${badgeTone(event.status)}">${esc(event.status)}</span>` : ""}
      </div>`).join("") : `<div class="muted" style="margin-top:8px">Смен в этот день нет.</div>`}
    </div>` : ""}
  </div>`;
}

function renderWidgetBlock(block: WidgetBlockView, index: number, prefix = ""): string {
  const key = `${prefix}${block.id ?? index}`;
  switch (block.type) {
    case "heading": {
      const tag = block.level === 3 ? "h3" : "h2";
      return `<${tag} class="card-title" style="margin-top:16px">${esc(block.text ?? "")}</${tag}>`;
    }
    case "text":
      return `<div class="card"><div style="white-space:pre-wrap;font-size:13.5px;line-height:1.5">${esc(block.text ?? "")}</div></div>`;
    case "metrics": {
      const items = (block.items ?? []).filter(isRecord);
      if (!items.length) return "";
      return `<div class="stat-grid">${items.map((item) => `<div class="stat">
        <div class="n ${esc(item.tone ?? "")}">${esc(item.value ?? "")}</div>
        <div class="l">${esc(item.label ?? "")}</div>
        ${typeof item.hint === "string" && item.hint ? `<div class="tiny" style="margin-top:3px">${esc(item.hint)}</div>` : ""}
      </div>`).join("")}</div>`;
    }
    case "table": {
      const columns = block.columns ?? [];
      const allRows = block.rows ?? [];
      const filterBy = block.filterBy ?? [];
      const filters = filterBy.map((columnKey) => {
        const filterId = `${key}:${columnKey}`;
        const value = state.widgetFilters[filterId] ?? "";
        const label = columns.find((c) => c.key === columnKey)?.label ?? columnKey;
        return `<input class="input" style="min-width:110px;flex:1" type="text" placeholder="Фильтр: ${esc(label)}" value="${esc(value)}" data-change="widget-filter-input" data-filter-id="${esc(filterId)}">`;
      }).join("");
      const rows = allRows.filter((row) =>
        filterBy.every((columnKey) => {
          const wanted = (state.widgetFilters[`${key}:${columnKey}`] ?? "").trim().toLowerCase();
          if (!wanted) return true;
          return String(row[columnKey] ?? "").toLowerCase().includes(wanted);
        }),
      );
      const limit = block.pageSize && block.pageSize > 0 ? block.pageSize : 500;
      const visible = rows.slice(0, limit);
      return `<div class="card">
        ${block.title ? `<h3 class="card-title" style="margin-bottom:8px">${esc(block.title)}</h3>` : ""}
        ${filterBy.length ? `<div class="row wrap gap6" style="margin-bottom:10px">${filters}</div>` : ""}
        <div class="table-wrap"><table class="data-table">
          <thead><tr>${columns.map((col) => `<th>${esc(col.label)}</th>`).join("")}</tr></thead>
          <tbody>
            ${visible.length ? visible.map((row) => `<tr>${columns.map((col) => `<td class="${col.type === "number" || col.type === "money" || col.type === "percent" ? "num" : ""}">${renderWidgetCell(row[col.key], col.type)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${Math.max(1, columns.length)}"><div class="muted" style="padding:10px 0">Нет строк по фильтру.</div></td></tr>`}
          </tbody>
        </table></div>
        ${rows.length > limit ? `<div class="tiny" style="margin-top:6px">Показано ${limit} из ${rows.length} строк.</div>` : ""}
      </div>`;
    }
    case "bars": {
      const items = (block.items ?? []).filter(isRecord);
      if (!items.length) return "";
      const values = items.map((item) => {
        const n = Number(item.value);
        return Number.isFinite(n) ? n : 0;
      });
      const max = Math.max(1, ...values, ...items.map((item) => (typeof item.max === "number" ? item.max : 0)));
      return `<div class="card">
        ${block.title ? `<h3 class="card-title" style="margin-bottom:8px">${esc(block.title)}</h3>` : ""}
        <div class="bar-wrap">${items.map((item, i) => {
          const width = Math.round((values[i]! / max) * 100);
          return `<div class="bar-row"><span>${esc(item.label ?? "")}</span><div class="bar"><i style="width:${width}%"></i></div><span>${esc(item.value ?? "")}</span></div>${typeof item.hint === "string" && item.hint ? `<div class="tiny" style="margin:-4px 0 6px">${esc(item.hint)}</div>` : ""}`;
        }).join("")}</div>
      </div>`;
    }
    case "callout":
      return `<div class="card ${block.tone === "warning" ? "warn" : block.tone === "danger" ? "danger" : ""}">
        ${block.title ? `<div style="font-weight:600;font-size:13px;margin-bottom:4px">${esc(block.title)}</div>` : ""}
        <div style="font-size:13px;line-height:1.45">${esc(block.text ?? "")}</div>
      </div>`;
    case "divider":
      return `<div class="divider"></div>`;
    case "calendar":
      return renderWidgetCalendar(block, key);
    case "tabs": {
      const tabs = block.tabs ?? [];
      if (!tabs.length) return "";
      const active = Math.min(tabs.length - 1, Math.max(0, state.widgetTabs[key] ?? 0));
      const hasCalendar = tabs.some((tab) => tab.blocks.some((child) => child.type === "calendar"));
      if (hasCalendar) {
        return `<div class="timesheet-tabs-wrap">
          <div class="row between gap6"><div class="tabs grow">${tabs.map((tab, i) => `<button class="${i === active ? "active" : ""}" data-action="widget-tab" data-block="${esc(key)}" data-index="${i}">${esc(tab.label)}</button>`).join("")}</div><button class="icon-btn" data-action="widget-refresh" aria-label="Обновить">↻</button></div>
          <div class="widget-tab-body">${(tabs[active]?.blocks ?? []).map((child, i) => renderWidgetBlock(child, i, `${key}:${active}:`)).join("")}</div>
        </div>`;
      }
      return `<div class="card">
        <div class="tabs">${tabs.map((tab, i) => `<button class="${i === active ? "active" : ""}" data-action="widget-tab" data-block="${esc(key)}" data-index="${i}">${esc(tab.label)}</button>`).join("")}</div>
        <div class="widget-tab-body">${(tabs[active]?.blocks ?? []).map((child, i) => renderWidgetBlock(child, i, `${key}:${active}:`)).join("")}</div>
      </div>`;
    }
    default:
      return "";
  }
}

function renderWidgetBlocks(blocks: WidgetBlockView[]): string {
  return blocks.map((block, index) => renderWidgetBlock(block, index)).join("");
}

function widgetScreenHtml(): string {
  const widget = state.widget;
  if (!widget) return "";
  const actions = widget.actions.filter((action) => action.allowed !== false);
  const blocks = widget.kind === "timesheet" ? widget.blocks.filter((block) => block.type !== "metrics") : widget.blocks;
  return `
    ${blocks.length ? renderWidgetBlocks(blocks) : `<div class="card"><div class="empty"><div>В виджете пока нет содержимого.</div></div></div>`}
    ${actions.length ? `<div class="section-title">Действия</div><div class="card widget-actions"><div class="btn-row wrap">${actions.map((action) => {
      const busy = state.widgetActionBusy === action.id;
      const cls = action.variant === "destructive" ? "danger" : action.variant === "secondary" ? "sec" : "";
      return `<button class="btn ${cls} small" data-action="widget-action" data-id="${esc(action.id)}" ${busy ? "disabled" : ""}>${busy ? "Выполняется…" : esc(action.label)}</button>`;
    }).join("")}</div></div>` : ""}
    <div class="phone-note">Виджет · ${esc(widget.id)} · данные с сервера</div>
  `;
}

function renderWidgetShell(): void {
  const app = document.getElementById("app");
  if (!app) return;
  const title = state.widget?.title ?? "Виджет";
  const sub = state.widget ? `${state.widget.kind} · v${state.widget.version}` : "Mini App";
  const body = state.widgetError
    ? `<div class="card"><div class="empty"><div class="big">${ICONS.lock}</div><div>${esc(widgetErrorMessage(state.widgetError))}</div><div class="btn-row" style="justify-content:center;margin-top:14px"><button class="btn small" data-action="widget-refresh">Повторить</button></div></div></div>`
    : state.loading || !state.widget
      ? skeletonHtml()
      : `${state.error ? errorBannerHtml() : ""}${widgetScreenHtml()}`;
  app.innerHTML = `<div class="mini-shell widget-shell">
    <main class="content widget-content" id="content">${body}</main>
    <div id="overlay"></div>
  </div>`;
  renderOverlay();
}

function renderShell(): void {
  if (state.widgetMode) {
    renderWidgetShell();
    return;
  }
  const app = document.getElementById("app");
  if (!app) return;
  if (!state.me) {
    app.innerHTML = state.loading
      ? `<div class="mini-shell login-shell"><div class="loading" style="width:100%;max-width:320px"><div class="skeleton short"></div><div class="skeleton"></div></div></div>`
      : screenLogin();
    return;
  }
  const data = titleForScreen();
  const root = ROOT_SCREENS.has(state.screen);
  const badge = state.inboxCounts.approvals + state.inboxCounts.moderation + state.inboxCounts.learning + state.inboxCounts.handoffs;
  let content = "";
  if (state.loading && !hasDataForScreen()) content = skeletonHtml();
  else {
    switch (state.screen) {
      case "home": content = screenHome(); break;
      case "chats": content = screenChats(); break;
      case "chat": content = screenChat(); break;
      case "assistant": content = screenAssistant(); break;
      case "inbox": content = screenInbox(); break;
      case "runs": content = screenRuns(); break;
      case "more": content = screenMore(); break;
      case "rules": content = screenRules(); break;
      case "memory": content = screenMemory(); break;
      case "insights": content = screenInsights(); break;
      case "widgets": content = screenWidgets(); break;
      case "integrations": content = screenIntegrations(); break;
      case "settings": content = screenSettings(); break;
      default: content = screenHome();
    }
  }
  const navItems: Array<[string, string, string]> = [
    ["home", "Главная", ICONS.home],
    ["chats", "Группы", ICONS.chats],
    ["assistant", "Гриша", ICONS.assistant],
    ["inbox", "Входящие", ICONS.inbox],
    ["more", "Ещё", ICONS.more],
  ];
  app.innerHTML = `<div class="mini-shell">
    <header class="topbar">
      ${root ? "" : `<button class="icon-btn" data-action="back" aria-label="Назад">${ICONS.back}</button>`}
      <div class="title">${esc(data.title)}${data.sub ? `<small>${esc(data.sub)}</small>` : ""}</div>
      <span class="owner-badge">Личный режим</span>
      <button class="icon-btn" data-action="toggle-theme" aria-label="Сменить тему">${state.theme === "dark" ? ICONS.sun : ICONS.moon}</button>
    </header>
    <main class="content" id="content">
      ${errorBannerHtml()}
      ${content}
    </main>
    <nav class="bottomnav" style="${root ? "" : "display:none"}">
      ${navItems.map(([screen, label, icon]) => `<button class="${state.screen === screen ? "active" : ""}" data-action="nav" data-screen="${screen}" aria-label="${label}">${icon}<span>${label}</span>${screen === "inbox" && badge ? `<span class="nav-badge">${badge}</span>` : ""}</button>`).join("")}
    </nav>
    <div id="overlay"></div>
  </div>`;
  renderOverlay();
}

function render(): void {
  document.body.classList.toggle("dark", state.theme === "dark");
  renderShell();
}

/* ============================== MUTATIONS ============================== */

async function refreshChat(): Promise<void> {
  if (!state.chatId) return;
  const res = await api.chat(state.chatId);
  state.chatDetail = res.detail;
}

async function refreshWidget(): Promise<void> {
  await loadWidgetData(false);
}

function widgetIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    // fallback below
  }
  return `w-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function runWidgetAction(actionId: string): Promise<void> {
  if (!state.widgetId) return;
  state.widgetActionBusy = actionId;
  render();
  try {
    const res = await widgetApi.action(state.widgetId, actionId, {}, widgetIdempotencyKey());
    showToast(res.idempotent ? "Действие уже выполнено" : "Готово");
    await loadWidgetData(true);
  } catch (error) {
    if (error instanceof ApiError && (error.code === "widget_revoked" || error.code === "widget_expired")) {
      state.widgetError = error.code;
      render();
      return;
    }
    showToast(error instanceof ApiError ? errorMessage(error) : "Не удалось выполнить действие");
  } finally {
    state.widgetActionBusy = null;
    render();
  }
}

async function patchChatSetting(id: string, value: unknown, opts: { reset?: boolean } = {}): Promise<void> {
  const detail = state.chatDetail;
  if (!detail) return;
  try {
    const res = await api.updateChatSettings(detail.chat.chatId, detail.revision, [opts.reset ? { id, reset: true } : { id, value }]);
    state.chatDetail = res.detail;
    state.simResult = null;
    state.error = null;
    render();
    showToast("Сохранено", async () => {
      try {
        const undone = await api.undo(res.undoToken);
        state.chatDetail = undone.detail;
        render();
        showToast("Изменение отменено");
      } catch (error) {
        await handleError(error);
      }
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === "revision_conflict") {
      await refreshChat();
      state.error = errorMessage(error);
      render();
      return;
    }
    await handleError(error);
  }
}

async function patchAssistant(patch: Record<string, unknown>): Promise<void> {
  const current = state.assistant;
  if (!current) return;
  try {
    const res = await api.updateAssistant(current.revision, patch);
    state.assistant = res.assistant;
    state.assistantRequiresRestart = state.assistantRequiresRestart || res.requiresRestart;
    state.error = null;
    render();
    showToast("Сохранено");
  } catch (error) {
    if (error instanceof ApiError && error.code === "revision_conflict") {
      const fresh = await api.assistant();
      state.assistant = fresh.assistant;
    }
    await handleError(error);
  }
}

async function refreshInbox(): Promise<void> {
  const res = await api.inbox();
  state.inbox = res.inbox;
  applyInboxCounts(res.inbox);
  render();
}

async function refreshOverview(): Promise<void> {
  try {
    const res = await api.overview();
    state.overview = res;
    applyOverviewCounts(res);
  } catch {
    // non-critical refresh
  }
}

async function refreshMemoryView(): Promise<void> {
  if (state.screen === "chat" && state.chatId) {
    await refreshChat();
    render();
    return;
  }
  const [mem, chats] = await Promise.all([api.memory(), api.chats()]);
  state.memory = mem.items;
  state.chats = chats.chats;
  render();
}

/* ============================== ACTIONS ============================== */

async function handleAction(action: string, el: HTMLElement): Promise<void> {
  switch (action) {
    case "retry-auth":
      void bootAuth();
      return;
    case "toggle-theme":
      toggleTheme();
      return;
    case "back":
      goBack();
      return;
    case "retry":
      void loadCurrent();
      return;
    case "close-dialog":
      closeDialog();
      return;
    case "widget-close":
      tg?.close?.();
      return;
    case "widget-refresh":
      void refreshWidget();
      return;
    case "widget-calendar-nav": {
      const block = el.dataset.block;
      const month = el.dataset.month;
      const delta = Number(el.dataset.delta ?? "0");
      if (!block || !month || !Number.isFinite(delta) || delta === 0) return;
      state.widgetCalendarMonth[block] = shiftCalendarMonth(month, delta);
      delete state.widgetSelectedDay[block];
      render();
      return;
    }
    case "widget-calendar-day": {
      const block = el.dataset.block;
      const date = el.dataset.date;
      if (!block || !date) return;
      if (state.widgetSelectedDay[block] === date) delete state.widgetSelectedDay[block];
      else state.widgetSelectedDay[block] = date;
      render();
      return;
    }
    case "widget-tab": {
      const block = el.dataset.block;
      const index = Number(el.dataset.index ?? "0");
      if (!block || !Number.isFinite(index)) return;
      state.widgetTabs[block] = index;
      render();
      return;
    }
    case "widget-action": {
      const id = el.dataset.id;
      if (!id || !state.widget) return;
      const widgetAction = state.widget.actions.find((a) => a.id === id);
      if (!widgetAction) return;
      if (widgetAction.confirm) {
        openDialog(confirmDialog(
          widgetAction.confirm,
          "Действие будет выполнено на сервере для этого виджета.",
          widgetAction.label,
          "confirm-widget-action",
          { "action-id": id },
          widgetAction.variant === "destructive",
        ));
        return;
      }
      void runWidgetAction(id);
      return;
    }
    case "confirm-widget-action": {
      const id = el.dataset.actionId;
      closeDialog();
      if (id) void runWidgetAction(id);
      return;
    }
    case "open-widget": {
      const id = el.dataset.id;
      if (id) location.hash = `#/w/${encodeURIComponent(id)}`;
      return;
    }
    case "toast-undo": {
      const undo = state.toast?.undo;
      state.toast = null;
      renderOverlay();
      if (undo) undo();
      return;
    }
    case "nav": {
      const screen = el.dataset.screen ?? "home";
      if (action === "nav" && el.dataset.filter) state.inboxFilter = el.dataset.filter;
      go(hashForScreen(screen), { root: ROOT_SCREENS.has(screen) });
      return;
    }
    case "open-chat": {
      const id = el.dataset.id;
      if (id) go(`#/chat/${encodeURIComponent(id)}/overview`);
      return;
    }
    case "chat-tab": {
      const tab = el.dataset.tab ?? "overview";
      if (!state.chatId) return;
      state.chatTab = tab;
      go(`#/chat/${encodeURIComponent(state.chatId)}/${encodeURIComponent(tab)}`, { replace: true });
      return;
    }
    case "chat-filter":
      state.chatFilter = el.dataset.value ?? "all";
      render();
      return;
    case "inbox-filter":
      state.inboxFilter = el.dataset.value ?? "all";
      render();
      return;
    case "memory-filter":
      state.memoryKind = el.dataset.value ?? "all";
      render();
      return;
    case "reload-settings":
      void loadCurrent();
      return;
    case "set-chat-setting": {
      const key = el.dataset.key ?? "";
      const value = el.dataset.value ?? "";
      if (!state.chatDetail || el.hasAttribute("disabled")) return;
      if (key === "require_mention" && value === "false") {
        openDialog(confirmDialog(
          "Отвечать на все сообщения?",
          "Гриша будет отвечать на сообщения участников без @упоминания и reply. В активной группе это может быть шумно. Вы сможете вернуть правило в один клик.",
          "Включить «Отвечать всем»",
          "confirm-chat-setting",
          { key, value },
          true,
        ));
        return;
      }
      if (key === "moderationMode" && value === "off" && state.chatDetail.moderationMode !== "off") {
        openDialog(confirmDialog(
          "Выключить модерацию?",
          "Гриша перестанет проверять сообщения и сообщать о нарушениях. Существующие записи сохранятся.",
          "Выключить",
          "confirm-chat-setting",
          { key, value },
          true,
        ));
        return;
      }
      await patchChatSetting(key, value);
      return;
    }
    case "confirm-chat-setting": {
      closeDialog();
      if (el.dataset.key) {
        const raw = el.dataset.value ?? "";
        const value = raw === "true" ? true : raw === "false" ? false : raw;
        await patchChatSetting(el.dataset.key, value);
      }
      return;
    }
    case "reset-chat-setting": {
      if (el.dataset.key) await patchChatSetting(el.dataset.key, undefined, { reset: true });
      return;
    }
    case "open-presets": {
      if (!state.chatDetail) return;
      const presetId = el.dataset.preset ?? "";
      if (presetId) {
        await openPresetPreview(presetId);
        return;
      }
      openDialog(presetDialogHtml(state.chatDetail));
      return;
    }
    case "choose-preset": {
      const presetId = el.dataset.preset;
      if (presetId) await openPresetPreview(presetId);
      return;
    }
    case "confirm-preset": {
      const presetId = el.dataset.preset;
      closeDialog();
      if (!presetId || !state.chatDetail) return;
      try {
        const res = await api.applyPreset(state.chatDetail.chat.chatId, presetId, state.chatDetail.revision);
        state.chatDetail = res.detail;
        state.simResult = null;
        state.chatTab = "overview";
        go(`#/chat/${encodeURIComponent(res.detail.chat.chatId)}/overview`, { replace: true });
        showToast("Сценарий применён");
      } catch (error) {
        if (error instanceof ApiError && error.code === "revision_conflict") {
          await refreshChat();
        }
        await handleError(error);
      }
      return;
    }
    case "simulate": {
      if (!state.chatDetail) return;
      try {
        const res = await api.simulate(state.chatDetail.chat.chatId, {
          text: state.simText,
          flags: { ...state.simFlags, service: false },
        });
        state.simResult = res;
        state.error = null;
        render();
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "add-custom-rule": {
      if (!state.chatDetail) return;
      const text = state.customRuleText.trim();
      if (!text) return;
      try {
        await api.addCustomRule(state.chatDetail.chat.chatId, text);
        state.customRuleText = "";
        await refreshChat();
        render();
        showToast("Правило добавлено");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "delete-custom-rule": {
      if (!state.chatDetail) return;
      const id = el.dataset.id;
      if (!id) return;
      openDialog(confirmDialog("Удалить правило?", "Правило будет удалено из этой группы. Действие можно будет повторить только вручную.", "Удалить", "confirm-delete-rule", { id }, true));
      return;
    }
    case "confirm-delete-rule": {
      closeDialog();
      if (!state.chatDetail || !el.dataset.id) return;
      try {
        await api.deleteCustomRule(state.chatDetail.chat.chatId, el.dataset.id);
        await refreshChat();
        render();
        showToast("Правило удалено");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "set-assistant": {
      const path = el.dataset.path ?? "";
      const value = el.dataset.value ?? "";
      if (!path) return;
      if (path.startsWith("style.")) {
        await patchAssistant({ style: { [path.slice("style.".length)]: value } });
      } else {
        await patchAssistant({ [path]: value });
      }
      return;
    }
    case "kernel-run-action": {
      const id = el.dataset.id;
      const runAction = el.dataset.runAction;
      if (id && (runAction === "pause" || runAction === "resume" || runAction === "cancel")) {
        await api.kernelRunAction(id, runAction);
        state.actionCenter = null;
        await loadCurrent();
      }
      return;
    }
    case "kernel-approval": {
      const id = el.dataset.id;
      const decision = el.dataset.decision === "approve" ? "approve" : "deny";
      if (id) {
        await api.approvalDecision(id, decision);
        state.actionCenter = null;
        await loadCurrent();
      }
      return;
    }
    case "approval-decision": {
      const id = el.dataset.id;
      const decision = el.dataset.decision === "deny" ? "deny" : "approve";
      if (!id) return;
      try {
        await api.approvalDecision(id, decision);
        await refreshInbox();
        void refreshOverview();
        showToast(decision === "approve" ? "Действие подтверждено" : "Действие отклонено");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "moderation-decision": {
      const id = el.dataset.id;
      const decision = el.dataset.decision === "reject" ? "reject" : "approve";
      if (!id) return;
      try {
        const res = await api.moderationDecision(id, decision);
        await refreshInbox();
        void refreshOverview();
        showToast(
          decision === "reject"
            ? "Отклонено"
            : res.dryRun
              ? "Решение сохранено (dry-run, сообщение не изменено)"
              : "Решение одобрено; live-исполнение не выполнено в этом запросе",
        );
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "learning-decision": {
      const id = el.dataset.id;
      const decision = el.dataset.decision === "reject" ? "reject" : "approve";
      if (!id) return;
      try {
        await api.learningDecision(id, decision);
        await refreshInbox();
        void refreshOverview();
        showToast(decision === "approve" ? "Урок одобрен" : "Предложение отклонено");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "handoff-action": {
      const id = el.dataset.id;
      const act = el.dataset.decision === "close" ? "close" : "assign";
      if (!id) return;
      try {
        await api.handoffAction(id, act);
        await refreshInbox();
        void refreshOverview();
        showToast(act === "assign" ? "Взято в работу" : "Handoff закрыт");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "memory-confirm": {
      const id = el.dataset.id;
      if (!id) return;
      try {
        await api.updateMemoryStatus(id, "confirmed");
        await refreshMemoryView();
        showToast("Подтверждено");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "memory-delete": {
      const id = el.dataset.id;
      if (!id) return;
      openDialog(confirmDialog("Удалить запись?", "Запись памяти будет удалена без возможности восстановления.", "Удалить", "confirm-memory-delete", { id }, true));
      return;
    }
    case "confirm-memory-delete": {
      closeDialog();
      const id = el.dataset.id;
      if (!id) return;
      try {
        await api.deleteMemory(id);
        await refreshMemoryView();
        showToast("Запись удалена");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "create-widget": {
      const title = state.widgetTitle.trim();
      if (!title) return;
      try {
        await api.createWidget(title);
        state.widgetTitle = "";
        const res = await api.widgets();
        state.widgets = res.widgets;
        render();
        showToast("Страница создана");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "delete-widget": {
      const id = el.dataset.id;
      if (!id) return;
      openDialog(confirmDialog("Удалить страницу?", "Сохранённая страница будет удалена.", "Удалить", "confirm-delete-widget", { id }, true));
      return;
    }
    case "confirm-delete-widget": {
      closeDialog();
      const id = el.dataset.id;
      if (!id) return;
      try {
        await api.deleteWidget(id);
        const res = await api.widgets();
        state.widgets = res.widgets;
        render();
        showToast("Страница удалена");
      } catch (error) {
        await handleError(error);
      }
      return;
    }
    case "noop":
      return;
    default:
      return;
  }
}

function presetDialogHtml(detail: ChatDetail): string {
  return `<div class="sheet-backdrop" data-backdrop="1">
    <div class="sheet" role="dialog" aria-modal="true">
      <h2>Сменить сценарий</h2>
      <div class="muted">Сценарий заменит правила чата. Ручные переопределения будут сброшены — вы увидите, что изменится.</div>
      ${detail.presets.map((preset) => `<button class="preset-option ${detail.chat.presetId === preset.id ? "active" : ""}" data-action="choose-preset" data-preset="${esc(preset.id)}">
        <div class="po-title">${esc(preset.title)}</div>
        <div class="po-desc">${esc(preset.description)}</div>
      </button>`).join("")}
      <div class="btn-row"><button class="btn sec small" style="flex:1" data-action="close-dialog">Отмена</button></div>
    </div>
  </div>`;
}

async function openPresetPreview(presetId: string): Promise<void> {
  const detail = state.chatDetail;
  if (!detail) return;
  try {
    const res = await api.previewPreset(detail.chat.chatId, presetId);
    const changesHtml = res.changes.length
      ? `<div style="margin-top:8px">${res.changes.map((change) => `<div class="kv"><span class="k">${esc(change.label)}</span><span class="v">${esc(String(change.from))} → ${esc(String(change.to))}</span></div>`).join("")}</div>`
      : `<div class="tiny" style="margin-top:8px">Эффективные значения уже совпадают с этим сценарием.</div>`;
    const overrides = res.replacesOverrides
      ? `<div class="tiny" style="margin-top:8px">Ручные переопределения (${res.replacesOverrides}) будут сброшены. Память, аналитика и история не изменятся.</div>`
      : "";
    openDialog(confirmDialog(
      `Применить «${res.preset.title}»?`,
      `<div>${esc(res.preset.description)}</div>${changesHtml}${overrides}`,
      "Применить сценарий",
      "confirm-preset",
      { preset: presetId },
    ));
  } catch (error) {
    await handleError(error);
  }
}

async function handleChange(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): Promise<void> {
  const action = el.dataset.change;
  if (action === "widget-filter-input") {
    const id = el.dataset.filterId;
    if (!id) return;
    state.widgetFilters[id] = el.value;
    render();
    return;
  }
  if (action === "chat-toggle") {
    const key = el.dataset.key;
    if (!key) return;
    const inputEl = el instanceof HTMLInputElement ? el : null;
    const checked = inputEl ? inputEl.checked : false;
    if (key === "require_mention" && !checked) {
      if (inputEl) inputEl.checked = true;
      openDialog(confirmDialog(
        "Отвечать на все сообщения?",
        "Гриша будет отвечать на сообщения участников без @упоминания и reply. В активной группе это может быть шумно. Вы сможете вернуть правило в один клик.",
        "Включить «Отвечать всем»",
        "confirm-chat-setting",
        { key, value: "false" },
        true,
      ));
      return;
    }
    if (key === "listen_only" && checked) {
      if (inputEl) inputEl.checked = false;
      openDialog(confirmDialog(
        "Включить режим «Только слушать»?",
        "Гриша перестанет отвечать в этой группе, но продолжит архивировать сообщения (если включено архивирование).",
        "Включить «Только слушать»",
        "confirm-chat-setting",
        { key, value: "true" },
      ));
      return;
    }
    await patchChatSetting(key, checked);
    return;
  }
  if (action === "custom-rule-toggle") {
    const id = el.dataset.id;
    if (!id || !state.chatDetail) return;
    try {
      await api.updateCustomRule(state.chatDetail.chat.chatId, id, { enabled: el instanceof HTMLInputElement ? el.checked : false });
      await refreshChat();
      render();
    } catch (error) {
      await handleError(error);
    }
    return;
  }
  if (action === "assistant-tool") {
    const key = el.dataset.key;
    if (!key) return;
    await patchAssistant({ tools: { [key]: el instanceof HTMLInputElement ? el.checked : false } });
    return;
  }
  if (action === "assistant-toggle") {
    const key = el.dataset.key;
    if (!key) return;
    await patchAssistant({ [key]: el instanceof HTMLInputElement ? el.checked : false });
    return;
  }
  if (action === "assistant-danger-toggle") {
    const key = el.dataset.key;
    if (!key) return;
    if (el instanceof HTMLInputElement && el.checked) {
      el.checked = false;
      openDialog(confirmDialog(
        "Применять уроки автоматически?",
        "Гриша будет менять своё поведение без вашего просмотра. Рекомендуется оставить выключенным и одобрять уроки во «Входящих».",
        "Включить автоматически",
        "confirm-learning-auto",
        {},
        true,
      ));
      return;
    }
    await patchAssistant({ [key]: false });
    return;
  }
  if (action === "confirm-learning-auto") {
    closeDialog();
    await patchAssistant({ learningAuto: true });
    return;
  }
  if (action === "integration-toggle") {
    const id = el.dataset.id;
    if (!id) return;
    try {
      const res = await api.toggleIntegration(id, el instanceof HTMLInputElement ? el.checked : false);
      if (state.integrations) state.integrations = state.integrations.map((i) => (i.id === id ? res.integration : i));
      render();
      showToast("Сохранено");
    } catch (error) {
      await handleError(error);
    }
    return;
  }
  const numberKey = el.dataset.assistantNumber;
  if (numberKey) {
    const value = Number(el.value);
    if (Number.isFinite(value)) await patchAssistant({ [numberKey]: value });
    return;
  }
}

document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (target.classList.contains("sheet-backdrop")) {
    closeDialog();
    return;
  }
  const el = target.closest<HTMLElement>("[data-action]");
  if (!el) return;
  if (el.hasAttribute("disabled")) return;
  const action = el.dataset.action;
  if (!action) return;
  if (action === "confirm-learning-auto") {
    // handled in click because it uses data-action from dialog
    closeDialog();
    void patchAssistant({ learningAuto: true });
    return;
  }
  void handleAction(action, el);
});

document.addEventListener("change", (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (target instanceof HTMLInputElement && target.dataset.simFlag) {
    const flag = target.dataset.simFlag as keyof typeof state.simFlags;
    if (flag in state.simFlags) state.simFlags[flag] = target.checked;
    return;
  }
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) {
    void handleChange(target);
  }
});

document.addEventListener("input", (event) => {
  const target = event.target as HTMLElement | null;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
  const input = target.dataset.input;
  if (input === "chat-search") {
    state.chatSearch = target.value;
    const value = target.value;
    render();
    const again = document.getElementById("chat-search") as HTMLInputElement | null;
    if (again) {
      again.focus();
      again.setSelectionRange(value.length, value.length);
    }
  } else if (input === "sim-text") {
    state.simText = target.value;
  } else if (input === "custom-rule") {
    state.customRuleText = target.value;
  } else if (input === "widget-title") {
    state.widgetTitle = target.value;
  }
});

tg?.BackButton?.onClick?.(() => goBack());
window.addEventListener("hashchange", () => {
  const target = detectWidgetTarget();
  if (target) {
    state.widgetMode = true;
    state.widgetId = target.widgetId;
    state.widgetLaunchToken = target.token ?? "";
    state.widget = null;
    state.widgetError = null;
    void bootWidget();
    return;
  }
  if (state.widgetMode) {
    state.widgetMode = false;
    state.widgetId = null;
    state.widget = null;
    state.error = null;
    void bootAuth();
    return;
  }
  applyRoute();
});

// Expose for local debugging only (no secrets).
if (typeof window !== "undefined") {
  (window as unknown as { __grihaMini?: unknown }).__grihaMini = { state, api, go };
}

void bootAuth();
