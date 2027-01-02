/** Chat, auth, voice, tasks, memory, providers and settings action handlers. */
import { state } from "../state.js";
import { draftKey, readDraft, removeDraft } from "../pwa/drafts.js";
import { clearLoginTokenHref } from "../lib/login-link.js";
import type { Conversation, DialogueMode, RoomItem, Screen } from "../types.js";
import { localDateString, shiftCalendarDate } from "../screens/calendar.js";

export interface WorkspaceActionContext {
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
  render: () => void;
  toast: (text: string, kind?: "ok" | "error") => void;
  readValue: (id: string) => string;
  openScreen: (screen: Screen) => Promise<void>;
  openRoom: (id: string) => Promise<void>;
  activeConversation: () => Conversation | undefined;
  setComposerText: (text: string) => void;
  focusComposer: () => void;
  scrollThreadToBottom: (smooth?: boolean) => void;
  boot: () => Promise<void>;
  loadCurrent: () => Promise<void>;
  kickDevWorker: () => Promise<void>;
  subscribeTurn: (turnId: string) => void;
  sendMessage: () => Promise<unknown>;
  cancelTurn: () => Promise<void>;
  toggleVoice: () => void;
  toggleContinuousVoice: () => void;
  toggleLiveVoice: () => void;
  speak: (text: string) => void;
  loadTasks: () => Promise<void>;
  loadCalendar: () => Promise<void>;
  createTask: () => Promise<void>;
  createReminder: () => Promise<void>;
  loadMemory: () => Promise<void>;
  addMemory: () => Promise<void>;
  createProvider: () => Promise<void>;
  loadProviders: () => Promise<void>;
  loadWidgets: () => Promise<void>;
  enablePush: () => Promise<void>;
  disablePush: () => Promise<void>;
  testPush: () => Promise<void>;
}

export async function handleWorkspaceAction(action: string, el: HTMLElement, ctx: WorkspaceActionContext): Promise<boolean> {
  const {
    apiFetch,
    render,
    toast,
    readValue,
    openScreen,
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
    loadCalendar,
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
  } = ctx;
  switch (action) {
    case "open-working-chat": {
      const id = el.dataset.id;
      if (!id) return true;
      state.chatReturnScreen = "traces";
      const room = await apiFetch<{ room: RoomItem }>(`/rooms/${encodeURIComponent(id)}`).catch(() => null);
      if (room) {
        await openRoom(id);
      } else {
        state.activeRoomId = null;
        state.activeRoom = null;
        state.roomThread = null;
        state.replyTo = null;
        state.pendingAttachments = [];
        state.slashHelp = false;
        state.conversationId = id;
        state.composerText = readDraft(draftKey(id, null));
        await openScreen("chat");
      }
      return true;
    }
    case "turn-feedback": {
      const turnId = el.dataset.turnId ?? "";
      const ratingRaw = Number(el.dataset.rating);
      const rating = ratingRaw === 1 ? 1 : ratingRaw === -1 ? -1 : 0;
      if (!turnId) return true;
      const nextRating = state.turnFeedback[turnId] === rating ? 0 : rating;
      await apiFetch(`/chat/turns/${encodeURIComponent(turnId)}/feedback`, {
        method: "POST",
        body: JSON.stringify({ rating: nextRating }),
      });
      state.turnFeedback[turnId] = nextRating;
      render();
      toast(nextRating === 1 ? "Спасибо за оценку" : nextRating === -1 ? "Спасибо, разберёмся" : "Оценка снята");
      return true;
    }
    case "retry": {
      state.error = null;
      await loadCurrent();
      render();
      return true;
    }
    case "pair-claim": {
      const code = readValue("pair-code");
      if (!code) return true;
      await apiFetch("/auth/pair/claim", { method: "POST", body: JSON.stringify({ code }) });
      await boot();
      return true;
    }
    case "dev-login": {
      await apiFetch("/auth/dev-login", { method: "POST", body: "{}" });
      await boot();
      return true;
    }
    case "pair-request": {
      const res = await apiFetch<{ code: string }>("/auth/pair/request", { method: "POST", body: "{}" });
      state.devPairCode = res.code;
      render();
      return true;
    }
    case "cycle-dialogue-mode": {
      const next: DialogueMode = state.dialogueMode === "auto" ? "chat" : state.dialogueMode === "chat" ? "agent" : "auto";
      state.dialogueMode = next;
      localStorage.setItem("griha_dialogue_mode", next);
      render();
      toast(next === "chat" ? "Режим: Диалог — короткие ответы, голос" : next === "agent" ? "Режим: Секретарь — инструменты" : "Режим: Авто — по запросу");
      return true;
    }
    case "send-message": {
      await sendMessage();
      return true;
    }
    case "cancel-turn": {
      await cancelTurn();
      return true;
    }
    case "open-search": {
      await openScreen("search");
      return true;
    }
    case "chat-menu": {
      state.chatMenuOpen = !state.chatMenuOpen;
      render();
      return true;
    }
    case "rename-chat": {
      if (!state.conversationId) return true;
      const title = window.prompt("Название чата", activeConversation()?.title ?? "");
      if (!title || !title.trim()) return true;
      const res = await apiFetch<{ conversation: Conversation }>(`/chat/${encodeURIComponent(state.conversationId)}/settings`, { method: "PATCH", body: JSON.stringify({ title: title.trim().slice(0, 120) }) });
      const idx = state.conversations.findIndex((item) => item.id === res.conversation.id);
      if (idx >= 0) state.conversations[idx] = res.conversation;
      state.chatMenuOpen = false;
      render();
      toast("Чат переименован");
      return true;
    }
    case "toggle-pin-chat": {
      if (!state.conversationId) return true;
      const current = activeConversation();
      const res = await apiFetch<{ conversation: Conversation }>(`/chat/${encodeURIComponent(state.conversationId)}/settings`, { method: "PATCH", body: JSON.stringify({ pinned: !current?.pinned }) });
      const idx = state.conversations.findIndex((item) => item.id === res.conversation.id);
      if (idx >= 0) state.conversations[idx] = res.conversation;
      state.conversations.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      state.chatMenuOpen = false;
      render();
      toast(res.conversation.pinned ? "Чат закреплён" : "Чат откреплён");
      return true;
    }
    case "archive-chat": {
      if (!state.conversationId) return true;
      if (!window.confirm("Архивировать этот чат?")) return true;
      const id = state.conversationId;
      await apiFetch(`/chat/${encodeURIComponent(id)}`, { method: "DELETE" });
      removeDraft(draftKey(id, null));
      removeDraft(draftKey(id, id));
      state.conversations = state.conversations.filter((item) => item.id !== id);
      state.conversationId = state.conversations[0]?.id ?? null;
      state.messages = [];
      state.pendingAttachments = [];
      state.replyTo = null;
      state.roomThread = null;
      state.composerText = readDraft(draftKey(state.conversationId, null));
      state.chatMenuOpen = false;
      render();
      toast("Чат архивирован");
      return true;
    }
    case "slash-help": {
      state.slashHelp = !state.slashHelp;
      render();
      return true;
    }
    case "slash-insert": {
      setComposerText(el.dataset.text ?? "/");
      state.slashHelp = false;
      render();
      focusComposer();
      return true;
    }
    case "regenerate": {
      const messageId = el.dataset.id ?? "";
      if (!state.conversationId || !messageId) return true;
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
      return true;
    }
    case "claim-invite": {
      const codeInput = document.getElementById("invite-code") as HTMLInputElement | null;
      const nameInput = document.getElementById("invite-name") as HTMLInputElement | null;
      const code = (codeInput?.value.trim() || state.inviteCode).trim();
      const displayName = nameInput?.value.trim() ?? "";
      if (!code) {
        state.error = "Укажите код приглашения";
        render();
        return true;
      }
      if (!displayName) {
        state.error = "Укажите, как к вам обращаться";
        render();
        nameInput?.focus();
        return true;
      }
      state.error = null;
      await apiFetch("/auth/invite/claim", { method: "POST", body: JSON.stringify({ code, displayName }) });
      state.inviteCode = "";
      history.replaceState(null, "", clearLoginTokenHref("invite", location.href));
      await boot();
      return true;
    }
    case "toggle-voice": {
      toggleVoice();
      return true;
    }
    case "toggle-continuous": {
      toggleContinuousVoice();
      return true;
    }
    case "toggle-live": {
      toggleLiveVoice();
      return true;
    }
    case "clear-microphone-error": {
      state.microphoneError = null;
      render();
      return true;
    }
    case "speak": {
      const idx = Number(el.dataset.index ?? "-1");
      const msg = state.messages[idx];
      if (msg) speak(msg.content);
      return true;
    }
    case "tasks-filter": {
      state.tasksFilter = el.dataset.filter ?? "all";
      render();
      return true;
    }
    case "task-accept": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      try {
        await apiFetch(`/tasks/${encodeURIComponent(id)}/accept`, { method: "POST", body: "{}" });
        await Promise.all([loadTasks(), loadCalendar()]);
        render();
        toast("Поручение принято");
      } catch (error) { toast(error instanceof Error ? error.message : "Не удалось принять поручение", "error"); }
      return true;
    }
    case "task-decline": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      const reason = typeof window !== "undefined" && typeof window.prompt === "function" ? window.prompt("Причина отказа") ?? "" : "";
      try {
        await apiFetch(`/tasks/${encodeURIComponent(id)}/decline`, { method: "POST", body: JSON.stringify({ reason }) });
        await Promise.all([loadTasks(), loadCalendar()]);
        render();
        toast("Поручение отклонено");
      } catch (error) { toast(error instanceof Error ? error.message : "Не удалось отклонить поручение", "error"); }
      return true;
    }
    case "task-reopen": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      try {
        await apiFetch(`/tasks/${encodeURIComponent(id)}/reopen`, { method: "POST", body: "{}" });
        await Promise.all([loadTasks(), loadCalendar()]);
        render();
        toast("Задача возвращена");
      } catch (error) { toast(error instanceof Error ? error.message : "Не удалось вернуть задачу", "error"); }
      return true;
    }
    case "reminder-done": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      try {
        await apiFetch(`/reminders/${encodeURIComponent(id)}/done`, { method: "POST", body: "{}" });
        await Promise.all([loadTasks(), loadCalendar()]);
        render();
      } catch (error) { toast(error instanceof Error ? error.message : "Не удалось закрыть напоминание", "error"); }
      return true;
    }
    case "calendar-view": {
      const next = el.dataset.view;
      if (next === "week" || next === "day" || next === "month") {
        state.calendarView = next;
        await loadCalendar();
        render();
      }
      return true;
    }
    case "calendar-prev":
    case "calendar-next": {
      state.calendarDate = shiftCalendarDate(state.calendarView, state.calendarDate, action === "calendar-prev" ? -1 : 1);
      state.calendarSelected = null;
      await loadCalendar();
      render();
      return true;
    }
    case "calendar-today": {
      state.calendarDate = localDateString();
      state.calendarSelected = null;
      await loadCalendar();
      render();
      return true;
    }
    case "calendar-day": {
      const date = el.dataset.date;
      if (date) {
        state.calendarDate = date;
        state.calendarSelected = null;
        await loadCalendar();
        render();
      }
      return true;
    }
    case "calendar-item-open": {
      const kind = el.dataset.kind;
      const id = el.dataset.id;
      if (id && (kind === "meeting" || kind === "task" || kind === "reminder")) {
        state.calendarSelected = { kind, id };
        render();
      }
      return true;
    }
    case "calendar-open-add": {
      const details = document.querySelector<HTMLDetailsElement>(".cal-add, .calendar-add");
      if (details) details.open = true;
      return true;
    }
    case "calendar-close-add": {
      const details = document.querySelector<HTMLDetailsElement>(".cal-add, .calendar-add");
      if (details) details.open = false;
      return true;
    }
    case "calendar-reload": {
      await loadCalendar();
      render();
      return true;
    }
    case "calendar-reschedule": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      const raw = typeof window !== "undefined" && typeof window.prompt === "function" ? window.prompt("Новый срок (ГГГГ-ММ-ДД ЧЧ:ММ)", "") : null;
      if (!raw) return true;
      const parsed = new Date(raw.replace(" ", "T"));
      if (!Number.isFinite(parsed.getTime())) { toast("Неверная дата", "error"); return true; }
      try {
        await apiFetch(`/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ dueAt: parsed.toISOString() }) });
        await Promise.all([loadTasks(), loadCalendar()]);
        render();
        toast("Срок перенесён");
      } catch (error) { toast(error instanceof Error ? error.message : "Не удалось перенести", "error"); }
      return true;
    }
    case "calendar-event-cancel": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      try {
        await apiFetch(`/events/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
        await loadCalendar();
        render();
        toast("Событие отменено");
      } catch (error) { toast(error instanceof Error ? error.message : "Не удалось отменить событие", "error"); }
      return true;
    }
    case "calendar-open-chat": {
      await openScreen("chat");
      return true;
    }
    case "task-done": {
      await apiFetch(`/tasks/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
      await Promise.all([loadTasks(), ...(state.screen === "calendar" ? [loadCalendar()] : [])]);
      render();
      return true;
    }
    case "task-delete": {
      await apiFetch(`/tasks/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      await Promise.all([loadTasks(), ...(state.screen === "calendar" ? [loadCalendar()] : [])]);
      render();
      return true;
    }
    case "create-task": {
      await createTask();
      return true;
    }
    case "create-reminder": {
      await createReminder();
      return true;
    }
    case "reminder-snooze": {
      await apiFetch(`/reminders/${encodeURIComponent(el.dataset.id ?? "")}/snooze`, { method: "POST", body: JSON.stringify({ minutes: 15 }) });
      await Promise.all([loadTasks(), ...(state.screen === "calendar" ? [loadCalendar()] : [])]);
      render();
      return true;
    }
    case "reminder-delete": {
      await apiFetch(`/reminders/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      await Promise.all([loadTasks(), ...(state.screen === "calendar" ? [loadCalendar()] : [])]);
      render();
      return true;
    }
    case "memory-add": {
      await addMemory();
      return true;
    }
    case "memory-source": {
      const id = el.dataset.id ?? "";
      const res = await apiFetch<{
        ok: boolean;
        source: { conversationId: string; messageId?: string; title?: string; channel?: string } | null;
      }>(`/memory/${encodeURIComponent(id)}/source`);
      if (!res.source) {
        toast("Исходное сообщение недоступно", "error");
        return true;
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
      return true;
    }
    case "memory-delete": {
      await apiFetch(`/memory/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      await loadMemory();
      render();
      return true;
    }
    case "memory-search": {
      state.memoryQuery = readValue("memory-query");
      await loadMemory();
      render();
      return true;
    }
    case "memory-promote": {
      const id = el.dataset.id ?? "";
      try {
        await apiFetch(`/memory/${encodeURIComponent(id)}/promote`, { method: "POST" });
        toast("Запись проверена");
        await loadMemory();
        render();
      } catch (error) {
        toast(error instanceof Error ? error.message : "Не удалось подтвердить запись", "error");
      }
      return true;
    }
    case "memory-history": {
      const id = el.dataset.id ?? "";
      try {
        const res = await apiFetch<{ ok: boolean; revisions: Array<{ version: number; text: string; kind: string; status: string; trust?: string; createdAt: string }> }>(
          `/memory/${encodeURIComponent(id)}/revisions`,
        );
        document.getElementById("memory-history-panel")?.remove();
        const panel = document.createElement("div");
        panel.id = "memory-history-panel";
        panel.className = "card";
        panel.style.marginTop = "12px";
        const title = document.createElement("div");
        title.className = "row between";
        const heading = document.createElement("b");
        heading.textContent = "История версий";
        const close = document.createElement("button");
        close.className = "btn small sec";
        close.dataset.action = "memory-history-close";
        close.textContent = "Закрыть";
        title.append(heading, close);
        panel.append(title);
        if (res.revisions.length === 0) {
          const empty = document.createElement("div");
          empty.className = "tiny";
          empty.textContent = "Версий пока нет";
          panel.append(empty);
        }
        for (const rev of res.revisions) {
          const row = document.createElement("div");
          row.className = "provider-item";
          const meta = document.createElement("div");
          meta.className = "tiny";
          meta.textContent = `Версия ${rev.version} · ${rev.kind} · ${rev.status}${rev.trust ? ` · ${rev.trust}` : ""} · ${rev.createdAt}`;
          const text = document.createElement("div");
          text.textContent = rev.text;
          const restore = document.createElement("button");
          restore.className = "btn small sec";
          restore.dataset.action = "memory-restore";
          restore.dataset.id = id;
          restore.dataset.version = String(rev.version);
          restore.textContent = "Откатить к этой версии";
          row.append(meta, text, restore);
          panel.append(row);
        }
        el.closest(".card")?.append(panel);
      } catch (error) {
        toast(error instanceof Error ? error.message : "Не удалось загрузить историю", "error");
      }
      return true;
    }
    case "memory-restore": {
      const id = el.dataset.id ?? "";
      const version = el.dataset.version ?? "";
      try {
        await apiFetch(`/memory/${encodeURIComponent(id)}/revisions/${encodeURIComponent(version)}/restore`, { method: "POST" });
        toast("Версия восстановлена");
        document.getElementById("memory-history-panel")?.remove();
        await loadMemory();
        render();
      } catch (error) {
        toast(error instanceof Error ? error.message : "Не удалось восстановить версию", "error");
      }
      return true;
    }
    case "memory-history-close": {
      document.getElementById("memory-history-panel")?.remove();
      return true;
    }
    case "provider-create": {
      await createProvider();
      return true;
    }
    case "provider-test": {
      const id = el.dataset.id ?? "";
      const res = await apiFetch<{ ok: boolean; message?: string }>(`/providers/${encodeURIComponent(id)}/test`, { method: "POST" });
      toast(res.ok ? "Подключение работает" : `Ошибка: ${res.message ?? "test_failed"}`, res.ok ? "ok" : "error");
      return true;
    }
    case "provider-activate": {
      await apiFetch(`/providers/${encodeURIComponent(el.dataset.id ?? "")}/activate`, { method: "POST" });
      await loadProviders();
      render();
      return true;
    }
    case "provider-delete": {
      await apiFetch(`/providers/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      await loadProviders();
      render();
      return true;
    }
    case "widget-create": {
      const title = readValue("widget-title");
      if (!title) return true;
      await apiFetch("/widgets", { method: "POST", body: JSON.stringify({ title }) });
      await loadWidgets();
      render();
      toast("Виджет создан");
      return true;
    }
    case "push-enable": {
      await enablePush();
      return true;
    }
    case "push-disable": {
      await disablePush();
      return true;
    }
    case "push-test": {
      await testPush();
      return true;
    }
    case "logout": {
      await apiFetch("/auth/logout", { method: "POST", body: "{}" });
      state.me = null;
      render();
      return true;
    }
    case "open-intents": {
      if (!state.conversationId) return true;
      state.intentsOpen = true;
      state.chatMenuOpen = false;
      state.intentsLoading = true;
      render();
      try {
        const res = await apiFetch<{ intents: typeof state.intents }>(`/chat/${encodeURIComponent(state.conversationId)}/intents`);
        state.intents = res.intents;
      } finally {
        state.intentsLoading = false;
        render();
      }
      return true;
    }
    case "close-intents": {
      state.intentsOpen = false;
      render();
      return true;
    }
    case "intent-create": {
      if (!state.conversationId) return true;
      const triggerKeyword = readValue("intent-trigger").trim();
      const actionText = readValue("intent-action").trim();
      const ttlRaw = Number(readValue("intent-ttl"));
      if (!triggerKeyword || !actionText) {
        toast("Заполните ключевое слово и напоминание", "error");
        return true;
      }
      const ttlHours = Number.isFinite(ttlRaw) && ttlRaw >= 1 && ttlRaw <= 720 ? Math.floor(ttlRaw) : undefined;
      await apiFetch(`/chat/${encodeURIComponent(state.conversationId)}/intents`, {
        method: "POST",
        body: JSON.stringify({ triggerKeyword, actionText, ...(ttlHours ? { ttlHours } : {}) }),
      });
      const res = await apiFetch<{ intents: typeof state.intents }>(`/chat/${encodeURIComponent(state.conversationId)}/intents`);
      state.intents = res.intents;
      toast("Напоминание по событию создано");
      render();
      return true;
    }
    case "intent-cancel": {
      if (!state.conversationId) return true;
      const intentId = el.dataset.id ?? "";
      if (!intentId) return true;
      await apiFetch(`/chat/${encodeURIComponent(state.conversationId)}/intents/${encodeURIComponent(intentId)}`, { method: "DELETE" });
      const res = await apiFetch<{ intents: typeof state.intents }>(`/chat/${encodeURIComponent(state.conversationId)}/intents`);
      state.intents = res.intents;
      toast("Напоминание отменено");
      render();
      return true;
    }
    case "open-chat-bulk": {
      state.chatBulkOpen = true;
      state.chatBulkSelection = [];
      state.chatMenuOpen = false;
      render();
      return true;
    }
    case "close-chat-bulk": {
      state.chatBulkOpen = false;
      render();
      return true;
    }
    case "bulk-select-stale": {
      const res = await apiFetch<{ stale: Array<{ id: string }> }>("/chat/bulk/stale?days=7");
      state.chatBulkSelection = res.stale.map((item) => item.id);
      if (!state.chatBulkSelection.length) toast("Неактивных чатов старше 7 дней нет");
      render();
      return true;
    }
    case "bulk-clear": {
      state.chatBulkSelection = [];
      render();
      return true;
    }
    case "bulk-apply": {
      const mode = el.dataset.mode === "delete" ? "delete" : "archive";
      const ids = [...state.chatBulkSelection];
      if (!ids.length) return true;
      const res = await apiFetch<{ ok: boolean; updated: number }>("/chat/bulk", {
        method: "POST",
        body: JSON.stringify({ ids, action: mode }),
      });
      state.chatBulkUndo = { ids, action: mode === "delete" ? "restore" : "unarchive", expiresAt: Date.now() + 8000 };
      state.chatBulkSelection = [];
      state.chatBulkOpen = false;
      await loadCurrent();
      render();
      toast(`Обновлено чатов: ${res.updated}. Отмена доступна 8 сек`);
      const undoExpiresAt = state.chatBulkUndo?.expiresAt ?? 0;
      window.setTimeout(() => {
        if (state.chatBulkUndo && state.chatBulkUndo.expiresAt === undoExpiresAt && state.chatBulkUndo.expiresAt <= Date.now()) {
          state.chatBulkUndo = null;
          render();
        }
      }, 8300);
      return true;
    }
    case "bulk-undo": {
      const undo = state.chatBulkUndo;
      if (!undo || undo.expiresAt <= Date.now()) {
        state.chatBulkUndo = null;
        render();
        toast("Время отмены истекло", "error");
        return true;
      }
      await apiFetch("/chat/bulk", { method: "POST", body: JSON.stringify({ ids: undo.ids, action: undo.action }) });
      state.chatBulkUndo = null;
      await loadCurrent();
      render();
      toast("Действие отменено");
      return true;
    }
    case "queue-send-now": {
      if (!state.turnId) return true;
      const res = await apiFetch<{ ok: boolean; applied?: boolean; appliedCount?: number }>(`/chat/turns/${encodeURIComponent(state.turnId)}/send-now`, { method: "POST", body: "{}" });
      toast(res.applied ? "Сообщение применено сейчас" : "Ожидающих сообщений нет");
      render();
      return true;
    }
    case "program-create": {
      const name = readValue("program-name").trim();
      const scope = readValue("program-scope").trim();
      if (!name || !scope) {
        toast("Заполните название и область полномочий", "error");
        return true;
      }
      const splitList = (value: string): string[] => value.split(",").map((item) => item.trim()).filter(Boolean);
      const triggers = splitList(readValue("program-triggers"));
      const approvalGates = splitList(readValue("program-gates"));
      const escalationRules = readValue("program-escalation").trim();
      await apiFetch("/standing-orders", {
        method: "POST",
        body: JSON.stringify({ name, scope, triggers, approvalGates, ...(escalationRules ? { escalationRules } : {}) }),
      });
      const res = await apiFetch<{ orders: typeof state.programsOrders }>("/standing-orders");
      state.programsOrders = res.orders;
      toast("Программа добавлена");
      render();
      return true;
    }
    case "program-toggle": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      await apiFetch(`/standing-orders/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: el.dataset.enabled === "1" }),
      });
      const res = await apiFetch<{ orders: typeof state.programsOrders }>("/standing-orders");
      state.programsOrders = res.orders;
      render();
      return true;
    }
    case "program-delete": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      await apiFetch(`/standing-orders/${encodeURIComponent(id)}`, { method: "DELETE" });
      const res = await apiFetch<{ orders: typeof state.programsOrders }>("/standing-orders");
      state.programsOrders = res.orders;
      toast("Программа удалена");
      render();
      return true;
    }
    default:
      return false;
  }
}
