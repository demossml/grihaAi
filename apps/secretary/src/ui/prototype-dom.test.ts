/** DOM-контракт 2027: проверяет, что рендереры отдают структуру классов прототипа v9. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarScreenHtml } from "../screens/calendar.js";
import { designGalleryScreenHtml } from "../screens/design.js";
import { roomsMobileHtml, roomsScreenHtml, type RoomsScreenModel } from "../screens/rooms.js";
import { tasksScreenHtml } from "../screens/tasks.js";
import { threadAppBarScreenHtml, threadComposerScreenHtml, threadTimelineScreenHtml } from "../screens/thread.js";
import { chatsColumnHtml } from "./chats-column.js";
import { mobileNavHtml } from "./calendar-view.js";

const room: RoomsScreenModel = {
  spaces: [{ id: "s1", name: "Business", icon: "🏠", role: "space_owner" }],
  activeSpaceId: "s1",
  spacesLoading: false,
  rooms: [{ id: "r1", title: "Атлас · запуск", type: "group", postingMode: "all_members", updatedAt: "2026-12-31T09:00:00.000Z", lastMessage: { preview: "Бюджет согласовали" }, unreadCount: 2 }],
  spaceMembers: [],
  currentUserId: "u1",
  createRoomOpen: false,
  createRoomMode: "group",
  canManage: true,
  query: "",
};

test("DOM v9: колонка чатов — .chats > .chats-head/.chats-search/.chats-list/.chats-foot", () => {
  const html = chatsColumnHtml([{ id: "grisha", kind: "grisha", title: "Гриша", preview: "Привет", time: "", unread: 0 }], {});
  assert.match(html, /<aside class="chats"/);
  assert.match(html, /class="chats-head"/);
  assert.match(html, /class="chats-search"><svg/);
  assert.match(html, /class="chats-list" id="chats-list-2027"/);
  assert.match(html, /class="chats-foot".*class="btn sec chats-new"/s);
  assert.doesNotMatch(html, /ph-chats/);
});

test("DOM v9: десктоп-комнаты и мобильные комнаты используют .chats/.ph-*", () => {
  const desktop = roomsScreenHtml(room);
  assert.match(desktop, /class="screen rooms-screen rooms-page rooms-full"/);
  assert.match(desktop, /class="chats-search rooms-search-wrap"><svg/);
  // AUD-14: тулбар комнат не оборачивается в .rooms-toolbar дважды
  assert.doesNotMatch(desktop, /class="rooms-toolbar"><div class="rooms-toolbar"/);
  assert.match(desktop, /class="chat-item room-card"/);
  const mobile = roomsMobileHtml({ ...room, mobile: true });
  assert.match(mobile, /class="ph-listhead"/);
  assert.match(mobile, /<h1 class="ph-title">Комнаты<\/h1>/);
  assert.match(mobile, /class="ph-search"><svg/);
  assert.match(mobile, /class="ph-chats" id="rooms-list-2027"/);
  assert.match(mobile, /class="ph-sec">Недавние/);
  assert.match(mobile, /class="ph-chat"/);
  assert.doesNotMatch(mobile, /rooms-search/);
});

test("DOM v9: мобильная навигация — 4 ссылки с href + data-action=nav", () => {
  const html = mobileNavHtml("tasks");
  assert.equal((html.match(/data-action="nav"/g) ?? []).length, 4);
  // Нижний бар 2027 = Чат · Календарь · Задачи · Память (как сайдбар); комнаты/«Ещё» — из шапки экрана.
  for (const screen of ["chat", "calendar", "tasks", "memory"]) assert.match(html, new RegExp(`href="/${screen}"[^>]*data-action="nav" data-screen="${screen}"`));
  assert.match(html, /href="\/tasks"[^>]*class="on" aria-current="page"/);
});

test("DOM v9: календарь — appbar, calwrap, daystrip, agenda, ev; мобильный — ph-calhead/ph-days/ph-calbody/ph-fab", () => {
  const model = {
    from: "2026-12-28", to: "2027-01-03", tz: "Europe/Moscow", today: "2026-12-31", selected: "2026-12-31",
    days: [{ date: "2026-12-31", items: [{ id: "event:e1", kind: "meeting" as const, title: "Встреча", date: "2026-12-31", startsAt: "2026-12-31T11:00:00.000Z", allDay: false, status: "confirmed", source: { type: "event", id: "e1" } }], counts: { meeting: 1, task: 0, order: 0, reminder: 0 } }],
  };
  const html = calendarScreenHtml(model, { inlineSources: true, dock: true });
  for (const cls of ['class="appbar calendar-appbar"', 'class="calwrap"', 'class="daystrip"', 'class="day', 'class="agenda-title"', 'class="agenda"', 'class="ev meeting"', 'class="src"']) assert.ok(html.includes(cls), `нет ${cls}`);
  const mobile = calendarScreenHtml(model, { mobile: true });
  for (const cls of ['class="ph-calhead"', 'class="row1"', 'class="ph-days"', 'class="ph-calbody"', 'class="ph-fab']) assert.ok(mobile.includes(cls), `нет ${cls}`);
});

test("DOM v9: задачи и галерея — screen/tasks-screen, gcard, field, board/bcard/tabs/sk/emptybox", () => {
  const tasks = tasksScreenHtml({ tasks: [{ id: "t1", title: "Бюджет", status: "open", timezone: "Europe/Moscow" }], reminders: [] });
  for (const cls of ['class="screen tasks-screen"', 'class="gcard task-card"', 'data-action="task-open"', 'class="field"', 'id="task-title"']) assert.ok(tasks.includes(cls), `нет ${cls}`);
  const gallery = designGalleryScreenHtml();
  for (const cls of ['class="screen design-screen"', 'class="board"', 'class="bcard c6"', 'btn ink', 'btn ghost', 'class="tabs"', 'class="sk w60"', 'class="emptybox"', 'Подтвердить действие?']) assert.ok(gallery.includes(cls), `нет ${cls}`);
});

test("DOM v9: тред — msg/orb/body/who/text, usermsg, meta/mbtn, code/chead/lang/copy, tool/thead, composer-foot/chips", () => {
  const timeline = threadTimelineScreenHtml({
    active: { id: "c1", channel: "pwa", kind: "personal", updatedAt: "2026-12-31T09:00:00.000Z" },
    isRoom: false,
    messages: [
      { id: "m1", role: "assistant", content: "Привет\n```ts\nconst x = 1\n```", createdAt: "2026-12-31T09:00:00.000Z" },
      { id: "m2", role: "user", content: "Привет!", createdAt: "2026-12-31T09:01:00.000Z" },
    ],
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
  for (const cls of ['class="msg assistant', 'class="orb"', 'class="body"', 'class="who"', 'class="text"', 'class="meta msg-meta"', 'class="usermsg"', 'class="code-wrap code"', 'class="code-head chead"', 'class="lang-chip lang"', 'class="code-copy copy"']) assert.ok(timeline.includes(cls), `нет ${cls}`);
  const composer = threadComposerScreenHtml({
    viewer: false, activeRoomId: null, roomCanReply: true, roomArchived: false, sending: false, turnId: null, recording: false, voiceTranscribing: false,
    liveVoice: false, liveStatus: "idle", livePartial: "", liveMicLevel: 0, liveHalfDuplex: false, voiceTimerLabel: "0:00", continuousVoiceActive: false,
    continuousVoiceAvailable: false, voiceActive: false, composerText: "", pendingAttachments: [], shareInviteUrl: null, shareTelegramUrl: null,
    replyToPreview: null, roomThread: false, slashHelp: false, microphoneError: null, outboxCount: 0, online: true, isGroup: false, isRoom: false,
    dialogueMode: "auto", realtimeVoice: false, modelLabel: "test", noteVoiceAvailable: false, noteVideoAvailable: false,
  });
  for (const cls of ['class="composer-dock composer-wrap"', 'class="composer-card composer"', 'class="iconb attach-btn"', 'class="composer-foot"', 'class="composer-hint"', 'class="chips"', 'class="chip"', 'class="send send-btn']) assert.ok(composer.includes(cls), `нет ${cls}`);
  const appbar = threadAppBarScreenHtml({ conv: { id: "c1", title: "Чат", channel: "pwa", kind: "personal", updatedAt: "2026-12-31T09:00:00.000Z" }, conversations: [], conversationId: "c1", activeRoomId: null, chatMenuOpen: false, roomPanel: null, roomAgentOpen: false, canInvite: false, theme: "light", installAvailable: false, modelLabel: "test", permissionMode: "ask" });
  for (const cls of ['class="appbar"', 'class="cmdk appbar-search-btn"', '<kbd>⌘K</kbd>', 'data-tip=']) assert.ok(appbar.includes(cls), `нет ${cls}`);
});
