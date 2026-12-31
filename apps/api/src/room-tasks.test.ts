import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { createRoomTask, resolveRoomAssignee } from "./app/room-tasks.js";

function setup() {
  const store = openSecretaryStore(":memory:");
  const owner = store.ensureOwner("777000111", "Owner");
  const anna = store.createUser({ tenantId: owner.tenantId, displayName: "Анна", role: "employee" });
  const boris = store.createUser({ tenantId: owner.tenantId, displayName: "Борис", role: "employee" });
  const viewer = store.createUser({ tenantId: owner.tenantId, displayName: "Наблюдатель", role: "employee" });
  const stranger = store.createUser({ tenantId: owner.tenantId, displayName: "Посторонний", role: "employee" });
  const room = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
  store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: anna.id, role: "editor" });
  store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: boris.id, role: "editor" });
  store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: viewer.id, role: "viewer" });
  return { store, owner, anna, boris, viewer, stranger, room };
}

describe("createRoomTask", () => {
  it("creates an order with events and audit", () => {
    const { store, owner, anna, room } = setup();
    try {
      const result = createRoomTask(store, { tenantId: owner.tenantId, userId: owner.id, timezone: "Europe/Moscow" }, { roomId: room.id, assigneeId: anna.id, title: "Заказать воду", dueDate: "2027-01-02" });
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.task.kind, "order");
      assert.equal(result.task.assigneeId, anna.id);
      assert.equal(result.task.assignerId, owner.id);
      assert.equal(result.task.visibility, "room");
      assert.equal(result.task.roomId, room.id);
      assert.equal(result.task.dueDate, "2027-01-02");
      assert.equal(result.task.allDay, true);
      assert.equal(result.deduplicated, false);
      const events = store.listTaskEvents(result.task.id).map((event) => event.type);
      assert.deepEqual(events, ["created", "assigned"]);
    } finally {
      store.close();
    }
  });

  it("deduplicates by sourceMessageId", () => {
    const { store, owner, anna, room } = setup();
    try {
      const input = { roomId: room.id, assigneeId: anna.id, title: "Позвонить", sourceMessageId: "msg-1" };
      const first = createRoomTask(store, { tenantId: owner.tenantId, userId: owner.id }, input);
      const second = createRoomTask(store, { tenantId: owner.tenantId, userId: owner.id }, input);
      assert.ok(first.ok && second.ok);
      if (!first.ok || !second.ok) return;
      assert.equal(second.deduplicated, true);
      assert.equal(second.task.id, first.task.id);
    } finally {
      store.close();
    }
  });

  it("rejects an assignee outside the room", () => {
    const { store, owner, stranger, room } = setup();
    try {
      const result = createRoomTask(store, { tenantId: owner.tenantId, userId: owner.id }, { roomId: room.id, assigneeId: stranger.id, title: "X" });
      assert.deepEqual(result, { ok: false, error: "assignee_not_in_room" });
    } finally {
      store.close();
    }
  });

  it("rejects a viewer and a non-member author", () => {
    const { store, owner, viewer, anna, stranger, room } = setup();
    try {
      const asViewer = createRoomTask(store, { tenantId: owner.tenantId, userId: viewer.id }, { roomId: room.id, assigneeId: anna.id, title: "X" });
      assert.deepEqual(asViewer, { ok: false, error: "forbidden" });
      const asStranger = createRoomTask(store, { tenantId: owner.tenantId, userId: stranger.id }, { roomId: room.id, assigneeId: anna.id, title: "X" });
      assert.deepEqual(asStranger, { ok: false, error: "forbidden" });
    } finally {
      store.close();
    }
  });

  it("rejects empty title and unknown room", () => {
    const { store, owner, anna, room } = setup();
    try {
      assert.deepEqual(createRoomTask(store, { tenantId: owner.tenantId, userId: owner.id }, { roomId: room.id, assigneeId: anna.id, title: "  " }), { ok: false, error: "invalid_title" });
      assert.deepEqual(createRoomTask(store, { tenantId: owner.tenantId, userId: owner.id }, { roomId: "nope", assigneeId: anna.id, title: "X" }), { ok: false, error: "room_not_found" });
    } finally {
      store.close();
    }
  });
});

describe("resolveRoomAssignee", () => {
  it("resolves by name, @prefix and id", () => {
    const { store, anna, room } = setup();
    try {
      assert.deepEqual(resolveRoomAssignee(store, room.id, "Анна"), { ok: true, userId: anna.id });
      assert.deepEqual(resolveRoomAssignee(store, room.id, "@анна"), { ok: true, userId: anna.id });
      assert.deepEqual(resolveRoomAssignee(store, room.id, anna.id), { ok: true, userId: anna.id });
    } finally {
      store.close();
    }
  });

  it("reports not found and ambiguous candidates", () => {
    const { store, owner, room } = setup();
    try {
      const missing = resolveRoomAssignee(store, room.id, "Никита");
      assert.equal(missing.ok, false);
      if (!missing.ok) assert.equal(missing.error, "assignee_not_found");
      store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: store.createUser({ tenantId: owner.tenantId, displayName: "Анна-2", role: "employee" }).id, role: "editor" });
      const ambiguous = resolveRoomAssignee(store, room.id, "анн");
      assert.equal(ambiguous.ok, false);
      if (!ambiguous.ok) {
        assert.equal(ambiguous.error, "assignee_ambiguous");
        assert.equal(ambiguous.candidates.length, 2);
      }
    } finally {
      store.close();
    }
  });
});
