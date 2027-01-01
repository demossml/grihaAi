import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calendarDockHtml,
  dayStripHtml,
  agendaHtml,
  chatListHtml,
  mobileNavHtml,
  ticksHtml,
  taskCardHtml,
  newMessagesPillHtml,
  weekdayRu,
  formatTime,
  type CalendarDayView,
  type ChatListEntry,
} from "./calendar-view.js";

const day = (date: string, items: CalendarDayView["items"] = []): CalendarDayView => ({
  date,
  items,
  counts: {
    meeting: items.filter((i) => i.kind === "meeting").length,
    task: items.filter((i) => i.kind === "task").length,
    order: items.filter((i) => i.kind === "order").length,
    reminder: items.filter((i) => i.kind === "reminder").length,
  },
});

const days: CalendarDayView[] = [
  day("2026-12-30"),
  day("2026-12-31", [
    { id: "event:e1", kind: "meeting", title: "Встреча с Дмитрием", date: "2026-12-31", startsAt: "2026-12-31T11:00:00.000Z", allDay: false, status: "confirmed" },
    { id: "task:t1", kind: "order", title: "Заказать воду", date: "2026-12-31", startsAt: null, allDay: true, status: "open", roomId: "room1", assigneeId: "boris" },
  ]),
  day("2027-01-01"),
];

test("weekdayRu и formatTime", () => {
  assert.equal(weekdayRu("2026-12-31"), "Чт");
  assert.equal(weekdayRu("2027-01-01"), "Пт");
  assert.equal(formatTime(null), "");
  assert.match(formatTime("2026-12-31T11:05:00.000Z"), /^\d{2}:05$/);
});

test("calendarDockHtml: счётчик, лента дней, «Календарь →» и ближайшее событие", () => {
  const html = calendarDockHtml(days[1], days, "2026-12-31");
  assert.match(html, /class="today-btn" type="button" data-action="calendar-today">Сегодня<span class="n">2<\/span>/);
  assert.equal((html.match(/data-action="calendar-day"/g) ?? []).length, 3);
  assert.match(html, /class="dc on has" type="button" data-action="calendar-day" data-date="2026-12-31"/);
  assert.match(html, /data-action="calendar-open" data-date="2026-12-31">Календарь →/);
  assert.match(html, /class="caldock-next"[^>]*><b>\d{2}:\d{2}<\/b> — Встреча с Дмитрием/);
  const empty = calendarDockHtml(day("2026-12-30"), days, "2026-12-31");
  assert.match(empty, /На сегодня пусто/);
});

test("dayStripHtml: выбранный день и маркеры", () => {
  const html = dayStripHtml(days, "2026-12-31");
  assert.equal((html.match(/class="d[^"]*"/g) ?? []).length, 3);
  assert.match(html, /class="d on has"[^>]*aria-pressed="true"[^>]*data-date="2026-12-31"|class="d on has"[^>]*data-date="2026-12-31"[^>]*aria-pressed="true"/);
  assert.equal((html.match(/aria-pressed="false"/g) ?? []).length, 2);
});

test("agendaHtml: события, типы и действия", () => {
  const html = agendaHtml(days[1]);
  assert.match(html, /class="ev meeting"/);
  assert.match(html, /class="ev task"/);
  assert.match(html, /весь день/);
  assert.doesNotMatch(html, /data-action="task-complete"/);
  const withTask = agendaHtml(day("2026-12-31", [{ id: "task:t9", kind: "task", title: "Бюджет", date: "2026-12-31", startsAt: "2026-12-31T09:00:00.000Z", allDay: false, status: "open" }]));
  assert.match(withTask, /data-action="task-complete" data-task-id="t9"/);
  assert.match(html, /<span class="pill acc">принять<\/span>/);
  assert.match(html, /<span class="pill neu">отклонить<\/span>/);
  assert.match(agendaHtml(day("2027-01-01")), /emptybox/);
  assert.doesNotMatch(html, /<script|onclick=/);
});

test("chatListHtml: Гриша и комнаты с непрочитанными, экранирование", () => {
  const entries: ChatListEntry[] = [
    { id: "grisha", kind: "grisha", title: "Гриша", preview: "Сводка", time: "09:12", unread: 0 },
    { id: "room1", kind: "room", title: "Атлас <b>", preview: "Анна: ок", time: "09:10", unread: 2, color: "b" },
  ];
  const compact = chatListHtml(entries, "grisha", "compact");
  assert.match(compact, /<b>Чаты<\/b>/);
  assert.match(compact, /class="chat-item on"[^>]*data-chat-id="grisha"/);
  assert.match(compact, /<span class="unread">2<\/span>/);
  assert.match(compact, /Атлас &lt;b&gt;/);
  assert.match(compact, /href="\/rooms\/room1"/);
  const full = chatListHtml(entries, "room1", "full");
  assert.match(full, /<b>Комнаты<\/b>/);
});

test("mobileNavHtml: 4 пункта (chat/calendar/tasks/memory), активный с aria-current", () => {
  const html = mobileNavHtml("tasks");
  assert.equal((html.match(/<a /g) ?? []).length, 4);
  assert.match(html, /href="\/chat" data-action="nav" data-screen="chat"><svg/);
  assert.match(html, /href="\/tasks" class="on" aria-current="page" data-action="nav" data-screen="tasks"/);
  assert.match(html, /href="\/calendar" data-action="nav" data-screen="calendar"/);
  assert.match(html, /href="\/memory" data-action="nav" data-screen="memory"/);
  assert.doesNotMatch(html, /data-screen="rooms"|data-screen="more"/);
  assert.doesNotMatch(mobileNavHtml(""), /aria-current="page"/);
});

test("ticksHtml: одна галочка, две, прочитано, частично", () => {
  assert.equal((ticksHtml("sent", "09:12").match(/<svg/g) ?? []).length, 1);
  assert.equal((ticksHtml("delivered").match(/<svg/g) ?? []).length, 2);
  assert.match(ticksHtml("read"), /class="ticks read" aria-label="Прочитано"/);
  assert.match(ticksHtml("partial"), /class="ticks partial" aria-label="Доставлено"/);
});

test("taskCardHtml: статусы и кнопки поручения", () => {
  const order = taskCardHtml({ id: "t1", kind: "order", title: "Вода", status: "open", assigneeName: "Борис", assignerName: "Анна", dueLabel: "на 1 янв", canAccept: true });
  assert.match(order, /data-action="task-accept"/);
  assert.match(order, /data-action="task-decline"/);
  assert.match(order, /Анна → Борис · на 1 янв/);
  assert.match(order, /pill warn">ждёт исполнителя/);
  const done = taskCardHtml({ id: "t2", kind: "task", title: "Бюджет", status: "done" });
  assert.match(done, /pill ok">выполнено/);
  assert.doesNotMatch(done, /task-complete/);
});

test("newMessagesPillHtml: скрыта при 0", () => {
  assert.equal(newMessagesPillHtml(0), "");
  assert.match(newMessagesPillHtml(2), /Новые сообщения ↓ <span class="n">2<\/span>/);
});
