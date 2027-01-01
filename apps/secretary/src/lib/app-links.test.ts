import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarRangeFor, isValidDate, parseAppLink, resolveChatOpen } from "./app-links.js";

test("parseAppLink: календарь с валидной датой и без", () => {
  assert.deepEqual(parseAppLink("/calendar", "?d=2026-12-31", ""), { screen: "calendar", date: "2026-12-31" });
  assert.deepEqual(parseAppLink("/calendar", "?d=2026-13-99", ""), { screen: "calendar" });
  assert.deepEqual(parseAppLink("/calendar", "", "#/calendar?d=2027-01-05"), { screen: "calendar", date: "2027-01-05" });
  assert.deepEqual(parseAppLink("/calendar", "?d=2026-02-30", ""), { screen: "calendar" });
});

test("parseAppLink: task/chat/rooms/нечто", () => {
  assert.deepEqual(parseAppLink("/task/t-1", "", ""), { screen: "tasks", taskId: "t-1" });
  assert.deepEqual(parseAppLink("/chat", "", ""), { screen: "chat" });
  assert.deepEqual(parseAppLink("/chat/c1", "", ""), { screen: "chat", conversationId: "c1" });
  assert.deepEqual(parseAppLink("/rooms/r1", "", ""), { screen: "rooms", roomId: "r1" });
  assert.equal(parseAppLink("/nope", "", ""), null);
  assert.equal(parseAppLink("/task/%20%20", "", ""), null);
});

test("isValidDate и calendarRangeFor", () => {
  assert.equal(isValidDate("2026-12-31"), true);
  assert.equal(isValidDate("2026-13-01"), false);
  assert.equal(isValidDate(null), false);
  assert.deepEqual(calendarRangeFor("2026-12-31"), { from: "2026-12-28", to: "2027-01-03" });
});

test("resolveChatOpen: личный чат и комната", () => {
  assert.deepEqual(resolveChatOpen("grisha", "grisha"), { screen: "chat", conversationId: null, activeRoomId: null });
  assert.deepEqual(resolveChatOpen("room", "r1"), { screen: "chat", conversationId: null, activeRoomId: "r1", openRoomId: "r1" });
});

test("parseAppLink: AUD-02 — префикс /app и все имена экранов", () => {
  assert.deepEqual(parseAppLink("/app/tasks", "", ""), { screen: "tasks" });
  assert.deepEqual(parseAppLink("/app/artifacts", "", ""), { screen: "artifacts" });
  assert.deepEqual(parseAppLink("/app/settings", "", ""), { screen: "settings" });
  assert.deepEqual(parseAppLink("/app/calendar", "?d=2026-12-31", ""), { screen: "calendar", date: "2026-12-31" });
  assert.deepEqual(parseAppLink("/app/task/t-1", "", ""), { screen: "tasks", taskId: "t-1" });
  assert.deepEqual(parseAppLink("/app/chat/c1", "", ""), { screen: "chat", conversationId: "c1" });
  assert.deepEqual(parseAppLink("/app/rooms/r1", "", ""), { screen: "rooms", roomId: "r1" });
  assert.deepEqual(parseAppLink("/app/tasks", "", "#/tasks"), { screen: "tasks" });
  assert.equal(parseAppLink("/app/", "", ""), null);
  assert.equal(parseAppLink("/app/nope", "", ""), null);
  assert.equal(parseAppLink("/app/tasks/extra", "", ""), null);
  assert.equal(parseAppLink("/nope", "", ""), null);
});
