import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { roomAgentModalHtml, roomThreadScreenHtml, threadComposerScreenHtml, threadTimelineScreenHtml, type ThreadAttachment } from "./thread.js";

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
    assert.match(html, /src="\/api\/app\/attachments\/1"/);
    assert.equal(html.includes("/api/app/attachments/1?variant=thumb"), false);
    assert.equal((html.match(/class="msg-image"/g) ?? []).length, 1);
    assert.match(html, /attachment-chip[^>]*>icon\.svg/);
    assert.match(html, /attachment-chip[^>]*>photo\.heic/);
    assert.equal(html.includes("/api/app/attachments/2?variant=thumb"), false);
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
});
