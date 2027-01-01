import { test } from "node:test";
import assert from "node:assert/strict";
import { threadTimelineScreenHtml } from "./thread.js";

const base = {
  active: { id: "room1", title: "Атлас", roomKey: "room1", kind: "group" as const, updatedAt: "2026-12-31T09:00:00.000Z" },
  isRoom: true,
  messages: [{ id: "m1", role: "user" as const, content: "Привет", createdAt: "2026-12-31T09:00:00.000Z", authorId: "u1" }],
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
};

test("receipts: своё сообщение комнаты показывает доставлено без отметок и прочитано при наличии receipt", () => {
  const sent = threadTimelineScreenHtml(base);
  assert.match(sent, /class="tick pending" aria-label="Отправляется"/);
  const read = threadTimelineScreenHtml({ ...base, roomReceipts: { m1: [{ userId: "u2", readAt: "2026-12-31T09:01:00.000Z" }] } });
  assert.match(read, /class="tick read" aria-label="Прочитано"/);
  const other = threadTimelineScreenHtml({ ...base, currentUserId: "u2" });
  assert.doesNotMatch(other, /class="tick read"/);
});
