import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { notifyTaskEvent, runTasksTick } from "./app/task-notify.js";
import { createRoomTask } from "./app/room-tasks.js";

function setup() {
  const store = openSecretaryStore(":memory:");
  const owner = store.ensureOwner("777000111", "Owner");
  const anna = store.createUser({ tenantId: owner.tenantId, displayName: "Анна", role: "employee" });
  const room = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
  store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: anna.id, role: "editor" });
  return { store, owner, anna, room };
}

function taskOf(store: ReturnType<typeof openSecretaryStore>, ownerId: string, annaId: string, title: string, dueDate?: string) {
  return store.createTask({
    tenantId: store.getUser(ownerId)!.tenantId, userId: ownerId, title, kind: "order",
    assignerId: ownerId, assigneeId: annaId, visibility: "room", ...(dueDate ? { dueDate, allDay: true } : {}),
  });
}

describe("notifyTaskEvent", () => {
  it("creates exactly one notification per idempotency key", () => {
    const { store, owner, anna, room } = setup();
    try {
      const result = createRoomTask(store, { tenantId: owner.tenantId, userId: owner.id }, { roomId: room.id, assigneeId: anna.id, title: "Вода" });
      assert.ok(result.ok);
      if (!result.ok) return;
      assert.equal(notifyTaskEvent(store, result.task, "assigned", { actorId: owner.id }), false, "повтор не создаёт дубль");
      const list = store.listNotifications(owner.tenantId, anna.id);
      assert.equal(list.length, 1);
      assert.equal(list[0]?.kind, "task");
    } finally {
      store.close();
    }
  });

  it("does not notify the actor about their own action", () => {
    const { store, owner, anna } = setup();
    try {
      const task = taskOf(store, owner.id, anna.id, "Отчёт");
      const accepted = store.updateTaskFields(task.id, owner.tenantId, anna.id, { status: "accepted" });
      assert.ok(accepted);
      assert.equal(notifyTaskEvent(store, accepted, "accepted", { actorId: owner.id }), false);
      assert.equal(store.listNotifications(owner.tenantId, owner.id).length, 0);
    } finally {
      store.close();
    }
  });

  it("sends comment notifications only via webpush", () => {
    const { store, owner, anna } = setup();
    try {
      const task = taskOf(store, owner.id, anna.id, "Позвонить");
      assert.equal(notifyTaskEvent(store, task, "comment", { actorId: anna.id, comment: "готово?" }), true);
      const list = store.listNotifications(owner.tenantId, owner.id);
      assert.equal(list[0]?.channels.join(","), "webpush");
    } finally {
      store.close();
    }
  });
});

describe("runTasksTick", () => {
  it("flags a task due within 24h as due_soon and once only", () => {
    const { store, owner, anna } = setup();
    try {
      const now = new Date("2027-01-10T09:00:00.000Z");
      taskOf(store, owner.id, anna.id, "Почти срочно", "2027-01-11");
      const first = runTasksTick(store, now);
      assert.equal(first.dueSoon, 1);
      const second = runTasksTick(store, now);
      assert.equal(second.dueSoon, 0);
    } finally {
      store.close();
    }
  });

  it("does not flag a task due beyond 24h and does not touch cancelled", () => {
    const { store, owner, anna } = setup();
    try {
      const now = new Date("2027-01-10T09:00:00.000Z");
      taskOf(store, owner.id, anna.id, "Далёкая", "2027-01-20");
      const task = taskOf(store, owner.id, anna.id, "Отменённая", "2027-01-10");
      store.updateTaskFields(task.id, owner.tenantId, owner.id, { status: "cancelled" });
      const tick = runTasksTick(store, now);
      assert.equal(tick.dueSoon, 0);
      assert.equal(tick.overdue, 0);
    } finally {
      store.close();
    }
  });

  it("flags overdue once per day", () => {
    const { store, owner, anna } = setup();
    try {
      taskOf(store, owner.id, anna.id, "Просрочено", "2027-01-05");
      const day = new Date("2027-01-10T12:00:00.000Z");
      assert.equal(runTasksTick(store, day).overdue, 1);
      assert.equal(runTasksTick(store, new Date("2027-01-10T18:00:00.000Z")).overdue, 0);
      assert.equal(runTasksTick(store, new Date("2027-01-11T09:00:00.000Z")).overdue, 1);
    } finally {
      store.close();
    }
  });
});
