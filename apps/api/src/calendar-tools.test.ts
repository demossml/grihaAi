import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSecretaryStore } from "@griha/secretary-data";
import { executeCalendarTaskTool, buildAgendaSnapshot } from "./app/turns/calendar-tools.js";

const NOW = new Date("2026-12-19T10:00:00.000Z");

describe("Grisha calendar/task/reminder tools (shared validating layer)", () => {
  it("validates assignee, past dates, duplicates, events, agenda and relative reminders", () => {
    const store = openSecretaryStore(":memory:", () => NOW);
    try {
      const owner = store.ensureOwner("777000961", "Owner");
      const member = store.createUser({ tenantId: owner.tenantId, displayName: "Member", role: "employee" });
      const outsider = store.createUser({ tenantId: owner.tenantId, displayName: "Outsider", role: "employee" });
      const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
      store.addSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, userId: member.id, role: "member", addedBy: owner.id });
      store.removeSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, actorId: owner.id, userId: outsider.id });
      const room = store.createRoom({ tenantId: owner.tenantId, spaceId: space.id, creatorId: owner.id, title: "Склад", visibility: "space", memberIds: [member.id] });
      const ctx = { tenantId: owner.tenantId, userId: owner.id, conversationId: room.id };
      const run = (name: string, args: Record<string, unknown>) => executeCalendarTaskTool(store, () => NOW, ctx, name, args)!;

      const past = run("task_create", { title: "Старая задача", dueAt: "2026-12-18T10:00:00.000Z" });
      assert.equal(past.ok, false);
      assert.equal(past.error, "past_date_clarify");

      const badAssignee = run("task_create", { title: "Не тому", dueAt: "2026-12-20T10:00:00.000Z", roomId: room.id, assigneeUserId: outsider.id });
      assert.equal(badAssignee.error, "assignee_not_room_member");
      const personal = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const noRoom = executeCalendarTaskTool(store, () => NOW, { tenantId: owner.tenantId, userId: owner.id, conversationId: personal.id }, "task_create", { title: "Без комнаты", assigneeUserId: member.id })!;
      assert.equal(noRoom.error, "assignee_requires_room");

      const created = run("task_create", { title: "Заказ воды", dueAt: "2026-12-21T10:00:00.000Z", roomId: room.id, assigneeUserId: member.id, idempotencyKey: "grisha-1" });
      assert.equal(created.ok, true);
      const task = created.task as { id: string };
      const dup = run("task_create", { title: "Другое название", idempotencyKey: "grisha-1" });
      assert.equal(dup.deduplicated, true);
      assert.equal((dup.task as { id: string }).id, task.id);
      const pastAgain = run("task_create", { title: "Ещё старая задача", dueAt: "2026-12-18T11:00:00.000Z" });
      assert.equal(pastAgain.error, "past_date_clarify");

      const badEvent = run("event_create", { title: "Кривая встреча", startsAt: "2026-12-20T12:00:00.000Z", endsAt: "2026-12-20T11:00:00.000Z" });
      assert.equal(badEvent.error, "validation_error");
      const ev = run("event_create", { title: "Встреча", startsAt: "2026-12-20T12:00:00.000Z", endsAt: "2026-12-20T13:00:00.000Z", roomId: room.id });
      assert.equal(ev.ok, true);
      const updated = run("event_update", { id: (ev.event as { id: string }).id, title: "Встреча 2" });
      assert.equal((updated.event as { title: string }).title, "Встреча 2");

      const relative = run("reminder_create", { text: "За день", taskId: task.id, before: { days: 1 } });
      assert.equal(relative.ok, true);
      const rem = relative.reminder as { id: string; nextRunAt: string };
      assert.equal(rem.nextRunAt, "2026-12-20T10:00:00.000Z");
      const moved = run("task_update", { id: task.id, dueAt: "2026-12-22T10:00:00.000Z" });
      assert.equal((moved.task as { dueAt: string }).dueAt, "2026-12-22T10:00:00.000Z");
      assert.equal(store.getReminder(rem.id)?.nextRunAt, "2026-12-21T10:00:00.000Z");
      const paused = run("reminder_update", { id: rem.id, status: "paused" });
      assert.equal((paused.reminder as { status: string }).status, "paused");
      const legacyAbsolute = run("reminder_create", { text: "Просто в 15:00", at: "2026-12-20T15:00:00.000Z" });
      assert.equal(legacyAbsolute.ok, true);

      const agenda = buildAgendaSnapshot(store, owner, "2026-12-19T00:00:00.000Z", "2026-12-22T23:59:59.000Z");
      const days = agenda.days as Array<{ date: string; items: Array<{ kind: string }> }>;
      assert.ok(days.some((d) => d.date === "2026-12-20" && d.items.some((i) => i.kind === "meeting")));
      const toolAgenda = run("agenda_list", { from: "2026-12-19T00:00:00.000Z", to: "2026-12-22T23:59:59.000Z" });
      assert.equal(toolAgenda.ok, true);

      const completed = run("task_complete", { id: task.id });
      assert.equal((completed.task as { status: string }).status, "done");
      assert.equal(store.getReminder(rem.id)?.status, "done");
    } finally {
      store.close();
    }
  });
});
