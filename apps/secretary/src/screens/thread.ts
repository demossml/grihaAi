import { isFlagEnabled } from "../lib/flags.js";
import { taskCardMessageHtml } from "../ui/task-card.js";
import { toolCardMessageHtml } from "../ui/tool-card.js";
import { suggestionsMessageHtml } from "../ui/suggestions.js";
import { dayDividerHtml, dayDividerLabel, dayKey } from "../ui/day-divider.js";
import { formatTime, ticksHtml } from "../ui/calendar-view.js";
import { messageTextHtml } from "../ui/code-highlight.js";
import { esc, fmtDate, fmtSmartDate, icon, safeUrl } from "../lib/html.js";
import { citationsHtml, normalizeTranscriptParts, progressCardHtml, transcriptPartsHtml } from "../ui/transcript-parts.js";
import type { LiveVoiceStatus, RoomAgentExample } from "../types.js";

export interface ThreadConversation {
  id: string;
  title?: string;
  channel?: string;
  kind?: "personal" | "group";
  visibility?: "private" | "shared";
  roomKey?: string;
  roomIcon?: string;
  roomDescription?: string;
  persona?: { name?: string; avatar?: string; color?: string; icon?: string };
  announcementsOnly?: boolean;
  aiMode?: "always" | "mention_only" | "silent";
  permissionMode?: string;
  queueMode?: "normal" | "collect" | "followup";
  ephemeral?: boolean;
  updatedAt: string;
  pinned?: boolean;
}

export interface ThreadAttachment {
  id: string;
  name?: string;
  kind?: string;
  mime?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  pageCount?: number;
  url?: string;
  noteType?: "voice_note" | "video_note";
  durationMs?: number;
  waveform?: number[];
  processingStatus?: "pending" | "processing" | "ready" | "failed";
  processingError?: string;
  transcriptStatus?: "none" | "pending" | "ready" | "failed" | "disabled";
  transcript?: string;
  hasTranscript?: boolean;
  thumbnailUrl?: string;
}

export interface ThreadChatMessage {
  id: string;
  role: string;
  kind?: string;
  content: string;
  createdAt: string;
  turnId?: string;
  authorId?: string;
  authorName?: string;
  replyToMessageId?: string;
  threadRootId?: string;
  replyCount?: number;
  attachments?: ThreadAttachment[];
  deletedAt?: string;
  ui?: unknown;
  parts?: unknown;
  citations?: unknown;
  progressCard?: { plan?: unknown; markdown?: string };
}

export interface ThreadApprovalRow {
  id: string;
  toolName: string;
  risk: string;
  status: string;
  argsRedacted?: Record<string, unknown>;
  createdAt: string;
}

export interface ThreadAppBarModel {
  conv: ThreadConversation | undefined;
  conversations: ThreadConversation[];
  conversationId: string | null;
  activeRoomId: string | null;
  chatMenuOpen: boolean;
  roomPanel: "members" | "invite" | "telegram" | null;
  roomAgentOpen: boolean;
  canInvite: boolean;
  theme: "light" | "dark";
  installAvailable: boolean;
  modelLabel: string;
  permissionMode?: string;
  canFullPermission?: boolean;
  roomMembersCount?: number;
}

export function threadAppBarScreenHtml(input: ThreadAppBarModel): string {
  const conv = input.conv;
  const group = conv?.kind === "group";
  const isRoom = Boolean(conv?.roomKey);
  const design = isFlagEnabled("design2027");
  const modeLabel = conv?.aiMode === "always" ? "Гриша: всегда" : conv?.aiMode === "silent" ? "Гриша: выкл" : "Гриша: по имени";
  const convOptions = input.conversations
    .filter((c) => !c.roomKey)
    .map((c) => `<option value="${esc(c.id)}" ${c.id === input.conversationId ? "selected" : ""}>${c.visibility === "shared" ? "[общий] " : ""}${esc(c.title || `Чат от ${fmtDate(c.updatedAt)}`)}</option>`)
    .join("");
  const panelButton = (panel: "members" | "invite" | "telegram", action: string, label: string, iconName: string, proto = false): string =>
    `<button class="${proto ? "iconb" : "icon-btn appbar-panel-btn"}${input.roomPanel === panel ? " active" : ""}" type="button" data-action="${action}" aria-label="${label}" title="${label}" data-tip="${label}" aria-expanded="${input.roomPanel === panel}">${icon(iconName)}</button>`;
  const menuItem = (action: string, label: string, iconName: string): string =>
    `<button class="chat-menu-item" type="button" role="menuitem" data-action="${action}">${icon(iconName)}<span>${label}</span></button>`;
  const roomPanels = input.activeRoomId
    ? `${panelButton("members", "room-members", "Участники", "users", design)}${input.canInvite ? panelButton("invite", "room-invite", "Приглашения", "userPlus", design) : ""}${panelButton("telegram", "room-telegram", "Telegram", "send", design)}<button class="${design ? "iconb" : "icon-btn appbar-panel-btn"}${input.roomAgentOpen ? " active" : ""}" type="button" data-action="room-agent" aria-label="Правила Гриши" title="Правила и обучение Гриши" data-tip="Правила Гриши" aria-expanded="${input.roomAgentOpen}">${icon("book")}</button>`
    : "";
  const permissionMode = input.permissionMode ?? conv?.permissionMode ?? "ask";
  const permissionSelect = input.conversationId
    ? `<label class="tiny permission-mode-label">Доступ
        <select id="permission-mode-select" data-change="permission-mode" aria-label="Режим разрешений">
          <option value="read-only"${permissionMode === "read-only" ? " selected" : ""}>Только чтение</option>
          <option value="ask"${permissionMode === "ask" ? " selected" : ""}>Спрашивать</option>
          <option value="auto-review"${permissionMode === "auto-review" ? " selected" : ""}>Авто-проверка</option>
          ${input.canFullPermission && !group ? `<option value="full"${permissionMode === "full" ? " selected" : ""}>Полный доступ</option>` : ""}
        </select>
      </label>`
    : "";
  const queueSelect = `<label class="chat-menu-item tiny" style="cursor:default">Очередь сообщений
          <select data-change="queue-mode" aria-label="Режим очереди" style="margin-left:6px">
            <option value="normal"${(conv?.queueMode ?? "normal") === "normal" ? " selected" : ""}>Обычная</option>
            <option value="collect"${conv?.queueMode === "collect" ? " selected" : ""}>Собирать</option>
            <option value="followup"${conv?.queueMode === "followup" ? " selected" : ""}>По одному</option>
          </select>
        </label>`;
  const menuHtml = input.chatMenuOpen
    ? `<div class="chat-menu" data-popover="chat-menu" role="menu">
        ${input.conversationId ? `${menuItem("rename-chat", "Переименовать", "edit")}${menuItem("toggle-pin-chat", conv?.pinned ? "Открепить" : "Закрепить", "pin")}${menuItem("archive-chat", "Архивировать", "archive")}${menuItem("share-chat", "Поделиться", "link")}${menuItem("share-snapshot", "Публичная ссылка-снимок", "link")}${menuItem("open-intents", "Напоминание по событию", "message")}${menuItem("open-chat-bulk", "Массовое управление", "archive")}
        ${queueSelect}` : ""}
        ${input.activeRoomId ? `${menuItem("room-members", "Участники", "users")}${input.canInvite ? menuItem("room-invite", "Приглашения", "userPlus") : ""}${menuItem("room-telegram", "Telegram", "send")}${menuItem("room-agent", "Правила Гриши", "book")}` : ""}
        ${menuItem("new-chat", "Новый чат", "plus")}
        ${menuItem("new-temporary-chat", "Временный чат", "plus")}
      ${input.installAvailable ? menuItem("install-pwa", "Установить приложение", "download") : ""}
      ${design ? menuItem("composer-tools", "Инструменты ввода", "settings") : ""}
      ${menuItem("toggle-theme", input.theme === "dark" ? "Светлая тема" : "Тёмная тема", input.theme === "dark" ? "sun" : "moon")}
    </div>`
    : "";

  if (design) {
    const isMobile = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches;
    const title = conv?.persona?.name || conv?.title || (isRoom ? "Комната" : "Гриша-Секретарь");
    const pluralMembers = input.roomMembersCount === 1 ? "участник" : input.roomMembersCount && input.roomMembersCount > 1 && input.roomMembersCount < 5 ? "участника" : "участников";
    const subtitle = isRoom
      ? (input.roomMembersCount ? `${input.roomMembersCount} ${pluralMembers} · Гриша следит за задачами` : (conv?.roomDescription || input.modelLabel))
      : "Личный чат · задачи, напоминания и работа агента";
    if (isMobile) {
      const mobileTitle = isRoom ? title : (conv?.title || "Гриша");
      const mobileSubtitle = isRoom ? subtitle : "AI workspace";
      return `<header class="ph-top">
        <button class="iconb" type="button" data-action="chat-back" aria-label="К списку чатов" data-tip="Назад"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button>
        ${isRoom ? `<span class="rav">${esc(mobileTitle.trim().slice(0, 1).toUpperCase() || "К")}</span>` : `<div class="orb" aria-hidden="true"></div>`}
        <div><h1 class="ph-title">${esc(mobileTitle)}</h1><small>${esc(mobileSubtitle)}</small></div>
        <div class="grow"></div>
        <button class="iconb" type="button" data-action="open-command-palette" aria-label="Поиск и команды" data-tip="Поиск и команды">${icon("search")}</button>
        <button class="iconb" type="button" data-action="go-screen" data-screen="more" aria-label="Ещё" data-tip="Ещё">${icon("chevronRight")}</button>
        <button class="iconb" type="button" data-action="chat-menu" aria-label="Меню" data-tip="Меню" aria-haspopup="menu" aria-expanded="${input.chatMenuOpen}">${icon("more")}</button>
        ${menuHtml}
      </header>`;
    }
    if (isRoom) {
      return `<div class="room-head">
        <div class="rav" aria-hidden="true">${esc(title.trim().slice(0, 1).toUpperCase() || "К")}</div>
        <div><b>${esc(title)}</b><small>${esc(subtitle)}</small></div>
        <div class="grow"></div>
        <button class="iconb appbar-search-btn" type="button" data-action="open-search" aria-label="Поиск и команды" data-tip="Поиск и команды">${icon("search")}</button>
        <button class="iconb" type="button" data-action="chat-menu" aria-label="Меню чата" data-tip="Меню" aria-haspopup="menu" aria-expanded="${input.chatMenuOpen}">${icon("more")}</button>
        ${menuHtml}
      </div>`;
    }
    return `<header class="appbar">
      <h1>Гриша-Секретарь<small>${esc(subtitle)}</small></h1>
      <div class="grow"></div>
      ${group ? `<button class="iconb appbar-mode-btn" type="button" data-action="cycle-chat-ai-mode" aria-label="Режим Гриши" data-tip="${esc(modeLabel)}">${icon("sparkles")}</button>` : ""}
      <button class="cmdk appbar-search-btn" type="button" data-action="open-search" aria-label="Поиск и команды" data-tip="Поиск и команды">${icon("search")}<span>Поиск и команды</span> <kbd>⌘K</kbd></button>
      <button class="iconb" type="button" data-action="toggle-theme" aria-label="Тема" data-tip="Тема">${input.theme === "dark" ? icon("sun") : icon("moon")}</button>
      <button class="iconb" type="button" data-action="chat-menu" aria-label="Меню чата" data-tip="Меню" aria-haspopup="menu" aria-expanded="${input.chatMenuOpen}">${icon("more")}</button>
      ${menuHtml}
    </header>`;
  }

  const titleBlock = isRoom && conv
    ? `<div class="thread-title-wrap">
        <div class="room-title-line">${conv.persona?.avatar ? `<img class="room-persona-avatar" src="${esc(safeUrl(conv.persona.avatar))}" alt="" width="22" height="22" style="border-radius:50%;object-fit:cover" />` : `<span class="room-title-icon">${esc(conv.persona?.icon || conv.roomIcon || "💬")}</span>`}${conv.persona?.color ? `<span class="room-persona-dot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${esc(conv.persona.color)}" aria-hidden="true"></span>` : ""}<b>${esc(conv.persona?.name || conv.title || "Комната")}</b>${conv.announcementsOnly ? `<span class="chip">объявления</span>` : ""}</div>
        <div class="thread-subtitle">${esc(conv.roomDescription || input.modelLabel)}${group ? ` · ${esc(modeLabel)}` : ""}${input.roomMembersCount ? ` · ${esc(input.roomMembersCount)} участников · Гриша следит за задачами` : ""}</div>
      </div>`
    : `<div class="thread-title-wrap">
        <select id="conv-select" class="thread-conv-select" data-change="select-conversation" aria-label="Диалог">
          ${input.conversations.length ? convOptions : `<option value="">Новый чат</option>`}
        </select>
        <div class="thread-subtitle">${esc(input.modelLabel)}${group ? ` · ${esc(modeLabel)}` : ""}</div>
        ${conv?.ephemeral ? `<span class="chip warn">Временный</span>` : ""}
      </div>`;
  return `<header class="thread-appbar${isRoom ? " room-appbar" : ""}">
    <button class="icon-btn" type="button" data-action="chat-back" aria-label="Назад" title="Назад">${icon("back")}</button>
    ${titleBlock}
    <div class="thread-appbar-actions">
      ${roomPanels}
      ${permissionSelect}
      ${group ? `<button class="icon-btn appbar-mode-btn" type="button" data-action="cycle-chat-ai-mode" aria-label="Режим Гриши" title="${esc(modeLabel)}">${icon("sparkles")}</button>` : ""}
      <button class="icon-btn appbar-search-btn" type="button" data-action="open-search" aria-label="Поиск и команды" title="Поиск и команды">${icon("search")}${isFlagEnabled("design2027") ? `<span class="topbar-sub">Поиск и команды</span> <kbd>⌘K</kbd>` : ""}</button>
      <button class="icon-btn" type="button" data-action="chat-menu" aria-label="Меню чата" title="Меню" aria-haspopup="menu" aria-expanded="${input.chatMenuOpen}">${icon("more")}</button>
    </div>
    ${menuHtml}
  </header>`;
}

function attachmentBaseUrl(attachment: ThreadAttachment): string {
  return attachment.url || `/api/app/attachments/${attachment.id}`;
}


const INLINE_IMAGE_MIMES: Record<string, true> = {
  "image/jpeg": true,
  "image/jpg": true,
  "image/png": true,
  "image/webp": true,
  "image/gif": true,
  "image/avif": true,
};

function isInlineImageMime(mime?: string): boolean {
  return INLINE_IMAGE_MIMES[(mime ?? "").toLowerCase()] === true;
}

function isImageAttachment(attachment: ThreadAttachment): boolean {
  return isInlineImageMime(attachment.mime);
}

function isPdfAttachment(attachment: ThreadAttachment): boolean {
  const mime = attachment.mime?.toLowerCase() ?? "";
  return attachment.kind === "pdf" || mime === "application/pdf" || (attachment.name?.toLowerCase().endsWith(".pdf") ?? false);
}

function isNoteAttachment(attachment: ThreadAttachment): boolean {
  return attachment.noteType === "voice_note" || attachment.noteType === "video_note";
}

function formatNoteDuration(ms?: number): string {
  const total = Math.max(0, Math.round((ms ?? 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function noteWaveBars(waveform?: number[]): string {
  const values = waveform && waveform.length > 0
    ? waveform.slice(0, 64)
    : Array.from({ length: 24 }, (_, index) => 18 + ((index * 7) % 62));
  return values
    .map((value) => `<span class="wave-bar" style="height:${Math.max(4, Math.min(100, Math.round(value)))}%"></span>`)
    .join("");
}

function noteTranscriptParts(attachment: ThreadAttachment): { button: string; panel: string } {
  const transcript = attachment.transcript?.trim();
  const id = esc(attachment.id);
  if (transcript) {
    return {
      button: `<button class="note-transcript-toggle" type="button" data-action="note-transcript" data-id="${id}" aria-expanded="false">Текст</button>`,
      panel: `<div class="note-transcript" id="note-transcript-${id}" hidden>${esc(transcript)}</div>`,
    };
  }
  if (attachment.transcriptStatus === "pending") {
    return { button: `<span class="note-transcript-pending">Распознаю…</span>`, panel: "" };
  }
  if (attachment.processingStatus === "ready") {
    return {
      button: `<button class="note-transcript-toggle" type="button" data-action="note-transcribe" data-id="${id}">Распознать</button>`,
      panel: "",
    };
  }
  return { button: "", panel: "" };
}

function noteAttachmentHtml(attachment: ThreadAttachment): string {
  const id = esc(attachment.id);
  const base = attachmentBaseUrl(attachment);
  const processing = attachment.processingStatus ?? "ready";
  const label = attachment.noteType === "video_note" ? "Видео-кружок" : "Голосовое сообщение";
  if (processing === "failed") {
    return `<div class="note-processing failed" data-note-id="${id}">Не удалось обработать: ${esc(label)}</div>`;
  }
  if (processing !== "ready") {
    return `<div class="note-processing" data-note-id="${id}" data-note-kind="${esc(attachment.noteType)}"><span class="spinner-dot"></span><span>Обрабатываю: ${esc(label)}…</span></div>`;
  }
  const duration = formatNoteDuration(attachment.durationMs);
  const transcript = noteTranscriptParts(attachment);
  if (attachment.noteType === "voice_note") {
    return `<div class="voice-note" data-note-id="${id}" data-note-kind="voice_note">
      <audio id="note-media-${id}" class="note-media" src="${esc(safeUrl(base))}" preload="metadata"></audio>
      <button class="voice-note-play" type="button" data-action="note-toggle" data-id="${id}" aria-label="Воспроизвести голосовое сообщение">${icon("play")}</button>
      <div class="voice-note-main">
        <div class="voice-wave" data-action="note-seek" data-id="${id}" role="slider" aria-label="Перемотка голосового сообщения" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0">
          ${noteWaveBars(attachment.waveform)}
        </div>
        <div class="voice-note-meta">
          <span class="note-duration">${duration}</span>
          <button class="note-speed" type="button" data-action="note-speed" data-id="${id}" aria-label="Скорость воспроизведения">1×</button>
          ${transcript.button}
        </div>
        ${transcript.panel}
      </div>
    </div>`;
  }
  const poster = attachment.thumbnailUrl || `${base}${base.includes("?") ? "&" : "?"}variant=thumb`;
  return `<div class="video-note-wrap" data-note-id="${id}">
    <div class="video-note" data-note-kind="video_note">
      <video id="note-media-${id}" class="video-note-media note-media" data-action="note-toggle" data-id="${id}" src="${esc(safeUrl(base))}" poster="${esc(safeUrl(poster))}" playsinline preload="metadata" loop></video>
      <svg class="video-note-ring" viewBox="0 0 48 48" aria-hidden="true">
        <circle class="video-note-ring-track" cx="24" cy="24" r="22" pathLength="100"></circle>
        <circle class="video-note-ring-progress" cx="24" cy="24" r="22" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"></circle>
      </svg>
      <button class="video-note-play" type="button" data-action="note-toggle" data-id="${id}" aria-label="Воспроизвести видео-кружок">${icon("play")}</button>
      <button class="video-note-mute" type="button" data-action="note-mute" data-id="${id}" aria-label="Выключить звук">${icon("volume")}</button>
      <span class="video-note-duration">${duration}</span>
    </div>
    ${transcript.button ? `<div class="video-note-meta">${transcript.button}${transcript.panel}</div>` : ""}
  </div>`;
}

function attachmentsHtml(attachments: readonly ThreadAttachment[] | undefined): string {
  if (!attachments?.length) return "";
  const notes = attachments.filter(isNoteAttachment);
  const images = attachments.filter((attachment) => !isNoteAttachment(attachment) && isImageAttachment(attachment));
  const pdfs = attachments.filter((attachment) => !isNoteAttachment(attachment) && !isImageAttachment(attachment) && isPdfAttachment(attachment));
  const files = attachments.filter((attachment) => !isNoteAttachment(attachment) && !isImageAttachment(attachment) && !isPdfAttachment(attachment));
  const notesHtml = notes.length ? `<div class="msg-notes">${notes.map(noteAttachmentHtml).join("")}</div>` : "";
  const imagesHtml = images.length
    ? `<div class="msg-images${images.length > 1 ? " multi" : ""}">${images
        .map((attachment) => {
          const label = attachment.name ?? "Изображение";
          const base = attachmentBaseUrl(attachment);
          const thumb = `${base}${base.includes("?") ? "&" : "?"}variant=thumb`;
          const dimensions = attachment.width && attachment.height ? ` width="${attachment.width}" height="${attachment.height}"` : "";
          return `<button class="msg-image-btn" type="button" data-action="open-image" data-src="${esc(base)}" data-name="${esc(label)}"><img class="msg-image"${dimensions} src="${esc(safeUrl(thumb))}" loading="lazy" decoding="async" alt="${esc(label)}" /></button>`;
        })
        .join("")}</div>`
    : "";
  const filesHtml = files.length
    ? `<div class="msg-attachments">${files
        .map((attachment) => `<a class="attachment-chip" href="${esc(safeUrl(attachmentBaseUrl(attachment)))}" target="_blank" rel="noopener">${esc(attachment.name ?? attachment.kind ?? "Файл")}</a>`)
        .join("")}</div>`
    : "";
  const pdfsHtml = pdfs.length
    ? `<div class="msg-pdfs">${pdfs
        .map((pdf) => {
          const base = attachmentBaseUrl(pdf);
          const pages = pdf.pageCount && pdf.pageCount > 1 ? ` · ${pdf.pageCount} стр.` : "";
          const label = `${pdf.name ?? "Документ"}${pages}`;
          return `<button class="pdf-preview-btn" type="button" data-action="open-pdf" data-id="${esc(pdf.id)}" data-name="${esc(pdf.name ?? "Документ")}" data-pages="${pdf.pageCount ?? 1}"><img class="pdf-thumb" src="${esc(safeUrl(`${base}/pages/1`))}" loading="lazy" decoding="async" alt="${esc(label)}" /><span class="pdf-preview-label">${esc(label)}</span></button>`;
        })
        .join("")}</div>`
    : "";
  return `${notesHtml}${imagesHtml}${pdfsHtml}${filesHtml}`;
}

export interface ThreadComposerModel {
  /** 2027 mobile: .ph-composer (прототип, строка 415). */
  mobile?: boolean;
  viewer: boolean;
  activeRoomId: string | null;
  roomCanReply: boolean;
  roomArchived: boolean;
  sending: boolean;
  turnId: string | null;
  recording: boolean;
  voiceTranscribing: boolean;
  liveVoice: boolean;
  liveStatus: LiveVoiceStatus;
  livePartial: string;
  liveMicLevel: number;
  liveHalfDuplex: boolean;
  liveApproval?: { approvalId: string; turnId: string; action: string; reason: string; risk?: string } | null;
  liveToolStatus?: string | null;
  liveArtifact?: { artifactId: string; turnId: string; summary?: string; kind?: string } | null;
  liveDiagnostics?: string[];
  liveDiagnosticsCount?: number;
  voiceTimerLabel: string;
  continuousVoiceActive: boolean;
  continuousVoiceAvailable: boolean;
  voiceActive: boolean;
  composerText: string;
  pendingAttachments: Array<{ id: string; name?: string; kind?: string; mime?: string; url?: string }>;
  shareInviteUrl: string | null;
  shareTelegramUrl: string | null;
  replyToPreview: string | null;
  roomThread: boolean;
  slashHelp: boolean;
  microphoneError: string | null;
  outboxCount: number;
  online: boolean;
  isGroup: boolean;
  isRoom: boolean;
  dialogueMode: string;
  realtimeVoice: boolean;
  modelLabel: string;
  noteVoiceAvailable?: boolean;
  noteVideoAvailable?: boolean;
  noteCameraOpen?: boolean;
  noteRecordingKind?: "voice_note" | "video_note" | null;
  noteElapsedMs?: number;
  noteCameraFacing?: "user" | "environment";
  noteUploading?: boolean;
  noteHoldHint?: string | null;
  queuedCount?: number;
  queueMode?: string;
}

export function threadComposerScreenHtml(input: ThreadComposerModel): string {
  // R-33: tenant viewer is read-only — no composer, just a notice.
  if (input.viewer) {
    return `<div class="composer-dock composer-wrap${input.mobile ? " ph-composer" : ""}${isFlagEnabled("design2027") && input.activeRoomId ? " rcomposer" : ""}" id="composer-dock"><div class="card flat"><div class="muted">Режим «только чтение»: вы можете просматривать чат, но не писать сообщения. Писать могут участники с ролью editor и выше.</div></div></div>`;
  }
  if (input.activeRoomId && !input.roomCanReply) {
    return `<div class="composer-dock composer-wrap${input.mobile ? " ph-composer" : ""}${isFlagEnabled("design2027") && input.activeRoomId ? " rcomposer" : ""}" id="composer-dock"><div class="card flat"><div class="muted">${input.roomArchived ? "Комната архивирована. Можно просматривать историю." : "В этой комнате вы можете только читать сообщения."}</div></div></div>`;
  }
  const noteKind = input.noteRecordingKind ?? null;
  if (input.noteCameraOpen || noteKind) {
    const video = noteKind === "video_note" || input.noteCameraOpen;
    const recording = Boolean(noteKind);
    const timer = formatNoteDuration(input.noteElapsedMs);
    const facing = input.noteCameraFacing === "environment" ? "Задняя камера" : "Передняя камера";
    return `<div class="composer-dock note-dock" id="composer-dock">
      <div class="note-stage ${video ? "video" : "voice"}">
        ${video ? `<div class="note-camera-stage"><video id="note-camera-preview" class="note-camera-preview" autoplay muted playsinline></video></div>` : `<div class="note-voice-stage"><span class="recording-dot"></span><div class="note-live-wave" aria-hidden="true">${noteWaveBars()}</div></div>`}
        <div class="note-stage-info">
          <div class="recording-strip ${recording ? "" : "listening"}">
            <span class="${recording ? "recording-dot" : "spinner-dot"}"></span>
            <span>${recording ? "Запись" : video ? "Камера" : "Голосовое"} <span id="note-timer">${esc(timer)}</span></span>
            ${video && !recording ? `<span class="tiny">${esc(facing)}</span>` : ""}
          </div>
          ${!video && input.noteHoldHint ? `<div class="tiny note-hold-hint" id="note-hold-hint">${esc(input.noteHoldHint)}</div>` : ""}
          <div class="note-stage-actions">
            <button class="btn small sec" type="button" data-action="note-cancel" aria-label="Отменить запись">${icon("close")}<span>Отмена</span></button>
            ${video && !recording ? `<button class="btn small sec" type="button" data-action="note-camera-switch" aria-label="Сменить камеру">${icon("switchCamera")}<span>Камера</span></button><button class="btn small" type="button" data-action="note-camera-start">${icon("video")}<span>Записать</span></button>` : `<button class="btn small danger" type="button" data-action="note-stop">${icon("stop")}<span>Отправить</span></button>`}
          </div>
        </div>
      </div>
    </div>`;
  }
  const streaming = input.sending && Boolean(input.turnId);
  const hasContent = input.composerText.trim().length > 0 || input.pendingAttachments.length > 0;
  const voiceAvailable = input.noteVoiceAvailable === true;
  const sendMode = streaming ? "stop" : "send";
  const disabled = !streaming && (input.recording || input.voiceTranscribing || (!hasContent && !voiceAvailable));
  const sendTitle = streaming
    ? "Остановить ответ"
    : voiceAvailable
      ? "Нажмите — отправить · удерживайте — записать голосовое"
      : "Отправить";
  const sendLabel = streaming ? "Остановить ответ" : voiceAvailable ? "Отправить или удерживайте для записи голосового" : "Отправить";
  const liveLabels: Record<LiveVoiceStatus, string> = {
    idle: "Живой диалог",
    connecting: "Подключаюсь…",
    listening: "Слушаю…",
    thinking: "Думаю…",
    speaking: "Отвечаю…",
    waiting_approval: "Жду подтверждения…",
    reconnecting: "Переподключаюсь…",
    error: "Ошибка голоса",
  };
  const liveApprovalHtml = input.liveVoice && input.liveApproval
    ? `<div class="card flat live-approval" id="live-approval"><div class="row between"><b>Нужно подтверждение: ${esc(input.liveApproval.action)}</b><span class="chip warn">${esc(input.liveApproval.risk ?? "medium")}</span></div><div class="tiny">${esc(input.liveApproval.reason)}</div><div class="row-actions"><button class="btn small" type="button" data-action="live-approval-approve" data-id="${esc(input.liveApproval.approvalId)}">Разрешить</button><button class="btn small sec" type="button" data-action="live-approval-reject" data-id="${esc(input.liveApproval.approvalId)}">Отклонить</button></div></div>`
    : "";
  const liveToolHtml = input.liveVoice && input.liveToolStatus
    ? `<div class="tiny live-tool-status" id="live-tool-status">${esc(input.liveToolStatus)}</div>`
    : "";
  const liveArtifactHtml = input.liveVoice && input.liveArtifact
    ? `<div class="card flat live-artifact"><div class="tiny">Артефакт: ${esc(input.liveArtifact.summary ?? input.liveArtifact.kind ?? input.liveArtifact.artifactId)}</div><button class="btn small sec" type="button" data-action="live-artifact-open" data-id="${esc(input.liveArtifact.artifactId)}">Открыть</button></div>`
    : "";
  const liveDiagHtml = input.liveVoice
    ? `<details class="live-diag card flat" id="live-diag" style="margin-top:6px"><summary>Диагностика живого диалога (<span id="live-diag-count">${input.liveDiagnosticsCount ?? 0}</span>)</summary><pre id="live-diag-log" style="max-height:180px;overflow:auto;white-space:pre-wrap;font-size:11px;margin:6px 0">${esc((input.liveDiagnostics ?? []).join("\n"))}</pre><div class="row-actions"><button class="btn small sec" type="button" data-action="live-diag-copy">Копировать</button><button class="btn small sec" type="button" data-action="live-diag-upload">Отправить инженеру</button></div></details>`
    : "";
  const liveStatusHtml = input.liveVoice
    ? `<div class="recording-strip listening live live-${input.liveStatus}" id="live-status"><span class="voice-orb live-${input.liveStatus}" aria-hidden="true"></span><span id="live-status-text">${esc(liveLabels[input.liveStatus])}</span><span class="live-meter" aria-hidden="true"><span class="live-meter-fill" id="live-meter-fill"></span></span>${input.liveHalfDuplex ? `<span class="tiny">полудуплекс</span>` : ""}${input.liveStatus === "speaking" ? `<button class="btn small sec" type="button" data-action="barge-in-live">Перебить</button>` : ""}</div><div class="live-partial" id="live-partial">${esc(input.livePartial)}</div>${liveToolHtml}${liveApprovalHtml}${liveArtifactHtml}${liveDiagHtml}`
    : "";
  const voiceStatus = input.liveVoice
    ? liveStatusHtml
    : input.recording
    ? `<div class="recording-strip"><span class="recording-dot"></span>Запись <span id="voice-timer">${esc(input.voiceTimerLabel)}</span>…</div>`
    : input.voiceTranscribing
      ? `<div class="recording-strip"><span class="spinner-dot"></span>Распознаю…</div>`
      : input.noteUploading
        ? `<div class="recording-strip"><span class="spinner-dot"></span>Отправляю запись…</div>`
      : input.continuousVoiceActive && input.voiceActive
        ? `<div class="recording-strip listening"><span class="spinner-dot"></span>${input.sending ? "Думаю…" : "Слушаю…"}</div>`
        : "";
  const isGroup = input.isGroup;
  const isRoom = input.isRoom;
  const proto = isFlagEnabled("design2027");
  const protoMobile = proto && Boolean(input.mobile);
  const sendButtonHtml = `<button class="send send-btn ${sendMode === "stop" ? "stop" : voiceAvailable ? "voice-hold" : ""}" id="send-btn" type="button" data-action="${sendMode === "stop" ? "cancel-turn" : "send-message"}" data-mode="${sendMode}" aria-label="${sendLabel}" title="${sendTitle}" ${disabled ? "disabled" : ""}>${sendMode === "stop" ? icon("stop") : icon("send")}</button>`;
  const toolbarHtml = `<div class="composer-toolbar">
        <div class="composer-left">
          <button class="tool-btn attach-btn" type="button" data-action="attach" aria-label="Вложение" title="Прикрепить файл">${icon("attach")}<span>Вложение</span></button>
          <button class="tool-btn" type="button" data-action="slash-help" title="Быстрые команды" aria-label="Быстрые команды">/</button>
          ${isGroup ? `<button class="mode-chip" type="button" data-action="call-grisha" title="Обратиться к Грише">Гриша</button>` : ""}
          <button class="mode-chip ${input.dialogueMode}" type="button" data-action="cycle-dialogue-mode" title="Режим диалога" aria-label="Режим диалога">${input.dialogueMode === "chat" ? "Диалог" : input.dialogueMode === "agent" ? "Секретарь" : "Авто"}</button>
          ${input.realtimeVoice ? `<button class="mode-chip live ${input.liveVoice ? "active" : ""}" type="button" data-action="toggle-live" title="Живой диалог: говорить без нажатия микрофона" aria-label="Живой диалог">${input.liveVoice ? "Стоп" : "Живой"}</button><button class="mode-chip ${input.liveHalfDuplex ? "active" : ""}" type="button" data-action="toggle-live-echo-mode" title="Режим эхоподавления: дуплекс или полудуплекс" aria-label="Режим эхо">${input.liveHalfDuplex ? "Полудуплекс" : "Дуплекс"}</button>` : ""}
          ${input.continuousVoiceAvailable ? `<button class="mode-chip continuous ${input.continuousVoiceActive ? "active" : ""}" type="button" data-action="toggle-continuous" title="Автоголос: слушать и отвечать без нажатия микрофона" aria-label="Автоголос">${input.continuousVoiceActive ? "Автоголос ✓" : "Автоголос"}</button>` : ""}
          ${streaming && input.composerText.trim() ? `<button class="mode-chip" type="button" data-action="send-message" title="Добавить уточнение к текущему ответу">Уточнить</button>` : ""}
          <span class="composer-model">${esc(input.modelLabel)}</span>
        </div>
        <div class="composer-right">
          <button class="record-btn voice-input-btn ${input.recording ? "recording" : ""}" type="button" data-action="toggle-voice" aria-label="${input.recording ? "Остановить голосовой ввод" : "Голосовой ввод в текст"}" title="${input.recording ? "Остановить голосовой ввод" : "Голосовой ввод в текст"}" ${input.voiceTranscribing ? "disabled" : ""}>${input.recording ? icon("stop") : icon("mic")}</button>
          ${input.noteVideoAvailable ? `<button class="record-btn note-btn" type="button" data-action="record-video-note" aria-label="Записать видео-кружок" title="Видео-кружок">${icon("video")}</button>` : ""}
          ${proto ? "" : sendButtonHtml}
        </div>
      </div>`;
  return `<div class="composer-dock composer-wrap${input.mobile ? " ph-composer" : ""}${proto && input.activeRoomId ? " rcomposer" : ""}" id="composer-dock">
    ${input.outboxCount ? `<div class="outbox-strip"><span>Без сети в очереди: ${input.outboxCount}</span><button class="btn small" type="button" data-action="flush-outbox" ${input.online ? "" : "disabled"}>Отправить</button></div>` : ""}
    ${streaming && (input.queuedCount ?? 0) > 0 ? `<div class="outbox-strip queue-strip"><span>В очереди: ${input.queuedCount}</span><button class="btn small" type="button" data-action="queue-send-now">Отправить сейчас</button></div>` : ""}
    ${input.queueMode && input.queueMode !== "normal" ? `<div class="tiny">Режим очереди: ${input.queueMode === "collect" ? "собирать" : "по одному"}</div>` : ""}
    ${input.shareInviteUrl ? `<div class="share-banner"><span>Приглашение:</span><code>${esc(input.shareInviteUrl)}</code>${input.shareTelegramUrl ? `<a class="btn small sec" href="${esc(safeUrl(input.shareTelegramUrl))}" target="_blank" rel="noopener">Telegram</a>` : ""}<button type="button" class="btn small" data-action="copy-share">Копировать</button><button type="button" class="icon-btn" data-action="dismiss-share" aria-label="Закрыть">${icon("close")}</button></div>` : ""}
    ${proto ? `<details class="composer-tools">
      <summary class="sr-only" aria-label="Инструменты ввода">Инструменты ввода</summary>
      ${toolbarHtml}
    </details>` : ""}
    <form id="composer-form" class="composer-card composer" autocomplete="off" data-form="composer">
      ${input.replyToPreview !== null ? `<div class="reply-banner"><span>${input.roomThread ? "Ответ в ветке" : "Ответ"}: «${esc(input.replyToPreview)}»</span><button type="button" class="icon-btn" data-action="cancel-reply" aria-label="Отменить ответ">${icon("close")}</button></div>` : ""}
      ${input.pendingAttachments.length ? `<div class="attachment-chips">${input.pendingAttachments.map((a) => {
        const preview = isInlineImageMime(a.mime) && a.url
          ? `<img class="pending-thumb" src="${esc(safeUrl(`${a.url}${a.url.includes("?") ? "&" : "?"}variant=thumb`))}" loading="lazy" decoding="async" alt="" />`
          : "";
        return `<span class="attachment-chip${preview ? " image-chip" : ""}">${preview}${esc(a.name ?? "")}<button type="button" data-action="remove-attachment" data-id="${esc(a.id)}" aria-label="Удалить вложение">${icon("close")}</button></span>`;
      }).join("")}</div>` : ""}
      ${input.slashHelp ? `<div class="slash-panel" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/task ">/task &lt;задача&gt;</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/remind ">/remind &lt;текст&gt; [через 10 минут | завтра в 10:00]</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/notes ">/notes — заметки</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/general ">/general — общий</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/online ">/online — онлайн</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/code ">/code — код</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/brief">/brief</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/why">/why</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/search ">/search &lt;запрос&gt;</button>
        <button class="btn small sec" type="button" data-action="slash-insert" data-text="/help">/help</button>
      </div>` : ""}
      ${proto ? `<button class="iconb attach-btn" type="button" data-action="attach" aria-label="Вложение" data-tip="Вложение"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>` : ""}
      <textarea id="composer-input" rows="1" placeholder="${input.roomThread ? "Ответить в ветке..." : isRoom ? "Написать в комнату... (Гриша, ...)" : isGroup ? "Сообщение... (Гриша, ...)" : "Написать Грише…"}" data-input="composer" aria-label="Сообщение">${esc(input.composerText)}</textarea>
      ${proto ? sendButtonHtml : ""}
      ${!proto && isFlagEnabled("design2027") ? `<div class="composer-hint">Enter — отправить · Shift+Enter — новая строка</div>` : ""}
      ${voiceStatus}
      ${input.microphoneError ? `<div class="error-banner" role="alert" style="margin-bottom:6px">${esc(input.microphoneError)} <button type="button" class="icon-btn" data-action="clear-microphone-error" aria-label="Скрыть">${icon("close")}</button></div>` : ""}
      ${proto ? "" : toolbarHtml}
    </form>
    ${proto && !protoMobile && !input.activeRoomId ? `<div class="composer-foot"><span class="composer-hint">Enter — отправить · Shift+Enter — новая строка</span><div class="chips"><button class="chip" type="button" data-action="suggest" data-text="Сводка дня">Сводка дня</button><button class="chip" type="button" data-action="suggest" data-text="Что у меня в задачах?">Задачи</button><button class="chip" type="button" data-action="suggest" data-text="Напомнить">Напомнить</button></div></div>` : ""}
  </div>`;
}

export interface ThreadTimelineModel {
  active: ThreadConversation | undefined;
  isRoom: boolean;
  messages: ThreadChatMessage[];
  sending: boolean;
  streamingText: string;
  activity: string | null;
  approvals: ThreadApprovalRow[];
  turnFeedback: Record<string, -1 | 0 | 1>;
  currentUserId: string | undefined;
  currentUserDisplayName: string | undefined;
  roomHasMore: boolean;
  roomBefore: string | null;
  error: string | null;
  onboardingDismissed: boolean;
  selectedMessageId?: string | null;
  canDeleteAnyMessage: boolean;
  /** Q1: read receipts комнаты по messageId (GET /conversations/:id/receipts). */
  roomReceipts?: Record<string, Array<{ userId: string; readAt: string }>>;
}

export function threadTimelineScreenHtml(input: ThreadTimelineModel): string {
  const active = input.active;
  const isRoom = input.isRoom;
  const proto = isFlagEnabled("design2027");
  const todayIso = new Date().toISOString();
  let previousDay = "";
  const messages = input.messages
    .map((m, idx) => {
      const role = m.role === "user" ? "user" : m.role === "assistant" ? "assistant" : "system";
      const isDeleted = Boolean(m.deletedAt);
      const currentDay = dayKey(m.createdAt);
      const divider = currentDay && currentDay !== previousDay ? dayDividerHtml(dayDividerLabel(m.createdAt, todayIso)) : "";
      if (currentDay) previousDay = currentDay;
      if (role === "system" && !isDeleted) {
        return `${divider}<div class="sysline" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}">${esc(m.content)}</div>`;
      }
      const isSelected = !isDeleted && input.selectedMessageId === m.id;
      const attachments = isDeleted ? "" : attachmentsHtml(m.attachments);
      const hasPhoto = !isDeleted && (m.attachments ?? []).some(isImageAttachment);
      const authorName = m.authorName?.trim() || (m.authorId === input.currentUserId ? input.currentUserDisplayName || "Вы" : "Без имени");
      const authorLabel = role === "user" && (isRoom || (m.authorName && m.authorId !== input.currentUserId))
        ? (proto && isRoom ? "" : (proto ? `<div class="who"><b class="msg-author">${esc(authorName)}</b></div>` : `<div class="msg-author">${esc(authorName)}</div>`))
        : "";
      const whoHtml = proto && role === "assistant"
        ? `<div class="who"><b>Гриша</b><span>${esc(fmtSmartDate(m.createdAt))}</span></div>`
        : "";
      // Assistant replies are automatically linked to the user message in storage for
      // threading/evidence; that auto-link must not render as a huge reply banner in chat.
      const quoted = role !== "assistant" && m.replyToMessageId ? input.messages.find((candidate) => candidate.id === m.replyToMessageId) : undefined;
      const quote = role !== "assistant" && m.replyToMessageId
        ? `<div class="reply-quote">${icon("reply")}<span>${esc(quoted ? quoted.content.slice(0, 120) : "сообщение")}</span></div>`
        : "";
      const taskCard = m.ui ? taskCardMessageHtml(m.ui) : "";
      const toolCard = m.ui && !taskCard ? toolCardMessageHtml(m.ui) : "";
      const suggestions = m.ui && !taskCard && !toolCard ? suggestionsMessageHtml(m.ui) : "";
      const widget = taskCard || toolCard || suggestions || (m.ui ? `<div class="griha-ui-mount" data-griha-ui="${esc(JSON.stringify(m.ui))}"></div>` : "");
      const parts = normalizeTranscriptParts(m.parts);
      const partsHtml = parts.length > 0 ? transcriptPartsHtml(parts) : "";
      const replyButton = !isDeleted && (isRoom || role === "user")
        ? `<button type="button" data-action="reply" data-index="${idx}" aria-label="Ответить в ветке" title="Ответить">${icon("reply")}</button>`
        : "";
      const feedbackRating = m.turnId ? input.turnFeedback[m.turnId] : undefined;
      const feedbackButtons = !isDeleted && role === "assistant" && m.turnId
        ? `<button type="button" class="${feedbackRating === 1 ? "active" : ""}" data-action="turn-feedback" data-turn-id="${esc(m.turnId)}" data-rating="1" aria-label="Полезный ответ" title="Хороший ответ">${icon("thumbUp")}</button><button type="button" class="${feedbackRating === -1 ? "active" : ""}" data-action="turn-feedback" data-turn-id="${esc(m.turnId)}" data-rating="-1" aria-label="Неполезный ответ" title="Плохой ответ">${icon("thumbDown")}</button>`
        : "";
      const threadButton = !isDeleted && isRoom && !m.threadRootId
        ? `<button type="button" class="thread-link" data-action="open-thread" data-id="${esc(m.id)}" aria-label="Открыть ветку" title="Ветка">${icon("branch")}${m.replyCount ? ` <span>${m.replyCount}</span>` : ""}</button>`
        : "";
      const selectButton = !isDeleted
        ? `<button type="button" class="msg-select-btn${isSelected ? " active" : ""}" data-action="select-message" data-id="${esc(m.id)}" aria-label="Выбрать сообщение" aria-pressed="${isSelected}" title="Выбрать">${icon("select")}</button>`
        : "";
      const canDelete = !isDeleted && (input.canDeleteAnyMessage || (m.authorId && m.authorId === input.currentUserId));
      const actionBar = isSelected
        ? `<div class="msg-action-bar" role="toolbar" aria-label="Действия с сообщением">${canDelete ? `<button type="button" class="btn small danger" data-action="delete-message" data-id="${esc(m.id)}">${icon("trash")}<span>Удалить</span></button>` : ""}<button type="button" class="btn small sec" data-action="clear-selection" aria-label="Снять выделение">${icon("close")}</button></div>`
        : "";
      const forkButton = !isDeleted && role === "user" && !isRoom
        ? `<button type="button" data-action="fork-message" data-id="${esc(m.id)}" aria-label="Ответвить отсюда" title="Ответвить отсюда">${icon("branch")}</button>`
        : "";
      const shareButton = !isDeleted
        ? `<button type="button" data-action="share-message" data-index="${idx}" aria-label="Поделиться" title="Поделиться">${icon("share")}</button>`
        : "";
      const receiptTicks = isRoom && m.authorId && m.authorId === input.currentUserId
        ? ((input.roomReceipts?.[m.id]?.length ?? 0) > 0 ? ticksHtml("read") : ticksHtml("delivered"))
        : "";
      const metaHtml = proto
        ? `<div class="meta msg-meta"><span class="t">${esc(fmtSmartDate(m.createdAt))}</span>${receiptTicks}<span class="msg-actions">${selectButton}${replyButton}${threadButton}${forkButton}${shareButton}${feedbackButtons}${role === "assistant" ? `<button class="mbtn" type="button" data-action="copy" data-index="${idx}" aria-label="Копировать">${icon("copy")}</button><button class="mbtn" type="button" data-action="speak" data-index="${idx}" aria-label="Озвучить">${icon("speak")}</button>${idx === input.messages.length - 1 && !input.sending ? `<button class="mbtn" type="button" data-action="regenerate" data-id="${esc(m.id)}" aria-label="Повторить ответ">${icon("retry")}</button>` : ""}` : ""}</span></div>`
        : `<div class="msg-meta"><span>${esc(fmtSmartDate(m.createdAt))}</span><span class="msg-actions">${selectButton}${replyButton}${threadButton}${forkButton}${shareButton}${feedbackButtons}${role === "assistant" ? `<button type="button" data-action="copy" data-index="${idx}" aria-label="Копировать">${icon("copy")}</button><button type="button" data-action="speak" data-index="${idx}" aria-label="Озвучить">${icon("speak")}</button>${idx === input.messages.length - 1 && !input.sending ? `<button type="button" data-action="regenerate" data-id="${esc(m.id)}" aria-label="Повторить ответ">${icon("retry")}</button>` : ""}` : ""}</span></div>`;
      if (isDeleted) {
        return `<div class="msg ${role} deleted" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}"><div class="msg-content"><span class="deleted-label">Сообщение удалено</span></div><div class="msg-meta"><span>${esc(fmtSmartDate(m.createdAt))}</span></div></div>`;
      }
      const bodyText = `${partsHtml ? (proto ? `<div class="text">${partsHtml}</div>` : partsHtml) : ""}${!partsHtml && m.content ? (proto ? `<div class="text">${messageTextHtml(m.content)}</div>` : `<span class="msg-text">${messageTextHtml(m.content)}</span>`) : ""}${widget}${m.progressCard ? progressCardHtml(m.progressCard) : ""}${citationsHtml(m.citations)}`;
      const contentHtml = `${authorLabel}${quote}${bodyText}`;
      const photoCaptionHtml = partsHtml
        ? `${authorLabel}${quote}<div class="photo-caption-parts">${partsHtml}</div>${widget}`
        : contentHtml;
      if (hasPhoto) {
        return `${divider}<div class="msg ${role}${m.kind === "reminder" ? " reminder" : ""} media${isSelected ? " selected" : ""}" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}" data-action="select-message" data-id="${esc(m.id)}"><div class="msg-content msg-content-media">${attachments}<div class="photo-overlay">${photoCaptionHtml ? `<div class="photo-caption">${photoCaptionHtml}</div>` : ""}${metaHtml}${actionBar}</div></div></div>`;
      }
      if (proto && isRoom) {
        const own = role === "user" && m.authorId === input.currentUserId;
        const ravi = role === "assistant"
          ? `<div class="orb" aria-hidden="true"></div>`
          : own
            ? ""
            : `<div class="rav" title="${esc(authorName)}" aria-label="${esc(authorName)}">${esc(authorName.trim().slice(0, 1).toUpperCase() || "—")}</div>`;
        const readCount = input.roomReceipts?.[m.id]?.length ?? 0;
        const tick = own
          ? (readCount > 0
            ? `<span class="tick read" aria-label="Прочитано"><svg viewBox="0 0 24 14" aria-hidden="true"><path d="M1 7l4.5 4.5L13 4"/><path d="M8 11.5L14.5 5"/></svg></span>`
            : `<span class="tick pending" aria-label="Отправляется"><svg viewBox="0 0 24 14" aria-hidden="true"><path d="M1 7l4.5 4.5L13 4"/></svg></span>`)
          : "";
        return `${divider}<div class="rm${own ? " own" : ""}${isSelected ? " selected" : ""}" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}" data-action="select-message" data-id="${esc(m.id)}">${ravi}<div class="bub">${quote}${bodyText}${attachments}<div class="under">${esc(formatTime(m.createdAt) || fmtSmartDate(m.createdAt))} ${tick}</div>${metaHtml}${actionBar}</div></div>`;
      }
      if (proto) {
        if (role === "user") {
          return `${divider}<div class="usermsg${m.kind === "reminder" ? " reminder" : ""}${isSelected ? " selected" : ""}" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}" data-action="select-message" data-id="${esc(m.id)}">${quote}${bodyText}${attachments}</div>${metaHtml}${actionBar}`;
        }
        return `${divider}<div class="msg assistant${m.kind === "reminder" ? " reminder" : ""}${isSelected ? " selected" : ""}" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}" data-action="select-message" data-id="${esc(m.id)}"><span class="orb" aria-hidden="true"></span><div class="body">${whoHtml}${authorLabel}${quote}${bodyText}${attachments}${metaHtml}${actionBar}</div></div>`;
      }
      return `${divider}<div class="msg ${role}${m.kind === "reminder" ? " reminder" : ""}${isSelected ? " selected" : ""}" id="msg-${esc(m.id)}" data-message-id="${esc(m.id)}" data-action="select-message" data-id="${esc(m.id)}">${role === "user" ? "" : `<span class="orb orb-sm msg-orb" aria-hidden="true"></span>`}<div class="msg-content${role === "user" ? " usermsg" : " text body"}">${contentHtml}${attachments}</div>${metaHtml}${actionBar}</div>`;
    })
    .join("");
  const streaming = input.sending || input.streamingText
    ? (proto
      ? `<div class="msg assistant streaming" id="streaming-bubble"><span class="orb" aria-hidden="true"></span><div class="body"><div class="who"><b>Гриша</b><span>${input.streamingText ? "печатает…" : "думает…"}</span></div><div class="text"><span id="streaming-text">${esc(input.streamingText)}</span><span class="stream" aria-hidden="true"></span></div><div id="streaming-activity" class="thread-activity">${esc(input.activity ?? "")}</div><div class="meta msg-meta"><span class="t">${input.streamingText ? "печатает…" : "думает…"}</span></div></div></div>`
      : `<div class="msg assistant streaming" id="streaming-bubble"><div class="msg-content text"><span id="streaming-text">${esc(input.streamingText)}</span></div><div id="streaming-activity" class="thread-activity">${esc(input.activity ?? "")}</div><div class="msg-meta"><span>${input.streamingText ? "Гриша печатает…" : "Гриша думает…"}</span></div></div>`)
    : "";
  const approvals = input.approvals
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
  const empty = !input.messages.length && !streaming && !approvals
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
          ${input.onboardingDismissed ? "" : `<div class="thread-onboarding card flat">
            <div class="card-title">С чего начать</div>
            <div class="tiny">1. Спросите Гришу текстом или голосом. 2. Настройте имя, голос и уведомления в «Настройках». 3. Установите приложение на телефон.</div>
            <div class="btn-row" style="margin-top:8px">
              <button class="btn small" type="button" data-action="onboarding-dismiss">Понятно</button>
              <button class="btn small sec" type="button" data-action="go-screen" data-screen="settings">Настройки</button>
            </div>
          </div>`}
        </div>`
    : "";
  const error = input.error ? `<div class="error-banner"><span>${esc(input.error)}</span><button class="btn small sec" type="button" data-action="retry" style="margin-left:8px">Повторить</button></div>` : "";
  const older = isRoom && input.roomHasMore && input.roomBefore
    ? `<div class="row" style="justify-content:center;padding:8px"><button class="btn small sec" type="button" data-action="load-older-room">Загрузить ещё</button></div>`
    : "";
  return `<div id="message-list" class="col message-list">${older}${error}${messages}${approvals}${streaming}${empty}</div>`;
}

export interface RoomMemberRow {
  userId: string;
  displayName?: string;
  role: string;
}

export interface RoomInviteRow {
  id: string;
  role: string;
  usedCount: number;
  maxUses: number;
  expiresAt: string;
  revokedAt?: string;
  url?: string;
}

export interface RoomTelegramBindingRow {
  chatId: string;
  mode: string;
}

export interface RoomPanelModel {
  activeRoomId: string | null;
  panel: "members" | "invite" | "telegram" | null;
  canManageMembers: boolean;
  canManageRoom: boolean;
  /** Defense-in-depth (FU-A-05): рендерер сам решает, показывать ли ссылки-инвайты. */
  canManageInvites?: boolean;
  spaceMembers: RoomMemberRow[];
  roomMembers: RoomMemberRow[];
  telegram: { enabled: boolean; binding: RoomTelegramBindingRow | null } | null;
  invites: RoomInviteRow[];
}

export interface RoomAgentModalModel {
  open: boolean;
  loading: boolean;
  canEdit: boolean;
  roomTitle?: string;
  instructions: string;
  examples: RoomAgentExample[];
  updatedAt?: string | null;
  personaName?: string;
  personaAvatar?: string;
  personaColor?: string;
  personaIcon?: string;
  personaPublic?: boolean;
}

export function roomAgentModalHtml(input: RoomAgentModalModel): string {
  if (!input.open) return "";
  const examples = input.examples
    .map((example, index) => `<div class="room-agent-example">
      <label class="field-label">Когда это бывает</label>
      <input type="text" data-input="room-agent-example-when" data-index="${index}" value="${esc(example.when)}" maxlength="500" placeholder="Например: пришло фото чека" ${input.canEdit ? "" : "readonly"} />
      <label class="field-label" style="margin-top:6px">Что Гриша должен сделать или ответить</label>
      <textarea rows="2" data-input="room-agent-example-answer" data-index="${index}" maxlength="1000" placeholder="Например: проверь дату, сумму и магазин и напиши краткий отчёт" ${input.canEdit ? "" : "readonly"}>${esc(example.answer)}</textarea>
      ${input.canEdit ? `<button class="btn small sec" type="button" data-action="room-agent-remove-example" data-index="${index}">${icon("close")} Удалить пример</button>` : ""}
    </div>`)
    .join("");
  return `<dialog class="ui-sheet modal-card room-agent-card" data-native-dialog data-backdrop="room-agent" data-modal="room-agent" aria-labelledby="room-agent-title">
      <div class="row between"><b id="room-agent-title">Правила Гриши${input.roomTitle ? ` · ${esc(input.roomTitle)}` : ""}</b><button class="icon-btn" type="button" data-action="close-room-agent" aria-label="Закрыть">${icon("close")}</button></div>
      <div class="tiny">Напиши простыми словами, что Гриша должен делать в этой комнате. Правила действуют на все сообщения и фотографии.</div>
      ${input.loading ? `<div class="skeleton"></div><div class="skeleton short"></div>` : `
        ${input.canEdit ? "" : `<div class="card flat" style="margin-top:8px"><div class="tiny">Правила может менять владелец комнаты или администратор пространства. Сейчас режим просмотра.</div></div>`}
        <label class="field-label" for="room-agent-instructions">Главное правило</label>
        <textarea id="room-agent-instructions" rows="5" maxlength="3000" data-input="room-agent-instructions" placeholder="Например: проверяй все фото чеков: дату, сумму, магазин. В ответе давай краткий отчёт." ${input.canEdit ? "" : "readonly"}>${esc(input.instructions)}</textarea>
        <div class="row between" style="margin-top:12px"><b>Персона комнаты</b><span class="tiny">Отображается в шапке и списке комнат</span></div>
        <label class="field-label" for="room-persona-name">Имя персоны</label>
        <input id="room-persona-name" type="text" maxlength="80" data-input="room-agent-persona-name" value="${esc(input.personaName ?? "")}" placeholder="Например: Финансовый контролёр" ${input.canEdit ? "" : "readonly"} />
        <label class="field-label" for="room-persona-avatar">Аватар (URL или эмодзи)</label>
        <input id="room-persona-avatar" type="text" maxlength="500" data-input="room-agent-persona-avatar" value="${esc(input.personaAvatar ?? "")}" placeholder="https://... или 🧾" ${input.canEdit ? "" : "readonly"} />
        <label class="field-label" for="room-persona-color">Цвет (#RRGGBB)</label>
        <input id="room-persona-color" type="text" maxlength="7" data-input="room-agent-persona-color" value="${esc(input.personaColor ?? "")}" placeholder="#3366ff" ${input.canEdit ? "" : "readonly"} />
        <label class="field-label" for="room-persona-icon">Иконка (эмодзи)</label>
        <input id="room-persona-icon" type="text" maxlength="16" data-input="room-agent-persona-icon" value="${esc(input.personaIcon ?? "")}" placeholder="💼" ${input.canEdit ? "" : "readonly"} />
        <label class="row" style="gap:6px;margin-top:8px"><input id="room-persona-public" type="checkbox" data-change="room-agent-persona-public" ${input.personaPublic ? "checked" : ""} ${input.canEdit ? "" : "disabled"} /><span class="tiny">Публичная персона (в каталоге персон)</span></label>
        <div class="row between" style="margin-top:12px;align-items:flex-start;gap:8px">
          <div><b>Примеры</b><div class="tiny">Покажи на примере: когда так бывает и что Гриша должен сделать.</div></div>
          ${input.canEdit && input.examples.length < 5 ? `<button class="btn small sec" type="button" data-action="room-agent-add-example">${icon("plus")} Добавить пример</button>` : ""}
        </div>
        <div class="room-agent-examples">${examples || `<div class="tiny">Примеров пока нет. Можно добавить до 5.</div>`}</div>
        ${input.updatedAt ? `<div class="tiny" style="margin-top:8px">Обновлено: ${esc(fmtDate(input.updatedAt))}</div>` : ""}
        <div class="btn-row" style="margin-top:12px">
          ${input.canEdit ? `<button class="btn" type="button" data-action="save-room-agent">Сохранить правила</button>` : ""}
          <button class="btn small sec" type="button" data-action="close-room-agent">Закрыть</button>
        </div>
      `}
  </dialog>`;
}

export function roomPanelScreenHtml(input: RoomPanelModel): string {
  if (!input.activeRoomId || !input.panel) return "";
  if (input.panel === "members") {
    const canManage = input.canManageMembers;
    const options = input.spaceMembers
      .filter((member) => !input.roomMembers.some((existing) => existing.userId === member.userId))
      .map((member) => `<option value="${esc(member.userId)}">${esc(member.displayName || member.userId)}</option>`)
      .join("");
    return `<section class="card" style="margin:8px 12px">
      <div class="row between"><b>Участники комнаты</b><button class="icon-btn" type="button" data-action="room-panel-close" aria-label="Закрыть панель" title="Закрыть">${icon("close")}</button></div>
      ${input.roomMembers.map((member) => `<div class="kv-line"><span>${esc(member.displayName || member.userId)}</span><span>${esc(member.role)}${canManage && member.role !== "owner" ? ` <button class="btn small sec" data-action="room-member-remove" data-id="${esc(member.userId)}">Удалить</button>` : ""}</span></div>`).join("")}
      ${canManage && options ? `<div class="room-create-row" style="margin-top:8px"><select id="room-member-select">${options}</select><select id="room-member-role"><option value="editor">editor</option><option value="viewer">viewer</option></select><button class="btn small" type="button" data-action="room-member-add">Добавить</button></div>` : ""}
    </section>`;
  }
  if (input.panel === "telegram") {
    const canManage = input.canManageRoom;
    const telegram = input.telegram;
    if (!telegram?.enabled) {
      return `<section class="card" style="margin:8px 12px">
        <div class="row between"><b>Telegram</b><button class="icon-btn" type="button" data-action="room-panel-close" aria-label="Закрыть панель" title="Закрыть">${icon("close")}</button></div>
        <div class="muted" style="margin-top:8px">Интеграция с Telegram выключена на сервере (нужен GRIHA_ROOM_TELEGRAM_SYNC=1).</div>
      </section>`;
    }
    const binding = telegram.binding;
    return `<section class="card" style="margin:8px 12px">
      <div class="row between"><b>Telegram</b><button class="icon-btn" type="button" data-action="room-panel-close" aria-label="Закрыть панель" title="Закрыть">${icon("close")}</button></div>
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
  if (input.panel !== "invite") return "";
  const canInvite = input.canManageInvites === true;
  if (!canInvite) return "";
  return `<section class="card" style="margin:8px 12px">
    <div class="row between"><b>Приглашения</b><button class="icon-btn" type="button" data-action="room-panel-close" aria-label="Закрыть панель" title="Закрыть">${icon("close")}</button></div>
    ${canInvite ? `<div class="room-create-row" style="margin-top:8px"><select id="room-invite-role"><option value="editor">editor</option><option value="viewer">viewer</option></select><input id="room-invite-max" type="number" min="1" value="1" style="max-width:90px" /><button class="btn small" type="button" data-action="room-invite-create">Создать ссылку</button></div>` : ""}
    ${input.invites.map((invite) => `<div class="kv-line"><span>${esc(invite.role)} · ${invite.usedCount}/${invite.maxUses} · до ${esc(fmtDate(invite.expiresAt))}${invite.revokedAt ? " · отозвано" : ""}</span><span>${invite.url ? `<code>${esc(invite.url)}</code>` : ""}${!invite.revokedAt ? ` <button class="btn small sec" data-action="room-invite-revoke" data-id="${esc(invite.id)}">Отозвать</button>` : ""}</span></div>`).join("")}
  </section>`;
}

export interface RoomThreadModel {
  thread: { rootId: string; root: ThreadChatMessage | null; replies: ThreadChatMessage[] } | null;
  currentUserId: string | undefined;
  currentUserDisplayName: string | undefined;
  selectedMessageId?: string | null;
  canDeleteAnyMessage?: boolean;
}

export function roomThreadScreenHtml(input: RoomThreadModel): string {
  const thread = input.thread;
  if (!thread) return "";
  const renderMessage = (m: ThreadChatMessage, root = false): string => {
    const isDeleted = Boolean(m.deletedAt);
    const attachments = isDeleted ? "" : attachmentsHtml(m.attachments);
    const hasPhoto = !isDeleted && (m.attachments ?? []).some(isImageAttachment);
    const isSelected = !isDeleted && input.selectedMessageId === m.id;
    const author = m.authorName?.trim() || (m.role === "assistant" ? "Гриша" : m.authorId === input.currentUserId ? input.currentUserDisplayName || "Вы" : "Без имени");
    const selectButton = !isDeleted
      ? `<button type="button" class="msg-select-btn${isSelected ? " active" : ""}" data-action="select-message" data-id="${esc(m.id)}" aria-label="Выбрать сообщение" aria-pressed="${isSelected}" title="Выбрать">${icon("select")}</button>`
      : "";
    const canDelete = !isDeleted && (input.canDeleteAnyMessage || (m.authorId && m.authorId === input.currentUserId));
    const actionBar = isSelected
      ? `<div class="msg-action-bar" role="toolbar" aria-label="Действия с сообщением">${canDelete ? `<button type="button" class="btn small danger" data-action="delete-message" data-id="${esc(m.id)}">${icon("trash")}<span>Удалить</span></button>` : ""}<button type="button" class="btn small sec" data-action="clear-selection" aria-label="Снять выделение">${icon("close")}</button></div>`
      : "";
    const authorLine = `<div class="thread-author-row"><div class="tiny thread-author"><span class="thread-author-name">${esc(author)}</span><span class="thread-author-date"> · ${esc(fmtDate(m.createdAt))}</span></div>${selectButton}</div>`;
    const parts = normalizeTranscriptParts(m.parts);
    const partsHtml = parts.length > 0 ? transcriptPartsHtml(parts) : "";
    const widget = m.ui ? `<div class="griha-ui-mount" data-griha-ui="${esc(JSON.stringify(m.ui))}"></div>` : "";
    const contentHtml = `${partsHtml}${!partsHtml && m.content ? esc(m.content) : ""}${widget}${m.progressCard ? progressCardHtml(m.progressCard) : ""}${citationsHtml(m.citations)}`;
    const photoCaptionHtml = partsHtml ? `<div class="photo-caption-parts">${partsHtml}</div>${widget}` : contentHtml;
    if (isDeleted) {
      return `<div class="thread-msg ${root ? "root" : ""} deleted">${authorLine}<div class="deleted-label">Сообщение удалено</div></div>`;
    }
    if (hasPhoto) {
      return `<div class="thread-msg ${root ? "root" : ""} media${isSelected ? " selected" : ""}" data-action="select-message" data-id="${esc(m.id)}">${authorLine}<div class="thread-media-wrap">${attachments}<div class="photo-overlay">${photoCaptionHtml ? `<div class="photo-caption">${photoCaptionHtml}</div>` : ""}<div class="msg-meta"><span></span></div>${actionBar}</div></div></div>`;
    }
    return `<div class="thread-msg ${root ? "root" : ""}${isSelected ? " selected" : ""}" data-action="select-message" data-id="${esc(m.id)}">${authorLine}<div class="thread-msg-content">${contentHtml}</div>${attachments}${actionBar}</div>`;
  };
  const replies = thread.replies.length
    ? thread.replies.map((m) => renderMessage(m, false)).join("")
    : `<div class="tiny" style="padding:12px 0">Ответов пока нет. Напишите первый ответ ниже.</div>`;
  return `<section class="room-thread-panel room" aria-label="Ветка обсуждения">
    <header class="room-thread-head room-head">
      <div><b>Ветка</b><div class="tiny">${thread.replies.length} ${thread.replies.length === 1 ? "ответ" : "ответов"}</div></div>
      <button class="icon-btn" type="button" data-action="close-thread" aria-label="Закрыть ветку">${icon("close")}</button>
    </header>
    <div class="room-thread-body rmessages">
      ${thread.root ? renderMessage(thread.root, true) : ""}
      <div class="thread-replies">${replies}</div>
    </div>
  </section>`;
}
