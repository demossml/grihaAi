/** Room, thread and chat toolbar action handlers. */
import { state } from "../state.js";
import { draftKey, readDraft } from "../pwa/drafts.js";
import type { Conversation, RoomInviteItem, RoomMemberItem, RoomTelegramBindingItem, RoomTelegramState, Screen, SpaceMemberItem } from "../types.js";
import { shareOutbound } from "../pwa/share.js";

export interface RoomsActionContext {
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
  render: () => void;
  toast: (text: string, kind?: "ok" | "error") => void;
  readValue: (id: string) => string;
  handleError: (error: unknown) => void;
  openScreen: (screen: Screen) => Promise<void>;
  openRoom: (id: string) => Promise<void>;
  loadOlderRoomMessages: () => Promise<void>;
  createRoom: (input: { title: string; icon?: string; description?: string; visibility?: string; postingMode?: string; aiMode?: string }) => Promise<void>;
  openDirectRoom: (userId: string) => Promise<void>;
  createSpace: (input: { name: string; kind: string; icon?: string; withDefaultRooms?: boolean }) => Promise<void>;
  loadRooms: () => Promise<void>;
  loadRoomThread: (rootId: string) => Promise<void>;
  loadMessages: () => Promise<void>;
  loadActiveRoom: () => Promise<void>;
  activeConversation: () => Conversation | undefined;
  focusComposer: () => void;
  scrollThreadToBottom: (smooth?: boolean) => void;
  updateThreadScrollButton: () => void;
  setComposerText: (text: string) => void;
  newChat: () => void;
}

export async function handleRoomsAction(action: string, el: HTMLElement, ctx: RoomsActionContext): Promise<boolean> {
  const {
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
  } = ctx;
  const isAdmin = state.me?.user.role === "owner" || state.me?.user.role === "admin";
  switch (action) {
    case "chat-back": {
      if (state.activeRoomId) {
        const leavingRoomId = state.activeRoomId;
        state.activeRoomId = null;
        state.activeRoom = null;
        state.roomAccess = null;
        state.roomMessages = [];
        state.roomMembers = [];
        state.roomThread = null;
        state.roomHasMore = false;
        state.roomBefore = null;
        state.roomTelegram = null;
        state.roomInvites = [];
        state.roomAgentOpen = false;
        state.roomAgentLoading = false;
        state.roomAgentCanEdit = false;
        state.roomAgentInstructions = "";
        state.roomAgentExamples = [];
        state.roomAgentUpdatedAt = null;
        state.messages = [];
        state.turnId = null;
        state.sending = false;
        state.streamingText = "";
        state.activity = null;
        if (state.conversationId === leavingRoomId) state.conversationId = null;
        state.pendingAttachments = [];
        state.replyTo = null;
        state.slashHelp = false;
        state.conversationEvents?.close();
        state.conversationEvents = null;
        await openScreen("rooms");
        return true;
      }
      if (activeConversation()?.roomKey) {
        state.pendingAttachments = [];
        state.replyTo = null;
        state.slashHelp = false;
        await openScreen("rooms");
        return true;
      }
      state.pendingAttachments = [];
      state.replyTo = null;
      state.slashHelp = false;
      await openScreen(state.chatReturnScreen || "more");
      return true;
    }
    case "open-room": {
      const id = el.dataset.id;
      if (!id) return true;
      state.chatReturnScreen = "rooms";
      await openRoom(id);
      return true;
    }
    case "load-older-room": {
      await loadOlderRoomMessages();
      return true;
    }
    case "open-create-room": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      state.createRoomOpen = true;
      if (!state.activeSpaceId) state.createRoomMode = "space";
      state.chatMenuOpen = false;
      state.roomPanel = null;
      render();
      return true;
    }
    case "close-create-room": {
      state.createRoomOpen = false;
      render();
      return true;
    }
    case "set-create-room-mode": {
      const mode = el.dataset.mode === "direct" ? "direct" : el.dataset.mode === "space" ? "space" : "group";
      state.createRoomMode = mode;
      render();
      return true;
    }
    case "create-room": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      const title = readValue("room-title").trim();
      if (!title) {
        toast("Укажите название комнаты", "error");
        return true;
      }
      if (!state.activeSpaceId) {
        toast("Сначала создайте пространство", "error");
        return true;
      }
      const icon = readValue("room-icon").trim() || "💬";
      const description = readValue("room-description").trim();
      const visibility = (document.getElementById("room-visibility") as HTMLSelectElement | null)?.value || "members";
      const postingMode = (document.getElementById("room-posting") as HTMLSelectElement | null)?.value || "all_members";
      const aiMode = (document.getElementById("room-ai") as HTMLSelectElement | null)?.value || "mention_only";
      await createRoom({ title, icon, ...(description ? { description } : {}), visibility, postingMode, aiMode });
      state.createRoomOpen = false;
      toast("Комната создана");
      return true;
    }
    case "create-direct": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      const userId = (document.getElementById("direct-user") as HTMLSelectElement | null)?.value ?? "";
      if (!userId) return true;
      await openDirectRoom(userId);
      state.createRoomOpen = false;
      return true;
    }
    case "create-space": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      const name = readValue("space-name").trim();
      if (!name) {
        toast("Укажите название пространства", "error");
        return true;
      }
      const icon = readValue("space-icon").trim() || "🏠";
      const kind = (document.getElementById("space-kind") as HTMLSelectElement | null)?.value || "other";
      await createSpace({ name, kind, icon, withDefaultRooms: false });
      state.createRoomOpen = false;
      state.createRoomMode = "group";
      render();
      toast("Пространство создано");
      return true;
    }
    case "room-members": {
      if (!state.activeRoomId) return true;
      if (state.roomPanel === "members") {
        state.roomPanel = null;
        render();
        return true;
      }
      const activeSpaceId = state.activeRoom?.spaceId;
      const [membersRes, spaceRes] = await Promise.all([
        apiFetch<{ members: RoomMemberItem[] }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/members`),
        isAdmin && activeSpaceId
          ? apiFetch<{ members: SpaceMemberItem[] }>(`/spaces/${encodeURIComponent(activeSpaceId)}/members`).catch(() => null)
          : Promise.resolve(null),
      ]);
      state.roomMembers = membersRes.members;
      state.spaceMembers = spaceRes ? spaceRes.members : [];
      state.roomPanel = "members";
      render();
      return true;
    }
    case "room-invite": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      if (!state.activeRoomId) return true;
      if (state.roomPanel === "invite") {
        state.roomPanel = null;
        render();
        return true;
      }
      const invitesRes = await apiFetch<{ invites: RoomInviteItem[] }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/invites`);
      state.roomInvites = invitesRes.invites;
      state.roomPanel = "invite";
      render();
      return true;
    }
    case "room-telegram": {
      if (!state.activeRoomId) return true;
      if (state.roomPanel === "telegram") {
        state.roomPanel = null;
        render();
        return true;
      }
      const telegramRes = await apiFetch<RoomTelegramState>(`/rooms/${encodeURIComponent(state.activeRoomId)}/telegram`);
      state.roomTelegram = telegramRes;
      state.roomPanel = "telegram";
      render();
      return true;
    }
    case "room-telegram-save": {
      if (!state.activeRoomId) return true;
      const chatId = readValue("room-telegram-chat").trim();
      const mode = (document.getElementById("room-telegram-mode") as HTMLSelectElement | null)?.value ?? "inbound";
      if (!chatId) {
        toast("Укажите Telegram chat", "error");
        return true;
      }
      const res = await apiFetch<{ binding: RoomTelegramBindingItem }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/telegram`, {
        method: "PATCH",
        body: JSON.stringify({ chatId, mode }),
      });
      state.roomTelegram = { enabled: true, binding: res.binding };
      render();
      toast("Telegram-чат привязан");
      return true;
    }
    case "room-telegram-unbind": {
      if (!state.activeRoomId) return true;
      await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/telegram`, { method: "DELETE" });
      state.roomTelegram = { enabled: true, binding: null };
      render();
      toast("Telegram-чат отвязан");
      return true;
    }
    case "room-panel-close": {
      state.roomPanel = null;
      render();
      return true;
    }
    case "room-agent": {
      if (!state.activeRoomId) return true;
      if (state.roomAgentOpen) {
        state.roomAgentOpen = false;
        render();
        return true;
      }
      const roomId = state.activeRoomId;
      state.roomPanel = null;
      state.chatMenuOpen = false;
      state.roomAgentOpen = true;
      state.roomAgentLoading = true;
      state.roomAgentCanEdit = false;
      state.roomAgentInstructions = "";
      state.roomAgentExamples = [];
      state.roomAgentUpdatedAt = null;
      state.roomAgentPersonaName = "";
      state.roomAgentPersonaAvatar = "";
      state.roomAgentPersonaColor = "";
      state.roomAgentPersonaIcon = "";
      state.roomAgentPersonaPublic = false;
      render();
      try {
        const res = await apiFetch<{
          profile: { instructions: string; examples: Array<{ when: string; answer: string }>; updatedAt?: string; personaName?: string; personaAvatar?: string; personaColor?: string; personaIcon?: string; personaPublic?: boolean };
          canEdit: boolean;
        }>(`/rooms/${encodeURIComponent(roomId)}/agent-profile`);
        if (state.activeRoomId !== roomId) return true;
        state.roomAgentLoading = false;
        state.roomAgentCanEdit = res.canEdit === true;
        state.roomAgentInstructions = res.profile.instructions ?? "";
        state.roomAgentExamples = (res.profile.examples ?? []).map((example) => ({ when: example.when, answer: example.answer }));
        state.roomAgentUpdatedAt = res.profile.updatedAt || null;
        state.roomAgentPersonaName = res.profile.personaName ?? "";
        state.roomAgentPersonaAvatar = res.profile.personaAvatar ?? "";
        state.roomAgentPersonaColor = res.profile.personaColor ?? "";
        state.roomAgentPersonaIcon = res.profile.personaIcon ?? "";
        state.roomAgentPersonaPublic = res.profile.personaPublic === true;
        render();
      } catch (error) {
        state.roomAgentLoading = false;
        handleError(error);
        render();
      }
      return true;
    }
    case "close-room-agent": {
      state.roomAgentOpen = false;
      render();
      return true;
    }
    case "room-agent-add-example": {
      if (state.roomAgentExamples.length >= 5) {
        toast("Можно добавить не больше 5 примеров", "error");
        return true;
      }
      state.roomAgentExamples = [...state.roomAgentExamples, { when: "", answer: "" }];
      render();
      return true;
    }
    case "room-agent-remove-example": {
      const index = Number(el.dataset.index ?? "-1");
      if (!Number.isInteger(index) || index < 0) return true;
      state.roomAgentExamples = state.roomAgentExamples.filter((_, i) => i !== index);
      render();
      return true;
    }
    case "save-room-agent": {
      const roomId = state.activeRoomId;
      if (!roomId) return true;
      if (!state.roomAgentCanEdit) {
        toast("Менять правила могут владелец комнаты или администратор пространства", "error");
        return true;
      }
      const instructions = state.roomAgentInstructions.trim();
      const rawExamples = state.roomAgentExamples.map((example) => ({
        when: example.when.trim(),
        answer: example.answer.trim(),
      }));
      const examples = rawExamples.filter((example) => example.when.length > 0 || example.answer.length > 0);
      if (examples.some((example) => !example.when || !example.answer)) {
        toast("В каждом примере заполните и «Когда», и «Что сделать»", "error");
        return true;
      }
      try {
        const res = await apiFetch<{
          profile: { instructions: string; examples: Array<{ when: string; answer: string }>; updatedAt?: string; personaName?: string; personaAvatar?: string; personaColor?: string; personaIcon?: string; personaPublic?: boolean };
          canEdit: boolean;
        }>(`/rooms/${encodeURIComponent(roomId)}/agent-profile`, {
          method: "PUT",
          body: JSON.stringify({
            instructions,
            examples,
            ...(state.roomAgentPersonaName.trim() ? { personaName: state.roomAgentPersonaName.trim() } : {}),
            ...(state.roomAgentPersonaAvatar.trim() ? { personaAvatar: state.roomAgentPersonaAvatar.trim() } : {}),
            ...(state.roomAgentPersonaColor.trim() ? { personaColor: state.roomAgentPersonaColor.trim() } : {}),
            ...(state.roomAgentPersonaIcon.trim() ? { personaIcon: state.roomAgentPersonaIcon.trim() } : {}),
            personaPublic: state.roomAgentPersonaPublic,
          }),
        });
        if (state.activeRoomId !== roomId) return true;
        state.roomAgentCanEdit = res.canEdit === true;
        state.roomAgentInstructions = res.profile.instructions ?? "";
        state.roomAgentExamples = (res.profile.examples ?? []).map((example) => ({ when: example.when, answer: example.answer }));
        state.roomAgentUpdatedAt = res.profile.updatedAt || null;
        state.roomAgentPersonaName = res.profile.personaName ?? "";
        state.roomAgentPersonaAvatar = res.profile.personaAvatar ?? "";
        state.roomAgentPersonaColor = res.profile.personaColor ?? "";
        state.roomAgentPersonaIcon = res.profile.personaIcon ?? "";
        state.roomAgentPersonaPublic = res.profile.personaPublic === true;
        if (state.activeRoom) {
          state.activeRoom = { ...state.activeRoom, persona: (res.profile.personaName || res.profile.personaAvatar || res.profile.personaColor || res.profile.personaIcon) ? { ...(res.profile.personaName ? { name: res.profile.personaName } : {}), ...(res.profile.personaAvatar ? { avatar: res.profile.personaAvatar } : {}), ...(res.profile.personaColor ? { color: res.profile.personaColor } : {}), ...(res.profile.personaIcon ? { icon: res.profile.personaIcon } : {}) } : undefined };
        }
        state.roomAgentOpen = false;
        await loadRooms().catch(() => undefined);
        toast("Правила Гриши сохранены");
        render();
      } catch (error) {
        handleError(error);
      }
      return true;
    }
    case "room-member-add": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      if (!state.activeRoomId) return true;
      const userId = (document.getElementById("room-member-select") as HTMLSelectElement | null)?.value ?? "";
      const role = (document.getElementById("room-member-role") as HTMLSelectElement | null)?.value ?? "editor";
      if (!userId) return true;
      await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/members`, { method: "POST", body: JSON.stringify({ userId, role }) });
      const membersRes = await apiFetch<{ members: RoomMemberItem[] }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/members`);
      state.roomMembers = membersRes.members;
      render();
      toast("Участник добавлен");
      return true;
    }
    case "room-member-remove": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      if (!state.activeRoomId) return true;
      const userId = el.dataset.id ?? "";
      if (!userId) return true;
      await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
      state.roomMembers = state.roomMembers.filter((member) => member.userId !== userId);
      render();
      toast("Участник удалён");
      return true;
    }
    case "room-invite-create": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      if (!state.activeRoomId) return true;
      const role = (document.getElementById("room-invite-role") as HTMLSelectElement | null)?.value ?? "editor";
      const maxUses = Number((document.getElementById("room-invite-max") as HTMLInputElement | null)?.value ?? "1") || 1;
      const res = await apiFetch<{ invite: RoomInviteItem; url: string; token: string }>(`/rooms/${encodeURIComponent(state.activeRoomId)}/invites`, { method: "POST", body: JSON.stringify({ role, maxUses }) });
      state.roomInvites.unshift({ ...res.invite, url: res.url, token: res.token });
      state.shareInviteUrl = `${location.origin}${res.url}`;
      render();
      toast("Ссылка-приглашение создана");
      return true;
    }
    case "room-invite-revoke": {
      if (!isAdmin) {
        toast("Недоступно для вашей роли", "error");
        return true;
      }
      if (!state.activeRoomId) return true;
      const inviteId = el.dataset.id ?? "";
      if (!inviteId) return true;
      await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" });
      state.roomInvites = state.roomInvites.map((invite) => invite.id === inviteId ? { ...invite, revokedAt: new Date().toISOString() } : invite);
      render();
      return true;
    }
    case "open-thread": {
      const id = el.dataset.id;
      if (!id) return true;
      await loadRoomThread(id);
      const root = state.roomThread?.root;
      if (root) {
        state.replyTo = { id: root.id, preview: root.content.slice(0, 80) };
        render();
        focusComposer();
      }
      return true;
    }
    case "close-thread": {
      state.roomThread = null;
      if (state.replyTo) state.replyTo = null;
      render();
      return true;
    }
    case "scroll-bottom": {
      state.chatPinnedToBottom = true;
      scrollThreadToBottom(true);
      updateThreadScrollButton();
      return true;
    }
    case "suggest": {
      setComposerText(el.dataset.text ?? "");
      return true;
    }
    case "reply": {
      const idx = Number(el.dataset.index ?? "-1");
      const msg = state.messages[idx];
      if (!msg) return true;
      if (!activeConversation()?.roomKey && msg.role !== "user") return true;
      state.replyTo = { id: msg.id, preview: msg.content.slice(0, 80) };
      if (activeConversation()?.roomKey) {
        if (!state.roomThread || state.roomThread.rootId !== msg.id) {
          try { await loadRoomThread(msg.id); } catch { /* ignore */ }
        }
      }
      render();
      focusComposer();
      return true;
    }
    case "cancel-reply": {
      state.replyTo = null;
      render();
      focusComposer();
      return true;
    }
    case "open-image": {
      const url = el.dataset.src ?? "";
      if (!url.startsWith("/api/app/attachments/")) return true;
      state.imagePreview = { url, name: el.dataset.name || "Изображение" };
      render();
      return true;
    }
    case "close-image-lightbox": {
      state.imagePreview = null;
      render();
      return true;
    }
    case "open-pdf": {
      const id = el.dataset.id ?? "";
      if (!id) return true;
      let pages = Number(el.dataset.pages ?? "1") || 1;
      try {
        const info = await apiFetch<{ pages: number }>(`/attachments/${encodeURIComponent(id)}/pdf-info`);
        if (info.pages > 0) pages = info.pages;
      } catch {
        /* keep optimistic page count */
      }
      state.imagePreview = null;
      state.pdfPreview = { id, name: el.dataset.name || "Документ", pages, page: 1 };
      render();
      return true;
    }
    case "pdf-page": {
      if (!state.pdfPreview) return true;
      const delta = Number(el.dataset.delta ?? "0");
      const page = Math.min(state.pdfPreview.pages, Math.max(1, state.pdfPreview.page + delta));
      state.pdfPreview = { ...state.pdfPreview, page };
      render();
      return true;
    }
    case "close-pdf": {
      state.pdfPreview = null;
      render();
      return true;
    }
    case "select-message": {
      const messageId = el.dataset.id ?? "";
      if (!messageId) return true;
      state.selectedMessageId = state.selectedMessageId === messageId ? null : messageId;
      render();
      return true;
    }
    case "clear-selection": {
      state.selectedMessageId = null;
      render();
      return true;
    }
    case "delete-message": {
      const messageId = el.dataset.id ?? "";
      if (!messageId) return true;
      if (state.activeRoomId) {
        await apiFetch(`/rooms/${encodeURIComponent(state.activeRoomId)}/messages/${encodeURIComponent(messageId)}`, { method: "DELETE" });
        if (state.roomThread && state.roomThread.rootId === messageId) {
          state.roomThread = null;
          await loadActiveRoom();
        } else if (state.roomThread) {
          await loadRoomThread(state.roomThread.rootId);
        } else {
          await loadActiveRoom();
        }
      } else if (state.conversationId) {
        await apiFetch(`/chat/${encodeURIComponent(state.conversationId)}/messages/${encodeURIComponent(messageId)}`, { method: "DELETE" });
        await loadMessages();
      } else {
        return true;
      }
      state.selectedMessageId = null;
      render();
      toast("Сообщение удалено");
      return true;
    }
    case "copy": {
      const idx = Number(el.dataset.index ?? "-1");
      const msg = state.messages[idx];
      if (!msg) return true;
      try {
        await navigator.clipboard.writeText(msg.content);
        toast("Скопировано");
      } catch {
        toast("Не удалось скопировать", "error");
      }
      return true;
    }
    case "share-message": {
      const idx = Number(el.dataset.index ?? "-1");
      const msg = state.messages[idx];
      if (!msg) return true;
      const outcome = await shareOutbound({ title: "Гриша", text: msg.content });
      if (outcome === "shared") toast("Отправлено");
      else if (outcome === "copied") toast("Текст скопирован — можно вставить в чат");
      else if (outcome === "cancelled") toast("Отправка отменена");
      else toast("Не удалось поделиться", "error");
      return true;
    }
    case "attach": {
      const input = document.getElementById("attachment-input") as HTMLInputElement | null;
      input?.click();
      return true;
    }
    case "composer-tools": {
      const tools = document.querySelector<HTMLDetailsElement>(".composer-tools");
      if (tools) tools.open = !tools.open;
      return true;
    }
    case "remove-attachment": {
      const id = el.dataset.id ?? "";
      state.pendingAttachments = state.pendingAttachments.filter((item) => item.id !== id);
      render();
      return true;
    }
    case "new-chat": {
      newChat();
      return true;
    }
    case "new-shared-chat": {
      const res = await apiFetch<{ conversation: Conversation }>("/chat", { method: "POST", body: JSON.stringify({ title: "Общий чат", kind: "group", aiMode: "mention_only", proactiveReminders: true }) });
      state.conversations.unshift(res.conversation);
      state.conversationId = res.conversation.id;
      state.activeRoomId = null;
      state.activeRoom = null;
      state.roomThread = null;
      state.replyTo = null;
      state.pendingAttachments = [];
      state.slashHelp = false;
      state.composerText = readDraft(draftKey(state.conversationId, null));
      await openScreen("chat");
      return true;
    }
    case "new-temporary-chat": {
      const res = await apiFetch<{ conversation: Conversation }>("/chat/temporary", { method: "POST", body: "{}" });
      state.conversations.unshift(res.conversation);
      state.conversationId = res.conversation.id;
      state.activeRoomId = null;
      state.activeRoom = null;
      state.roomThread = null;
      state.replyTo = null;
      state.pendingAttachments = [];
      state.slashHelp = false;
      state.composerText = "";
      await openScreen("chat");
      toast("Чат не сохранит историю и не запишет память. Инструменты всё равно могут изменять файлы.");
      render();
      return true;
    }
    case "fork-message": {
      if (!state.conversationId) return true;
      const messageId = el.dataset.id ?? "";
      const res = await apiFetch<{ conversation: Conversation }>(`/chat/${encodeURIComponent(state.conversationId)}/fork`, {
        method: "POST",
        body: JSON.stringify(messageId ? { messageId } : {}),
      });
      state.conversations.unshift(res.conversation);
      state.conversationId = res.conversation.id;
      state.activeRoomId = null;
      state.activeRoom = null;
      state.roomThread = null;
      state.replyTo = null;
      state.pendingAttachments = [];
      state.slashHelp = false;
      await loadMessages();
      render();
      scrollThreadToBottom(false);
      toast("Создана ветка чата");
      return true;
    }
    case "share-snapshot": {
      if (!state.conversationId) return true;
      const res = await apiFetch<{ share: { url: string } }>(`/chat/${encodeURIComponent(state.conversationId)}/shares`, { method: "POST", body: "{}" });
      const url = `${location.origin}${res.share.url}`;
      try { await navigator.clipboard.writeText(url); toast("Ссылка-снимок скопирована"); } catch { toast("Ссылка-снимок готова"); }
      return true;
    }
    case "cycle-chat-ai-mode": {
      if (!state.conversationId) return true;
      const current = activeConversation();
      if (!current || current.kind !== "group") return true;
      const next = current.aiMode === "mention_only" ? "always" : current.aiMode === "always" ? "silent" : "mention_only";
      try {
        const res = await apiFetch<{ conversation: Conversation }>(`/chat/${encodeURIComponent(state.conversationId)}/settings`, { method: "PATCH", body: JSON.stringify({ aiMode: next }) });
        const idx = state.conversations.findIndex((c) => c.id === res.conversation.id);
        if (idx >= 0) state.conversations[idx] = res.conversation;
        const roomAiMode = res.conversation.aiMode === "silent" ? "off" : res.conversation.aiMode === "always" ? "always" : "mention_only";
        if (state.activeRoom && state.activeRoom.id === res.conversation.id) {
          state.activeRoom = { ...state.activeRoom, aiMode: roomAiMode };
        }
        const roomIdx = state.rooms.findIndex((room) => room.id === res.conversation.id);
        if (roomIdx >= 0) state.rooms[roomIdx] = { ...state.rooms[roomIdx]!, aiMode: roomAiMode };
        toast(next === "always" ? "Гриша отвечает на всё" : next === "silent" ? "Гриша выключен" : "Гриша отвечает по имени");
        render();
      } catch (error) {
        handleError(error);
      }
      return true;
    }
    case "call-grisha": {
      const current = state.composerText.trim();
      setComposerText(current ? `Гриша, ${current}` : "Гриша, ");
      const input = document.getElementById("composer-input") as HTMLTextAreaElement | null;
      input?.focus();
      return true;
    }
    case "share-chat": {
      if (!state.conversationId) return true;
      const res = await apiFetch<{ invite: { code: string } }>("/invites", { method: "POST", body: JSON.stringify({ conversationId: state.conversationId, role: "member", conversationRole: "editor", ttlHours: 24 }) });
      state.shareInviteUrl = `${location.origin}/app/#invite=${res.invite.code}`;
      state.shareTelegramUrl = state.meta?.botUsername ? `https://t.me/${state.meta.botUsername}?start=inv_${res.invite.code}` : null;
      try { await navigator.clipboard.writeText(state.shareInviteUrl); toast("Ссылка-приглашение скопирована"); } catch { toast("Ссылка готова"); }
      render();
      return true;
    }
    case "copy-share": {
      if (!state.shareInviteUrl) return true;
      try { await navigator.clipboard.writeText(state.shareInviteUrl); toast("Ссылка скопирована"); } catch { toast("Не удалось скопировать", "error"); }
      return true;
    }
    case "dismiss-share": {
      state.shareInviteUrl = null;
      state.shareTelegramUrl = null;
      render();
      return true;
    }
    default:
      return false;
  }
}
