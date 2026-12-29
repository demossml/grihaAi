import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { threadTimelineScreenHtml, type ThreadTimelineModel } from "./screens/thread.js";

describe("V4-37 photo caption wrapper for HTML parts", () => {
  it("wraps transcript parts in a dedicated photo-caption-parts block", () => {
    const html = threadTimelineScreenHtml({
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
          content: "caption",
          createdAt: "2026-12-30T10:00:00.000Z",
          attachments: [{ id: "img1", name: "photo.jpg", mime: "image/jpeg", url: "/api/app/attachments/img1" }],
          parts: [{ type: "text", id: "p1", text: "structured part" }],
        },
      ],
    } as unknown as ThreadTimelineModel);
    assert.match(html, /class="photo-caption-parts"/);
    assert.match(html, /structured part/);
  });
});
