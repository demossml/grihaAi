import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "./store.js";

describe("calendar & room tasks data", () => {
  const setup = () => {
    const store = openSecretaryStore(":memory:");
    const owner = store.ensureOwner("777000111", "Owner");
    const anna = store.createUser({ tenantId: owner.tenantId, displayName: "Анна", role: "employee" });
    const boris = store.createUser({ tenantId: owner.tenantId, displayName: "Борис", role: "employee" });
    const room = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
    store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: anna.id, role: "editor" });
    store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: boris.id, role: "editor" });
    return { store, owner, anna, boris, room };
  };

  it("creates an order in a room with extended fields and dedupes by source message", () => {
    const { store, owner, anna, boris, room } = setup();
    try {
      const task = store.createTask({
        tenantId: owner.tenantId, userId: anna.id, title: "Заказать воду",
        kind: "order", roomId: room.id, assignerId: anna.id, assigneeId: boris.id,
        dueDate: "2027-01-01", allDay: true, visibility: "room", sourceMessageId: "msg-1",
        timezone: "Europe/Moscow",
      });
      assert.equal(task.kind, "order");
      assert.equal(task.assigneeId, boris.id);
      assert.equal(task.assignerId, anna.id);
      assert.equal(task.dueDate, "2027-01-01");
      assert.equal(task.allDay, true);
      assert.equal(task.visibility, "room");
      assert.equal(task.roomId, room.id);

      const found = store.findTaskBySourceMessage(owner.tenantId, room.id, "msg-1");
      assert.equal(found?.id, task.id);

      assert.throws(() =>
        store.createTask({
          tenantId: owner.tenantId, userId: anna.id, title: "Дубль", kind: "order",
          roomId: room.id, assignerId: anna.id, assigneeId: boris.id, sourceMessageId: "msg-1",
        }),
      );
    } finally {
      store.close();
    }
  });

  it("records task events in order", () => {
    const { store, owner, anna, room } = setup();
    try {
      const task = store.createTask({ tenantId: owner.tenantId, userId: anna.id, title: "Бюджет", roomId: room.id });
      store.addTaskEvent({ taskId: task.id, tenantId: owner.tenantId, actorId: anna.id, type: "created" });
      store.addTaskEvent({ taskId: task.id, tenantId: owner.tenantId, actorId: anna.id, type: "status_changed", payload: { field: "due_date", to: "2027-01-02" } });
      const events = store.listTaskEvents(task.id);
      assert.deepEqual(events.map((e) => e.type), ["created", "status_changed"]);
      assert.equal(events[1].payload?.field, "due_date");
    } finally {
      store.close();
    }
  });

  it("patches order fields and computes overdue-capable ranges", () => {
    const { store, owner, anna, boris, room } = setup();
    try {
      const task = store.createTask({
        tenantId: owner.tenantId, userId: anna.id, title: "Вода", kind: "order",
        roomId: room.id, assignerId: anna.id, assigneeId: boris.id, dueDate: "2027-01-01", visibility: "room",
      });
      const patched = store.updateTaskFields(task.id, owner.tenantId, anna.id, { status: "accepted", dueDate: "2027-01-02" });
      assert.equal(patched?.status, "accepted");
      assert.equal(patched?.dueDate, "2027-01-02");
      assert.equal(store.updateTaskFields(task.id, owner.tenantId, "stranger", { status: "done" }), null);

      const due = store.listTasksForRange(owner.tenantId, boris.id, "2026-12-31T00:00:00.000Z", "2027-01-03T23:59:59.999Z");
      assert.equal(due.length, 1);
      assert.equal(due[0].id, task.id);
      const otherRange = store.listTasksForRange(owner.tenantId, boris.id, "2027-02-01T00:00:00.000Z", "2027-02-02T00:00:00.000Z");
      assert.equal(otherRange.length, 0);
    } finally {
      store.close();
    }
  });

  it("stores calendar events with attendees and rsvp", () => {
    const { store, owner, anna } = setup();
    try {
      const ev = store.createCalendarEvent({
        tenantId: owner.tenantId, ownerId: owner.id, title: "Встреча с Дмитрием",
        startsAt: "2027-01-01T11:00:00.000Z", endsAt: "2027-01-01T11:30:00.000Z",
        attendeeIds: [anna.id], timezone: "Europe/Moscow",
      });
      assert.equal(ev.status, "confirmed");
      const attendees = store.listEventAttendees(ev.id);
      assert.equal(attendees.length, 2);
      assert.equal(store.setEventRsvp(ev.id, anna.id, "accepted"), true);
      assert.equal(store.listEventAttendees(ev.id).find((a) => a.userId === anna.id)?.rsvp, "accepted");

      const listed = store.listCalendarEventsForUser(owner.tenantId, anna.id, "2027-01-01T00:00:00.000Z", "2027-01-02T00:00:00.000Z");
      assert.equal(listed.length, 1);

      const cancelled = store.updateCalendarEvent(ev.id, owner.tenantId, owner.id, { status: "cancelled" });
      assert.equal(cancelled?.status, "cancelled");
      assert.equal(store.listCalendarEventsForUser(owner.tenantId, anna.id, "2027-01-01T00:00:00.000Z", "2027-01-02T00:00:00.000Z").length, 0);
    } finally {
      store.close();
    }
  });

  it("records message receipts idempotently", () => {
    const { store, owner, anna, room } = setup();
    try {
      const msg = store.appendMessage({ conversationId: room.id, role: "user", content: "Привет", authorId: owner.id });
      const at1 = store.markMessageRead(msg.id, anna.id);
      const at2 = store.markMessageRead(msg.id, anna.id);
      assert.equal(at1, at2);
      const receipts = store.listMessageReceipts(owner.tenantId, room.id);
      assert.equal(receipts[msg.id]?.length, 1);
      assert.equal(receipts[msg.id]?.[0].userId, anna.id);
    } finally {
      store.close();
    }
  });
});

describe("calendar event permissions", () => {
  it("does not let a stranger patch or cancel someone else's personal event", () => {
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const stranger = store.createUser({ tenantId: owner.tenantId, displayName: "Чужой", role: "employee" });
      const ev = store.createCalendarEvent({ tenantId: owner.tenantId, ownerId: owner.id, title: "Личное", startsAt: "2027-01-01T10:00:00.000Z", endsAt: "2027-01-01T11:00:00.000Z" });
      assert.equal(store.updateCalendarEvent(ev.id, owner.tenantId, stranger.id, { title: "Взлом" }), null);
      assert.equal(store.updateCalendarEvent(ev.id, owner.tenantId, owner.id, { title: "Ок" })?.title, "Ок");
    } finally {
      store.close();
    }
  });
});
