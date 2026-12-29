import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { threadTimelineScreenHtml, threadComposerScreenHtml, type ThreadTimelineModel } from "./screens/thread.js";

const threadSource = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "screens/thread.ts"), "utf8");

describe("V4-11 / W6-12 safeUrl on all href/src in thread", () => {
  it("no raw template href/src left without safeUrl in thread.ts", () => {
    const attrs = [...threadSource.matchAll(/(?<![-\w])(?:href|src|poster)="\$\{esc\(([^}]*)\)\}"/g)];
    for (const match of attrs) {
      assert.match(match[1] ?? "", /safeUrl\(/, `attribute without safeUrl: ${match[0]}`);
    }
  });

  it("sanitizes attachment chip, pdf thumb, share telegram and pending thumb urls", () => {
    const timeline = threadTimelineScreenHtml({
      active: undefined,
      isRoom: false,
      sending: false,
      streamingText: "",
      activity: null,
      approvals: [],
      turnFeedback: {},
      currentUserId: "u1",
      currentUserDisplayName: "U",
      roomHasMore: false,
      roomBefore: null,
      error: null,
      onboardingDismissed: true,
      canDeleteAnyMessage: false,
      messages: [
        {
          id: "m1",
          role: "assistant",
          content: "files",
          createdAt: "2026-12-30T10:00:00.000Z",
          attachments: [
            { id: "a1", name: "evil.txt", url: "javascript:alert(1)" },
            { id: "a2", name: "doc.pdf", mime: "application/pdf", pageCount: 1, url: "data:text/html,<script>alert(1)</script>" },
            { id: "a3", name: "ok.txt", url: "https://example.test/file.txt" },
          ],
        },
      ],
    } as unknown as ThreadTimelineModel);
    assert.equal(timeline.includes("javascript:"), false);
    assert.equal(timeline.includes("data:text/html"), false);
    assert.match(timeline, /href="https:\/\/example\.test\/file\.txt"/);

    const composer = threadComposerScreenHtml({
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
      voiceTimerLabel: "",
      continuousVoiceActive: false,
      continuousVoiceAvailable: false,
      voiceActive: false,
      composerText: "",
      pendingAttachments: [{ id: "p1", name: "pic.png", mime: "image/png", url: "javascript:alert(1)" }],
      shareInviteUrl: "https://app.example/app/#invite=x",
      shareTelegramUrl: "javascript:alert(2)",
      replyToPreview: null,
      roomThread: false,
      slashHelp: false,
      online: true,
      outboxCount: 0,
      modelLabel: "test",
      isGroup: false,
      dialogueMode: "auto",
      realtimeVoice: false,
      liveApproval: null,
      liveToolStatus: null,
      liveArtifact: null,
      liveDiagnostics: [],
      liveDiagnosticsCount: 0,
      attachmentsUploading: false,
      noteCameraOpen: false,
      noteRecordingKind: null,
      noteCameraFacing: "user",
      noteVideoAvailable: false,
      noteVoiceAvailable: false,
      noteHoldHint: null,
      noteElapsedMs: 0,
      microphoneError: null,
      streaming: false,
      disabled: false,
    } as unknown as Parameters<typeof threadComposerScreenHtml>[0]);
    assert.equal(composer.includes("javascript:"), false);
  });
});
