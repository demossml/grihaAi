/** DOM change/input/keydown event handling for the Secretary PWA. */
import { state } from "../state.js";
import { draftKey, readDraft, writeDraft } from "../pwa/drafts.js";
import { filterPeopleCandidates, filterPeopleRows } from "../screens/people.js";
import type { Conversation, Screen } from "../types.js";

export interface InputEventContext {
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
  render: () => void;
  handleError: (error: unknown) => void;
  selectSpace: (id: string) => Promise<void>;
  loadSkills: () => Promise<void>;
  subscribeConversation: (id: string | null) => void;
  loadMessages: () => Promise<void>;
  scrollThreadToBottom: (smooth?: boolean) => void;
  newChat: () => void;
  uploadAttachmentFiles: (files: FileList | null) => Promise<void>;
  autoGrowComposer: (el: HTMLTextAreaElement) => void;
  updateComposerControlsDOM: () => void;
  refreshChatColumn: () => void;
  refreshRoomsList: () => void;
  sendMessage: () => Promise<unknown>;
  loadMemory: () => Promise<void>;
  loadSearch: () => Promise<void>;
  openScreen: (screen: Screen) => Promise<void>;
  openCommandPalette: () => void;
  updatePersonRooms: (userId: string, roomIds: string[]) => Promise<void>;
  setPersonChatAccess: (userId: string, enabled: boolean) => Promise<void>;
}

export function handleChangeElement(
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ctx: InputEventContext,
): void {
  if (el instanceof HTMLInputElement && el.id === "attachment-input") {
    void ctx.uploadAttachmentFiles(el.files);
    el.value = "";
    return;
  }
  const kind = el.dataset.change;
  if (kind === "person-room-toggle" && el instanceof HTMLInputElement) {
    const userId = el.dataset.userId ?? "";
    const sheet = el.closest<HTMLElement>(".people-sheet");
    const roomIds = sheet
      ? [...sheet.querySelectorAll<HTMLInputElement>('input[data-change="person-room-toggle"]:checked')]
        .map((input) => input.dataset.roomId ?? "")
        .filter(Boolean)
      : [];
    if (userId) void ctx.updatePersonRooms(userId, roomIds).catch(ctx.handleError);
    return;
  }
  if (kind === "person-chat-access" && el instanceof HTMLInputElement) {
    const userId = el.dataset.userId ?? "";
    if (!userId) return;
    const input = el;
    void ctx.setPersonChatAccess(userId, input.checked).catch((error) => {
      input.checked = !input.checked;
      ctx.handleError(error);
    });
    return;
  }
  if (kind === "member-chat-access" && el instanceof HTMLInputElement) {
    const id = el.dataset.id ?? "";
    if (!id) return;
    const input = el;
    void ctx.apiFetch(`/members/${encodeURIComponent(id)}/chat-access`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: input.checked }),
    }).then(() => ctx.openScreen("members")).catch((error) => {
      input.checked = !input.checked;
      ctx.handleError(error);
    });
    return;
  }
  if (el instanceof HTMLInputElement && el.name === "people-candidate") {
    const count = document.querySelectorAll<HTMLInputElement>('input[name="people-candidate"]:checked').length;
    const submit = document.getElementById("people-add-submit") as HTMLButtonElement | null;
    if (submit) {
      submit.textContent = count > 0 ? `Добавить ${count}` : "Добавить выбранных";
      submit.disabled = count === 0;
    }
    return;
  }
  if (kind === "select-space" && el instanceof HTMLSelectElement) {
    if (el.value) void ctx.selectSpace(el.value).catch(ctx.handleError);
    return;
  }
  if (kind === "skill-space" && el instanceof HTMLSelectElement) {
    state.skillSpaceId = el.value || null;
    state.skillRoomId = null;
    state.skillRooms = [];
    void ctx.loadSkills()
      .then(() => ctx.render())
      .catch(ctx.handleError);
    return;
  }
  if (kind === "skill-room" && el instanceof HTMLSelectElement) {
    state.skillRoomId = el.value || null;
    void ctx.loadSkills()
      .then(() => ctx.render())
      .catch(ctx.handleError);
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
      state.pendingAttachments = [];
      state.slashHelp = false;
      state.composerText = readDraft(draftKey(id, null));
      ctx.subscribeConversation(id);
      void ctx.loadMessages()
        .then(() => {
          ctx.render();
          ctx.scrollThreadToBottom(false);
        })
        .catch(ctx.handleError);
    } else {
      ctx.newChat();
    }
    return;
  }
  if (kind === "permission-mode" && el instanceof HTMLSelectElement) {
    const id = state.conversationId;
    if (!id) return;
    const value = el.value;
    void ctx.apiFetch<{ ok: boolean; conversation: Conversation; permissionMode?: string }>(
      `/chat/${encodeURIComponent(id)}/settings`,
      { method: "PATCH", body: JSON.stringify({ permissionMode: value }) },
    )
      .then((res) => {
        const index = state.conversations.findIndex((item) => item.id === id);
        if (index >= 0 && res.conversation) state.conversations[index] = res.conversation;
        ctx.render();
      })
      .catch(ctx.handleError);
  }
  if (kind === "queue-mode" && el instanceof HTMLSelectElement) {
    const id = state.conversationId;
    if (!id) return;
    const value = el.value;
    void ctx.apiFetch<{ ok: boolean; conversation: Conversation; queueMode?: string }>(
      `/chat/${encodeURIComponent(id)}/settings`,
      { method: "PATCH", body: JSON.stringify({ queueMode: value }) },
    )
      .then((res) => {
        const index = state.conversations.findIndex((item) => item.id === id);
        if (index >= 0 && res.conversation) state.conversations[index] = res.conversation;
        ctx.render();
      })
      .catch(ctx.handleError);
    return;
  }
  if (kind === "bulk-chat-toggle" && el instanceof HTMLInputElement) {
    const id = el.dataset.id ?? "";
    if (!id) return;
    const selected = new Set(state.chatBulkSelection);
    if (el.checked) selected.add(id);
    else selected.delete(id);
    state.chatBulkSelection = [...selected];
    ctx.render();
    return;
  }
  if (kind === "room-agent-persona-public" && el instanceof HTMLInputElement) {
    state.roomAgentPersonaPublic = el.checked;
    return;
  }
}

export function handleInputElement(
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ctx: Pick<InputEventContext, "autoGrowComposer" | "updateComposerControlsDOM" | "refreshChatColumn" | "refreshRoomsList">,
): void {
  const kind = el.dataset.input;
  if (kind === "composer") {
    state.composerText = el.value;
    writeDraft(draftKey(state.conversationId, state.activeRoomId), el.value);
    if (el instanceof HTMLTextAreaElement) ctx.autoGrowComposer(el);
    ctx.updateComposerControlsDOM();
  } else if (kind === "calendar-ics-url") {
    state.calendarSourcesForm = { ...state.calendarSourcesForm, url: el.value, error: "" };
  } else if (kind === "calendar-ics-name") {
    state.calendarSourcesForm = { ...state.calendarSourcesForm, name: el.value };
  } else if (kind === "calendar-caldav-username") {
    state.calendarSourcesForm = { ...state.calendarSourcesForm, username: el.value, error: "" };
  } else if (kind === "calendar-caldav-password") {
    state.calendarSourcesForm = { ...state.calendarSourcesForm, password: el.value, error: "" };
  } else if (kind === "rooms-query") {
    state.roomsQuery = el.value;
    ctx.refreshRoomsList();
  } else if (kind === "chat-query") {
    state.chatQuery = el.value;
    ctx.refreshChatColumn();
  } else if (kind === "memory-query") {
    state.memoryQuery = el.value;
  } else if (kind === "search-query") {
    state.searchQuery = el.value;
  } else if (kind === "people-search") {
    state.peopleSearch = el.value;
    filterPeopleRows();
  } else if (kind === "people-add-search") {
    filterPeopleCandidates();
  } else if (kind === "room-agent-instructions") {
    state.roomAgentInstructions = el.value;
  } else if (kind === "room-agent-persona-name") {
    state.roomAgentPersonaName = el.value;
  } else if (kind === "room-agent-persona-avatar") {
    state.roomAgentPersonaAvatar = el.value;
  } else if (kind === "room-agent-persona-color") {
    state.roomAgentPersonaColor = el.value;
  } else if (kind === "room-agent-persona-icon") {
    state.roomAgentPersonaIcon = el.value;
  } else if (kind === "room-agent-example-when" || kind === "room-agent-example-answer") {
    const index = Number(el.dataset.index ?? "-1");
    const example = Number.isInteger(index) ? state.roomAgentExamples[index] : undefined;
    if (example) {
      state.roomAgentExamples[index] = {
        ...example,
        ...(kind === "room-agent-example-when" ? { when: el.value } : { answer: el.value }),
      };
    }
  }
}

export function handleKeydownEvent(event: KeyboardEvent, ctx: InputEventContext): void {
  if (event.key === "Escape" && typeof document !== "undefined") {
    const openProfile = document.querySelectorAll<HTMLDetailsElement>("details.side-profile[open]");
    if (openProfile.length > 0) {
      event.preventDefault();
      openProfile.forEach((details) => {
        details.open = false;
        details.querySelector<HTMLElement>("summary")?.focus();
      });
      return;
    }
  }
  if (event.key === "Escape" && (state.imagePreview || state.pdfPreview)) {
    state.imagePreview = null;
    state.pdfPreview = null;
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.calendarEventForm?.open) {
    state.calendarEventForm = { ...state.calendarEventForm, open: false, busy: false, error: "" };
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.calendarDetailId) {
    state.calendarDetailId = null;
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.taskDetailId) {
    state.taskDetailId = null;
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.caldockPop?.open) {
    state.caldockPop = { open: false, date: state.caldockPop.date };
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.peopleModal) {
    if (state.peopleModal === "invite-result") state.peopleInviteResult = null;
    state.peopleModal = null;
    state.selectedPersonId = null;
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.roomAgentOpen) {
    state.roomAgentOpen = false;
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.createRoomOpen) {
    state.createRoomOpen = false;
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.roomPanel) {
    state.roomPanel = null;
    ctx.render();
    return;
  }
  if (event.key === "Escape" && state.selectedMessageId) {
    state.selectedMessageId = null;
    ctx.render();
    return;
  }
  if (state.pdfPreview && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    const delta = event.key === "ArrowLeft" ? -1 : 1;
    const page = Math.min(state.pdfPreview.pages, Math.max(1, state.pdfPreview.page + delta));
    state.pdfPreview = { ...state.pdfPreview, page };
    ctx.render();
    return;
  }
  const target = event.target as HTMLElement | null;
  if (target?.id === "composer-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void ctx.sendMessage();
  }
  if (target?.id === "memory-query" && event.key === "Enter") {
    event.preventDefault();
    state.memoryQuery = (target as HTMLTextAreaElement).value;
    void ctx.loadMemory().then(ctx.render).catch(ctx.handleError);
  }
  if (target?.id === "search-input" && event.key === "Enter") {
    event.preventDefault();
    state.searchQuery = (target as HTMLInputElement).value;
    void ctx.loadSearch().then(ctx.render).catch(ctx.handleError);
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    ctx.openCommandPalette();
  }
  if (event.key === "Escape" && (state.chatMenuOpen || state.slashHelp)) {
    state.chatMenuOpen = false;
    state.slashHelp = false;
    ctx.render();
  }
}
