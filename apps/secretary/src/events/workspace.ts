/** Chat, auth, voice, tasks, memory, providers and settings action handlers. */
import { state } from "../state.js";
import { draftKey, readDraft, removeDraft } from "../pwa/drafts.js";
import { clearLoginTokenHref } from "../lib/login-link.js";
import type { Conversation, DialogueMode, RoomItem, Screen } from "../types.js";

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
    case "task-done": {
      await apiFetch(`/tasks/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
      await loadTasks();
      render();
      return true;
    }
    case "task-delete": {
      await apiFetch(`/tasks/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      await loadTasks();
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
      await loadTasks();
      render();
      return true;
    }
    case "reminder-delete": {
      await apiFetch(`/reminders/${encodeURIComponent(el.dataset.id ?? "")}`, { method: "DELETE" });
      await loadTasks();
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
    default:
      return false;
  }
}
