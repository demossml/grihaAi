import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mergeComposerQueue } from "./composer-parts.js";
import { threadComposerScreenHtml } from "../screens/thread.js";

describe("G5-21 composer queue helpers", () => {
  it("merges queued messages and marks first send as send-now", () => {
    assert.deepEqual(mergeComposerQueue([], "первое"), { queued: ["первое"], sendNow: true });
    assert.deepEqual(mergeComposerQueue(["первое"], "второе"), { queued: ["первое", "второе"], sendNow: false });
    assert.deepEqual(mergeComposerQueue(["первое"], "  "), { queued: ["первое"], sendNow: false });
  });

  it("renders queued count plaque with send-now action", () => {
    const html = threadComposerScreenHtml({
      viewer: false,
      activeRoomId: null,
      roomCanReply: true,
      roomArchived: false,
      sending: true,
      turnId: "t1",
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
      queuedCount: 2,
      queueMode: "collect",
    });
    assert.match(html, /В очереди: 2/);
    assert.match(html, /data-action="queue-send-now"/);
    assert.match(html, /Режим очереди: собирать/);
  });
});
