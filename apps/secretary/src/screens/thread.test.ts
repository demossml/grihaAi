import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { roomAgentModalHtml, roomPanelScreenHtml, roomThreadScreenHtml, threadAppBarScreenHtml, threadComposerScreenHtml, threadTimelineScreenHtml, type RoomPanelModel, type ThreadAttachment } from "./thread.js";

function renderAttachments(attachments: ThreadAttachment[]): string {
  return roomThreadScreenHtml({
    thread: {
      rootId: "root",
      root: { id: "root", role: "user", content: "", createdAt: "2026-01-01T00:00:00.000Z", attachments },
      replies: [],
    },
    currentUserId: undefined,
    currentUserDisplayName: undefined,
  });
}

describe("thread image rendering", () => {
  it("renders only inline-safe images as img and keeps svg/heic as files", () => {
    const html = renderAttachments([
      { id: "1", name: "photo.jpg", kind: "image", mime: "image/jpeg", url: "/api/app/attachments/1", width: 10, height: 20 },
      { id: "2", name: "icon.svg", kind: "image", mime: "image/svg+xml", url: "/api/app/attachments/2" },
      { id: "3", name: "photo.heic", kind: "image", mime: "image/heic", url: "/api/app/attachments/3" },
    ]);
    assert.match(html, /<img class="msg-image" width="10" height="20"/);
    assert.match(html, /data-src="\/api\/app\/attachments\/1"/);
    assert.match(html, /src="\/api\/app\/attachments\/1\?variant=thumb"/);
    assert.equal((html.match(/class="msg-image"/g) ?? []).length, 1);
    assert.match(html, /attachment-chip[^>]*>icon\.svg/);
    assert.match(html, /attachment-chip[^>]*>photo\.heic/);
    assert.equal(html.includes("/api/app/attachments/2?variant=thumb"), false);
  });

  it("shows sender names clearly in room messages and thread panel", () => {
    const base = {
      active: { id: "c1", title: "Комната", kind: "group" } as never,
      isRoom: true,
      sending: false,
      streamingText: "",
      activity: null,
      approvals: [],
      turnFeedback: {},
      currentUserId: "me",
      currentUserDisplayName: "Я",
      roomHasMore: false,
      roomBefore: null,
      error: null,
      onboardingDismissed: true,
      canDeleteAnyMessage: false,
    };
    const timeline = threadTimelineScreenHtml({
      ...base,
      messages: [
        { id: "m1", role: "user", content: "Привет", createdAt: "2026-01-01T00:00:00.000Z", authorId: "u1", authorName: "Алиса" },
        { id: "m2", role: "user", content: "Привет!", createdAt: "2026-01-01T00:00:01.000Z", authorId: "u2" },
      ],
    });
    assert.match(timeline, /class="rav" title="Алиса" aria-label="Алиса">А</);
    assert.match(timeline, /class="rav" title="Без имени" aria-label="Без имени">Б</);
    assert.equal(timeline.includes("Сотрудник"), false);
    assert.equal(timeline.includes("color:var(--muted-foreground)"), false);

    const thread = roomThreadScreenHtml({
      thread: {
        rootId: "m1",
        root: { id: "m1", role: "user", content: "Корень", createdAt: "2026-01-01T00:00:00.000Z", authorId: "u1", authorName: "Алиса" },
        replies: [
          { id: "m2", role: "user", content: "Ответ", createdAt: "2026-01-01T00:00:01.000Z", authorId: "u2", authorName: "Борис" },
        ],
      },
      currentUserId: "me",
      currentUserDisplayName: "Я",
    });
    assert.match(thread, /class="thread-author-name">Алиса</);
    assert.match(thread, /class="thread-author-name">Борис</);
    assert.equal(thread.includes("Сотрудник"), false);
  });

  it("hides auto-generated reply quotes on assistant replies but keeps explicit user replies", () => {
    const html = threadTimelineScreenHtml({
      active: { id: "c1", title: "Chat", kind: "direct" } as never,
      isRoom: false,
      messages: [
        { id: "u1", role: "user", content: "Вопрос", createdAt: "2026-01-01T00:00:00.000Z", authorId: "u1" },
        { id: "a1", role: "assistant", content: "Ответ", replyToMessageId: "u1", createdAt: "2026-01-01T00:00:01.000Z" },
        { id: "u2", role: "user", content: "Уточнение", replyToMessageId: "a1", createdAt: "2026-01-01T00:00:02.000Z", authorId: "u1" },
      ],
      sending: false,
      streamingText: "",
      activity: null,
      approvals: [],
      turnFeedback: {},
      currentUserId: "u1",
      currentUserDisplayName: "User",
      roomHasMore: false,
      roomBefore: null,
      error: null,
      onboardingDismissed: true,
      canDeleteAnyMessage: false,
    });
    const replyQuotes = html.match(/<div class="reply-quote">.*?<\/div>/g) ?? [];
    assert.equal(replyQuotes.length, 1);
    assert.match(replyQuotes[0]!, /Ответ/);
    assert.doesNotMatch(replyQuotes[0]!, /Вопрос/);
  });

  it("renders room agent rules modal in edit and read-only modes", () => {
    const editable = roomAgentModalHtml({
      open: true,
      loading: false,
      canEdit: true,
      instructions: "Проверяй фото чеков",
      examples: [{ when: "Пришло фото чека", answer: "Напиши краткий отчёт" }],
    });
    assert.match(editable, /Сохранить правила/);
    assert.match(editable, /data-action="room-agent-add-example"/);
    assert.equal(editable.includes("readonly"), false);
    assert.match(editable, /Пришло фото чека/);
    const readonly = roomAgentModalHtml({
      open: true,
      loading: false,
      canEdit: false,
      instructions: "Правило",
      examples: [],
    });
    assert.equal(readonly.includes("save-room-agent"), false);
    assert.match(readonly, /readonly/);
    assert.equal(roomAgentModalHtml({ open: false, loading: false, canEdit: false, instructions: "", examples: [] }), "");
  });

  it("shows delete only for the selected message", () => {
    const base = {
      thread: {
        rootId: "root",
        root: { id: "root", role: "user" as const, content: "hi", createdAt: "2026-01-01T00:00:00.000Z", authorId: "u1" },
        replies: [],
      },
      currentUserId: "u1",
      currentUserDisplayName: "User",
      canDeleteAnyMessage: false,
    };
    const unselected = roomThreadScreenHtml(base);
    assert.equal(unselected.includes('data-action="delete-message"'), false);
    assert.match(unselected, /data-action="select-message"/);
    const selected = roomThreadScreenHtml({ ...base, selectedMessageId: "root" });
    assert.match(selected, /class="thread-msg root selected"/);
    assert.match(selected, /data-action="delete-message"[^>]*data-id="root"/);
  });

  it("shows pending preview only for inline-safe images", () => {
    const html = threadComposerScreenHtml({
      viewer: false,
      activeRoomId: null,
      roomCanReply: true,
      roomArchived: false,
      sending: false,
      turnId: null,
      recording: false,
      voiceTranscribing: false,
      liveVoice: false,
      liveStatus: "idle",
      livePartial: "",
      liveMicLevel: 0,
      liveHalfDuplex: false,
      voiceTimerLabel: "0:00",
      continuousVoiceActive: false,
      continuousVoiceAvailable: false,
      voiceActive: false,
      composerText: "",
      pendingAttachments: [
        { id: "1", name: "icon.svg", kind: "image", mime: "image/svg+xml", url: "/api/app/attachments/1" },
        { id: "2", name: "photo.png", kind: "image", mime: "image/png", url: "/api/app/attachments/2" },
      ],
      shareInviteUrl: null,
      shareTelegramUrl: null,
      replyToPreview: null,
      roomThread: false,
      slashHelp: false,
      microphoneError: null,
      outboxCount: 0,
      online: true,
      isGroup: false,
      isRoom: false,
      dialogueMode: "auto",
      realtimeVoice: false,
      modelLabel: "test",
    });
    assert.equal((html.match(/class="pending-thumb"/g) ?? []).length, 1);
    assert.match(html, /photo\.png/);
    assert.match(html, /icon\.svg/);
  });

  it("renders voice notes and video circles with playback, waveform, transcript and mute controls", () => {
    const voiceHtml = renderAttachments([
      {
        id: "voice1",
        name: "voice.m4a",
        kind: "audio",
        mime: "audio/mp4",
        url: "/api/app/attachments/voice1",
        noteType: "voice_note",
        durationMs: 12_000,
        waveform: [10, 40, 80, 30, 60],
        processingStatus: "ready",
        transcriptStatus: "ready",
        transcript: "напомни завтра",
      },
    ]);
    assert.match(voiceHtml, /class="voice-note"/);
    assert.match(voiceHtml, /id="note-media-voice1"/);
    assert.match(voiceHtml, /data-action="note-toggle"/);
    assert.match(voiceHtml, /data-action="note-seek"/);
    assert.match(voiceHtml, /data-action="note-speed"/);
    assert.match(voiceHtml, /data-action="note-transcript"/);
    assert.match(voiceHtml, /0:12/);
    assert.match(voiceHtml, /напомни завтра/);
    assert.equal(voiceHtml.includes("attachment-chip"), false);

    const videoHtml = renderAttachments([
      {
        id: "circle1",
        name: "circle.mp4",
        kind: "video",
        mime: "video/mp4",
        url: "/api/app/attachments/circle1",
        noteType: "video_note",
        durationMs: 8_000,
        processingStatus: "ready",
        transcriptStatus: "none",
      },
    ]);
    assert.match(videoHtml, /class="video-note"/);
    assert.match(videoHtml, /id="note-media-circle1"/);
    assert.match(videoHtml, /poster="\/api\/app\/attachments\/circle1\?variant=thumb"/);
    assert.match(videoHtml, /class="video-note-ring-progress"/);
    assert.match(videoHtml, /data-action="note-mute"/);
    assert.match(videoHtml, /data-action="note-transcribe"/);
    assert.match(videoHtml, /0:08/);

    const processing = renderAttachments([
      { id: "p1", name: "voice.m4a", kind: "audio", mime: "audio/mp4", url: "/api/app/attachments/p1", noteType: "voice_note", processingStatus: "processing" },
    ]);
    assert.match(processing, /note-processing/);
    assert.match(processing, /Обрабатываю/);
    const failed = renderAttachments([
      { id: "f1", name: "voice.m4a", kind: "audio", mime: "audio/mp4", url: "/api/app/attachments/f1", noteType: "voice_note", processingStatus: "failed" },
    ]);
    assert.match(failed, /note-processing failed/);
  });

  it("renders voice/video note buttons and recording stages in the composer", () => {
    const base = {
      viewer: false,
      activeRoomId: null,
      roomCanReply: true,
      roomArchived: false,
      sending: false,
      turnId: null,
      recording: false,
      voiceTranscribing: false,
      liveVoice: false,
      liveStatus: "idle" as const,
      livePartial: "",
      liveMicLevel: 0,
      liveHalfDuplex: false,
      voiceTimerLabel: "0:00",
      continuousVoiceActive: false,
      continuousVoiceAvailable: false,
      voiceActive: false,
      composerText: "",
      pendingAttachments: [],
      shareInviteUrl: null,
      shareTelegramUrl: null,
      replyToPreview: null,
      roomThread: false,
      slashHelp: false,
      microphoneError: null,
      outboxCount: 0,
      online: true,
      isGroup: false,
      isRoom: false,
      dialogueMode: "auto",
      realtimeVoice: false,
      modelLabel: "test",
    };
    const composer = threadComposerScreenHtml({ ...base, noteVoiceAvailable: true, noteVideoAvailable: true });
    assert.match(composer, /id="send-btn"[^>]*data-action="send-message"/);
    assert.match(composer, /id="send-btn"[^>]*data-mode="send"/);
    assert.match(composer, /data-action="send-message"/);
    assert.match(composer, /data-action="record-video-note"/);
    assert.match(composer, /class="record-btn voice-input-btn[^"]*"[^>]*data-action="toggle-voice"/);
    assert.match(composer, /data-action="toggle-voice"[^>]*aria-label="Голосовой ввод в текст"/);
    assert.equal(composer.includes('data-action="hold-voice-note"'), false);
    assert.equal(composer.includes('data-action="record-voice-note"'), false);

    const voiceOnly = threadComposerScreenHtml({ ...base, noteVoiceAvailable: true, noteVideoAvailable: false });
    assert.match(voiceOnly, /id="send-btn"[^>]*data-action="send-message"/);
    assert.match(voiceOnly, /data-action="toggle-voice"/);
    assert.equal(voiceOnly.includes("record-video-note"), false);

    const withText = threadComposerScreenHtml({ ...base, noteVoiceAvailable: true, composerText: "Привет" });
    assert.match(withText, /id="send-btn"[^>]*data-action="send-message"/);
    assert.match(withText, /id="send-btn"[^>]*data-mode="send"/);
    assert.match(withText, /data-action="toggle-voice"/);

    const noVoiceNotes = threadComposerScreenHtml({ ...base, noteVoiceAvailable: false, noteVideoAvailable: false });
    assert.match(noVoiceNotes, /id="send-btn"[^>]*disabled/);
    assert.equal(noVoiceNotes.includes('voice-hold'), false);

    const camera = threadComposerScreenHtml({ ...base, noteCameraOpen: true, noteCameraFacing: "user", noteElapsedMs: 0 });
    assert.match(camera, /id="note-camera-preview"/);
    assert.match(camera, /data-action="note-camera-start"/);
    assert.match(camera, /data-action="note-camera-switch"/);
    assert.match(camera, /data-action="note-cancel"/);

    const recording = threadComposerScreenHtml({ ...base, noteRecordingKind: "voice_note", noteElapsedMs: 5000, noteHoldHint: "Отпустите — отправить" });
    assert.match(recording, /id="note-timer">0:05</);
    assert.match(recording, /data-action="note-stop"/);
    assert.match(recording, /data-action="note-cancel"/);
    assert.match(recording, /id="note-hold-hint">Отпустите — отправить</);
  });
});

describe("W6-13 FU-A-04 room thread rich content", () => {
  it("renders parts in a room thread message", () => {
    const withParts = roomThreadScreenHtml({
      thread: {
        rootId: "root",
        root: { id: "root", role: "assistant", content: "", createdAt: "2026-01-01T00:00:00.000Z", parts: [{ type: "text", id: "p1", text: "hi from parts" }], ui: { type: "card" } },
        replies: [],
      },
      currentUserId: undefined,
      currentUserDisplayName: undefined,
    });
    assert.match(withParts, /hi from parts/);
    assert.match(withParts, /griha-ui-mount/);

    const plain = roomThreadScreenHtml({
      thread: { rootId: "root", root: { id: "root", role: "assistant", content: "plain text", createdAt: "2026-01-01T00:00:00.000Z" }, replies: [] },
      currentUserId: undefined,
      currentUserDisplayName: undefined,
    });
    assert.match(plain, /plain text/);
  });
});

function roomPanelModelFixture(overrides: Partial<RoomPanelModel> = {}): RoomPanelModel {
  return {
    activeRoomId: "room-1",
    panel: "invite",
    canManageMembers: true,
    canManageRoom: false,
    spaceMembers: [],
    roomMembers: [],
    telegram: null,
    invites: [
      { id: "inv-1", role: "editor", usedCount: 0, maxUses: 1, expiresAt: "2026-12-31T00:00:00.000Z", url: "https://app.example.com/invite/secret-token" },
    ],
    ...overrides,
  };
}

describe("room panel invites defense-in-depth", () => {
  it("renders no invite links when canManageInvites is not granted", () => {
    const html = roomPanelScreenHtml(roomPanelModelFixture());
    assert.equal(html, "");
    assert.doesNotMatch(html, /invite\/secret-token/);
  });

  it("renders invite links for a caller with canManageInvites", () => {
    const html = roomPanelScreenHtml(roomPanelModelFixture({ canManageInvites: true }));
    assert.match(html, /invite\/secret-token/);
    assert.match(html, /data-action="room-invite-create"/);
  });
});


describe("G5-19/G5-33 chat menu UI", () => {
  it("renders fork, temporary and intent menu entries", () => {
    const html = threadAppBarScreenHtml({
      conv: { id: "c1", title: "Чат", channel: "pwa", kind: "personal", permissionMode: "ask", queueMode: "collect", ephemeral: true, updatedAt: "2026-01-01T00:00:00.000Z" },
      conversations: [],
      conversationId: "c1",
      activeRoomId: null,
      chatMenuOpen: true,
      roomPanel: null,
      roomAgentOpen: false,
      canInvite: false,
      theme: "light",
      installAvailable: false,
      modelLabel: "test",
      permissionMode: "ask",
    });
    assert.match(html, /Временный/);
    assert.match(html, /data-action="open-intents"/);
    assert.match(html, /data-action="open-chat-bulk"/);
    assert.match(html, /data-change="queue-mode"/);
    assert.match(html, /data-action="new-temporary-chat"/);
  });

  it("renders fork action on user messages", () => {
    const html = threadTimelineScreenHtml({
      active: { id: "c1", channel: "pwa", kind: "personal", updatedAt: "2026-01-01T00:00:00.000Z" },
      isRoom: false,
      messages: [{ id: "m1", role: "user", content: "Привет", createdAt: "2026-01-01T00:00:00.000Z" }],
      sending: false,
      streamingText: "",
      activity: null,
      approvals: [],
      turnFeedback: {},
      currentUserId: "u1",
      currentUserDisplayName: "Я",
      roomHasMore: false,
      roomBefore: null,
      error: null,
      onboardingDismissed: true,
      canDeleteAnyMessage: false,
    });
    assert.match(html, /data-action="fork-message" data-id="m1"/);
  });
});
