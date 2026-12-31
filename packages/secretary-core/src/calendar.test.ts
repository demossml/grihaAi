import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildCalendarRange, dateInTimeZone, addDays, eachDay, isOverdue } from "./calendar.js";
import { applyTaskAction, taskPermissions } from "./tasks.js";
import type { TaskRecord, CalendarEventRecord, ReminderRecord } from "./index.js";

const baseTask = (over: Partial<TaskRecord> = {}): TaskRecord => ({
  id: "task-1", tenantId: "t1", userId: "anna", title: "Заказать воду", status: "open",
  timezone: "Europe/Moscow", source: "room", kind: "order", roomId: "room1",
  assignerId: "anna", assigneeId: "boris", visibility: "room", dueDate: "2027-01-01", allDay: true,
  createdAt: "2026-12-31T10:00:00.000Z", updatedAt: "2026-12-31T10:00:00.000Z", ...over,
});

describe("calendar projection", () => {
  it("formats dates in the user timezone", () => {
    assert.equal(dateInTimeZone("2027-01-01T00:30:00.000Z", "Europe/Moscow"), "2027-01-01");
    assert.equal(dateInTimeZone("2027-01-01T22:30:00.000Z", "Europe/Moscow"), "2027-01-02");
    assert.equal(addDays("2027-01-01", -1), "2026-12-31");
    assert.deepEqual(eachDay("2026-12-31", "2027-01-02"), ["2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("projects tasks, events and reminders into days without duplicate task reminders", () => {
    const event: CalendarEventRecord = {
      id: "e1", tenantId: "t1", ownerId: "anna", title: "Встреча с Дмитрием",
      startsAt: "2027-01-01T11:00:00.000Z", endsAt: "2027-01-01T11:30:00.000Z",
      allDay: false, timezone: "Europe/Moscow", status: "confirmed", source: "grisha",
      createdAt: "2026-12-31T10:00:00.000Z", updatedAt: "2026-12-31T10:00:00.000Z",
    };
    const reminder: ReminderRecord = {
      id: "r1", tenantId: "t1", userId: "boris", text: "Позвонить", schedule: { kind: "once", at: "2027-01-01T06:00:00.000Z" },
      timezone: "Europe/Moscow", channel: "webpush", status: "active", nextRunAt: "2027-01-01T06:00:00.000Z",
      createdAt: "2026-12-31T10:00:00.000Z", updatedAt: "2026-12-31T10:00:00.000Z",
    };
    const taskReminder: ReminderRecord = { ...reminder, id: "r2", taskId: "task-1", text: "Напоминание задачи" };
    const range = buildCalendarRange({
      from: "2026-12-31", to: "2027-01-02", tz: "Europe/Moscow", userId: "boris",
      tasks: [baseTask()], events: [event], reminders: [reminder, taskReminder],
      now: "2026-12-31T12:00:00.000Z", roomNames: { room1: "Атлас · запуск" },
    });
    assert.equal(range.days.length, 3);
    const day = range.days.find((d) => d.date === "2027-01-01")!;
    assert.deepEqual(day.items.map((i) => i.kind), ["meeting", "order", "reminder"]);
    assert.equal(day.counts.meeting, 1);
    assert.equal(day.counts.order, 1);
    assert.equal(day.counts.reminder, 1);
    assert.equal(day.items[1].roomName, "Атлас · запуск");
    assert.equal(day.items[1].assigneeId, "boris");
    assert.deepEqual(day.items[1].actions, ["accept", "decline", "complete", "reschedule", "open"]);
    assert.equal(day.items[1].allDay, true);
    assert.equal(day.items[1].startsAt, null);
  });

  it("marks overdue tasks and hides cancelled events", () => {
    const overdue = baseTask({ dueDate: "2026-12-30" });
    assert.equal(isOverdue(overdue, "2026-12-31T12:00:00.000Z", "Europe/Moscow"), true);
    assert.equal(isOverdue({ ...overdue, status: "done" }, "2026-12-31T12:00:00.000Z", "Europe/Moscow"), false);
    const range = buildCalendarRange({
      from: "2026-12-30", to: "2026-12-31", tz: "Europe/Moscow", userId: "boris",
      tasks: [overdue], events: [{ id: "e", tenantId: "t1", ownerId: "b", title: "Отменено", startsAt: "2026-12-31T10:00:00.000Z", endsAt: "2026-12-31T11:00:00.000Z", allDay: false, timezone: "UTC", status: "cancelled", source: "grisha", createdAt: "x", updatedAt: "x" }], reminders: [],
      now: "2026-12-31T12:00:00.000Z",
    });
    const day = range.days.find((d) => d.date === "2026-12-30")!;
    assert.equal(day.items[0].status, "overdue");
    assert.equal(range.days.find((d) => d.date === "2026-12-31")!.items.length, 0);
  });
});

describe("task status machine", () => {
  it("allows only the assignee to accept or decline an order", () => {
    const task = baseTask();
    const anna = taskPermissions(task, { userId: "anna", roomRole: "editor" });
    const boris = taskPermissions(task, { userId: "boris", roomRole: "editor" });
    assert.equal(anna.canAccept, false);
    assert.equal(boris.canAccept, true);
    assert.equal(applyTaskAction(task, "accept", { userId: "anna", roomRole: "editor" }, "2027-01-01T00:00:00.000Z").ok, false);
    const res = applyTaskAction(task, "accept", { userId: "boris" }, "2027-01-01T00:00:00.000Z");
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.next, "accepted");
  });

  it("requires a decline reason and enforces transitions", () => {
    const task = baseTask();
    const noReason = applyTaskAction(task, "decline", { userId: "boris" }, "now");
    assert.equal(noReason.ok, false);
    if (!noReason.ok) assert.equal(noReason.code, "reason_required");
    const declined = applyTaskAction(task, "decline", { userId: "boris" }, "now", "Не смогу");
    assert.equal(declined.ok, true);
    const doneFromNew = applyTaskAction(task, "start", { userId: "boris" }, "now");
    assert.equal(doneFromNew.ok, true);
    const cancelled = applyTaskAction(task, "cancel", { userId: "anna" }, "now");
    assert.equal(cancelled.ok, true);
    if (cancelled.ok) assert.equal(cancelled.next, "cancelled");
  });
});
