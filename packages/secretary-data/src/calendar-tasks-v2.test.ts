import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { applyTaskAction, openSecretaryStore } from "./index.js";

function setup() {
  const store = openSecretaryStore(":memory:");
  const owner = store.ensureOwner("777000901", "Owner");
  const member = store.createUser({ tenantId: owner.tenantId, displayName: "Member", role: "employee" });
  const outsider = store.createUser({ tenantId: owner.tenantId, displayName: "Outsider", role: "employee" });
  const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
  store.addSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, userId: member.id, role: "member", addedBy: owner.id });
  store.removeSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, actorId: owner.id, userId: outsider.id });
  const room = store.createRoom({
    tenantId: owner.tenantId, spaceId: space.id, creatorId: owner.id, title: "Склад", visibility: "space", memberIds: [member.id],
  });
  return { store, owner, member, outsider, room };
}

describe("Calendar & Tasks v2 data layer", () => {
  it("migration backfill sets room_id only for group rooms", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-migrate-v2-"));
    const dbPath = path.join(dir, "secretary.sqlite");
    try {
      const store = openSecretaryStore(dbPath);
      const owner = store.ensureOwner("777000902", "Owner");
      const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
      const room = store.createRoom({ tenantId: owner.tenantId, spaceId: space.id, creatorId: owner.id, title: "Комната" });
      const personal = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const roomTask = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Групповая", conversationId: room.id });
      const personalTask = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Личная", conversationId: personal.id });
      const reminder = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "Старое", schedule: { kind: "once", at: new Date().toISOString() } });
      store.close();
      const db = new Database(dbPath);
      db.prepare("UPDATE tasks SET room_id = NULL").run();
      db.prepare("UPDATE reminders SET kind = 'absolute', before_json = NULL, attempts = 0").run();
      db.close();
      const migrated = openSecretaryStore(dbPath);
      try {
        assert.equal(migrated.getTask(roomTask.id)?.roomId, room.id);
        assert.equal(migrated.getTask(personalTask.id)?.roomId, undefined);
        assert.equal(migrated.getReminder(reminder.id)?.kind, "absolute");
        assert.equal(migrated.getTask(roomTask.id)?.version, 1);
      } finally {
        migrated.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates tasks with room/assignee, version contract, soft cancel and query ordering", () => {
    const { store, owner, member, outsider, room } = setup();
    try {
      const duePast = new Date(Date.now() - 60_000).toISOString();
      const dueFuture = new Date(Date.now() + 3_600_000).toISOString();
      const assigned = store.createTask({
        tenantId: owner.tenantId, userId: owner.id, title: "Поручение", dueAt: dueFuture,
        priority: "high", conversationId: room.id, roomId: room.id, assigneeUserId: member.id, assignedByUserId: owner.id,
        idempotencyKey: "idem-1",
      });
      const dup = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Другое", idempotencyKey: "idem-1" });
      assert.equal(dup.id, assigned.id);
      assert.equal(assigned.version, 1);
      assert.equal(assigned.roomId, room.id);
      assert.equal(assigned.assigneeUserId, member.id);
      const personal = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Просрочено", dueAt: duePast });
      const visibleMember = store.queryTasks(owner.tenantId, member.id, { scope: "all" });
      assert.ok(visibleMember.some((t) => t.id === assigned.id));
      assert.ok(!visibleMember.some((t) => t.id === personal.id));
      assert.equal(store.queryTasks(owner.tenantId, outsider.id).some((t) => t.id === assigned.id), false);
      const ordered = store.queryTasks(owner.tenantId, owner.id, { scope: "all" });
      assert.equal(ordered[0]?.id, personal.id, "overdue first");
      assert.ok(store.queryTasks(owner.tenantId, owner.id, { scope: "rooms" }).every((t) => Boolean(t.roomId)));
      assert.equal(store.updateTask(assigned.id, owner.tenantId, owner.id, { title: "Новое", version: 99 }), null);
      const updated = store.updateTask(assigned.id, owner.tenantId, owner.id, { title: "Новое", version: 1 });
      assert.equal(updated?.version, 2);
      const cancelled = store.cancelTask(assigned.id, owner.tenantId, owner.id);
      assert.equal(cancelled?.status, "cancelled");
      assert.equal(store.getTask(assigned.id)?.status, "cancelled", "soft delete keeps row");
    } finally {
      store.close();
    }
  });

  it("supports events and room visibility", () => {
    const { store, owner, member, outsider, room } = setup();
    try {
      const start = new Date(Date.now() + 3_600_000).toISOString();
      const end = new Date(Date.now() + 7_200_000).toISOString();
      const ev = store.createCalendarEvent({ tenantId: owner.tenantId, userId: owner.id, title: "Встреча", startsAt: start, endsAt: end, roomId: room.id, conversationId: room.id, idempotencyKey: "ev-1" });
      assert.equal(store.createCalendarEvent({ tenantId: owner.tenantId, userId: owner.id, title: "Дубль", startsAt: start, endsAt: end, idempotencyKey: "ev-1" }).id, ev.id);
      assert.equal(store.listCalendarEvents(owner.tenantId, member.id).some((e) => e.id === ev.id), true);
      assert.equal(store.listCalendarEvents(owner.tenantId, outsider.id).some((e) => e.id === ev.id), false);
      const updated = store.updateCalendarEvent(ev.id, owner.tenantId, owner.id, { title: "Новое имя", version: 1 });
      assert.equal(updated?.version, 2);
      assert.equal(store.updateCalendarEvent(ev.id, owner.tenantId, owner.id, { title: "x", version: 1 }), null);
      const cancelled = store.cancelCalendarEvent(ev.id, owner.tenantId, owner.id);
      assert.equal(cancelled?.status, "cancelled");
    } finally {
      store.close();
    }
  });

  it("relative reminders recalc on dueAt change and pause after five failed leases", () => {
    const { store, owner } = setup();
    try {
      const due = new Date(Date.now() + 48 * 3_600_000).toISOString();
      const task = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Сдать отчёт", dueAt: due });
      const reminder = store.createReminder({
        tenantId: owner.tenantId, userId: owner.id, text: "За день", taskId: task.id, kind: "relative",
        before: { days: 1 }, schedule: { kind: "once", at: new Date(Date.parse(due) - 86_400_000).toISOString() },
      });
      assert.equal(reminder.nextRunAt, new Date(Date.parse(due) - 86_400_000).toISOString());
      const moved = new Date(Date.parse(due) + 24 * 3_600_000).toISOString();
      store.updateTask(task.id, owner.tenantId, owner.id, { dueAt: moved });
      assert.equal(store.getReminder(reminder.id)?.nextRunAt, new Date(Date.parse(moved) - 86_400_000).toISOString());
      // lease crash loop: 5 claims without finalization -> paused
      const farFuture = new Date(Date.now() + 10 * 86_400_000).toISOString();
      for (let i = 0; i < 5; i++) {
        const claimed = store.claimDueReminders(farFuture, new Date(0).toISOString());
        assert.equal(claimed.length, 1);
        assert.equal(claimed[0]!.attempts, i + 1);
        store.requeueStaleReminderClaims(farFuture);
      }
      const paused = store.pauseExhaustedReminders(new Date(Date.now() + 10 * 86_400_000).toISOString());
      assert.equal(paused.length, 1);
      assert.equal(store.getReminder(reminder.id)?.status, "paused");
      // successful finalize resets attempts
      const fresh = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "Разово", schedule: { kind: "once", at: new Date(Date.now() - 1000).toISOString() } });
      const claimed = store.claimDueReminders(new Date().toISOString(), new Date(0).toISOString());
      const found = claimed.find((r) => r.id === fresh.id)!;
      assert.equal(found.attempts, 1);
      store.finalizeReminder(fresh.id, found.claimToken!, { status: "done", nextRunAt: null, lastRunAt: new Date().toISOString() });
      assert.equal(store.getReminder(fresh.id)?.attempts, 0);
      // task completion closes linked reminders
      store.completeTask(task.id, owner.tenantId, owner.id);
      assert.equal(store.getReminder(reminder.id)?.status, "done");
    } finally {
      store.close();
    }
  });

  it("applyTaskAction enforces ACL for assignment and reminder actions", () => {
    const { store, owner, member, outsider, room } = setup();
    try {
      const task = store.createTask({
        tenantId: owner.tenantId, userId: owner.id, title: "Заказ воды", roomId: room.id, conversationId: room.id,
        assigneeUserId: member.id, assignedByUserId: owner.id,
      });
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: member.id, taskId: task.id, action: "accept" }).task?.status, "in_progress");
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: owner.id, taskId: task.id, action: "accept" }).error, "forbidden");
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: outsider.id, taskId: task.id, action: "complete" }).error, "task_not_found");
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: member.id, taskId: task.id, action: "complete" }).task?.status, "done");
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: outsider.id, taskId: task.id, action: "reopen" }).error, "task_not_found");
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: owner.id, taskId: task.id, action: "reopen" }).task?.status, "open");
      const personal = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Личное" });
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: member.id, taskId: personal.id, action: "complete" }).error, "task_not_found");
      const reminder = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "Личное напоминание", schedule: { kind: "once", at: new Date().toISOString() } });
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: member.id, reminderId: reminder.id, action: "snooze" }).error, "forbidden");
      const snoozed = applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: owner.id, reminderId: reminder.id, action: "snooze", minutes: 15, nowIso: new Date().toISOString() });
      assert.equal(snoozed.ok, true);
      assert.equal(applyTaskAction(store, { tenantId: owner.tenantId, actorUserId: owner.id, taskId: personal.id, action: "snooze", minutes: 15 }).reminder?.taskId, personal.id);
    } finally {
      store.close();
    }
  });

  it("pending proposals: own accept once, foreign/expired rejected, declined stays", () => {
    const { store, owner, member } = setup();
    try {
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa" });
      const id = store.createPendingProposal({
        tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id, kind: "task",
        payload: { name: "task_create", args: { title: "Из предложения" } },
      });
      const found = store.getPendingProposal(id);
      assert.equal(found?.status, "pending");
      assert.equal(found?.kind, "task");
      assert.equal(store.consumePendingProposal(id, member.id, new Date().toISOString()), false, "foreign rejected");
      assert.equal(store.consumePendingProposal(id, owner.id, new Date().toISOString()), true);
      assert.equal(store.consumePendingProposal(id, owner.id, new Date().toISOString()), false, "second accept rejected");
      assert.equal(store.getPendingProposal(id)?.status, "accepted");
      const expired = store.createPendingProposal({ tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id, payload: { name: "task_create", args: { title: "Просрочено" } }, ttlMs: -1000 });
      assert.equal(store.consumePendingProposal(expired, owner.id, new Date().toISOString()), false);
      assert.equal(store.getPendingProposal(expired)?.status, "expired");
      const decline = store.createPendingProposal({ tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id, payload: { name: "task_create", args: { title: "Отказ" } } });
      assert.equal(store.declinePendingProposal(decline, owner.id, new Date().toISOString()), true);
      assert.equal(store.getPendingProposal(decline)?.status, "declined");
      assert.equal(store.declinePendingProposal(decline, owner.id, new Date().toISOString()), false);
    } finally {
      store.close();
    }
  });
});
