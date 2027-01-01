import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarDetailHtml, calendarEventModalHtml, emptyEventForm } from "./calendar-event.js";

const baseItem = {
  id: "event:e1",
  kind: "meeting",
  title: "Встреча <с командой>",
  date: "2026-12-31",
  startsAt: "2026-12-31T11:00:00.000Z",
  endsAt: "2026-12-31T12:00:00.000Z",
  allDay: false,
  status: "confirmed",
  roomId: "r1",
  source: { type: "event", id: "e1" },
};

test("calendarEventModalHtml: пустая форма при open=false, поля и экранирование при open=true", () => {
  assert.equal(calendarEventModalHtml({ form: { ...emptyEventForm("Europe/Moscow"), open: false } }), "");
  const html = calendarEventModalHtml({
    form: { ...emptyEventForm("Europe/Moscow", "2026-12-31"), open: true, title: '"><script>', error: "bad <x>", busy: false },
    rooms: [{ id: "r1", title: "Атлас <x>" }],
  });
  assert.match(html, /role="dialog"/);
  assert.match(html, /id="calendar-event-title"/);
  assert.match(html, /id="calendar-event-starts"/);
  assert.match(html, /id="calendar-event-ends"/);
  assert.match(html, /data-action="calendar-event-save"/);
  assert.match(html, /data-action="calendar-event-close"/);
  assert.match(html, /Атлас &lt;x&gt;/);
  assert.match(html, /bad &lt;x&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("calendarDetailHtml: детали события, редактирование/удаление и экранирование", () => {
  assert.equal(calendarDetailHtml(null), "");
  const html = calendarDetailHtml(baseItem);
  assert.match(html, /role="dialog"/);
  assert.match(html, /Встреча &lt;с командой&gt;/);
  assert.match(html, /data-action="calendar-item-open-room" data-room-id="r1"/);
  assert.match(html, /data-action="calendar-item-edit" data-id="event:e1"/);
  assert.match(html, /data-action="calendar-item-delete" data-id="event:e1" data-source-id="e1"/);
  const task = calendarDetailHtml({ ...baseItem, id: "task:t1", kind: "task", title: "Бюджет", source: { type: "task", id: "t1" } });
  assert.match(task, /data-action="task-open" data-task-id="t1"/);
  assert.doesNotMatch(task, /calendar-item-edit/);
});
