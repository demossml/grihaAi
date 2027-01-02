import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openSecretaryStore } from "./index.js";
import { nextOccurrence, quietDeferUntil, localYMD } from "@griha/secretary-core";

function setup() {
  const store = openSecretaryStore(":memory:");
  const owner = store.ensureOwner("780000111", "Owner");
  const ada = store.createUser({ tenantId: owner.tenantId, displayName: "Ада", role: "employee" });
  const bob = store.createUser({ tenantId: owner.tenantId, displayName: "Боб", role: "employee" });
  const outsider = store.createUser({ tenantId: owner.tenantId, displayName: "Посторонний", role: "employee" });
  const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
  store.removeSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, actorId: owner.id, userId: outsider.id });
  const room = store.createRoom({ tenantId: owner.tenantId, spaceId: space.id, creatorId: owner.id, title: "Склад", visibility: "space", memberIds: [ada.id, bob.id] });
  return { store, owner, ada, bob, outsider, room };
}

describe("W1: модель данных v2", () => {
  it("room_id бэкфилл: комната → room_id, личный чат → NULL (provenance остаётся)", () => {
    const { store, owner, ada, room } = setup();
    const personal = store.createConversation({ tenantId: owner.tenantId, userId: ada.id, channel: "pwa", title: "Личный с Гришей", kind: "personal" });
    const legacyRoomTask = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Старая комнатная", conversationId: room.id });
    const legacyPersonalTask = store.createTask({ tenantId: owner.tenantId, userId: ada.id, title: "Личная", conversationId: personal.id });
    // createTask без roomId имитирует «старую» запись: room_id пуст → бэкфилл миграции
    store.backfillTaskRoomIds();
    assert.equal(store.getTask(legacyRoomTask.id)!.roomId, room.id);
    const saved = store.getTask(legacyPersonalTask.id)!;
    assert.equal(saved.roomId, undefined);
    assert.equal(saved.conversationId, personal.id);
    assert.equal(store.backfillTaskRoomIds(), 0, "повторный запуск идемпотентен");
    store.close();
  });

  it("idempotencyKey: повторный createTask возвращает ту же задачу", () => {
    const { store, owner } = setup();
    const a = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Позвонить", idempotencyKey: "k-1" });
    const b = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Позвонить", idempotencyKey: "k-1" });
    assert.equal(a.id, b.id);
    assert.equal(store.listTasks(owner.tenantId, owner.id).length, 1);
    store.close();
  });

  it("listTasksFiltered: scope, статусы, видимость комнатной задачи для участников", () => {
    const { store, owner, ada, outsider, room } = setup();
    store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Личная owner", dueAt: "2027-01-05T10:00:00.000Z" });
    store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Комнатная", roomId: room.id, assigneeUserId: ada.id, assignedByUserId: owner.id, dueAt: "2027-01-03T10:00:00.000Z" });
    const all = store.listTasksFiltered(owner.tenantId, ada.id, {});
    assert.deepEqual(all.map((t) => t.title), ["Комнатная"]);
    assert.equal(store.listTasksFiltered(owner.tenantId, outsider.id, {}).length, 0);
    assert.equal(store.listTasksFiltered(owner.tenantId, owner.id, { scope: "mine" }).length, 2, "свои + поручённые/созданные владельцем");
    assert.equal(store.listTasksFiltered(owner.tenantId, ada.id, { scope: "mine" }).length, 1, "исполнителю — только порученное");
    assert.equal(store.listTasksFiltered(owner.tenantId, ada.id, { scope: "rooms" }).length, 1);
    assert.equal(store.listTasksFiltered(owner.tenantId, owner.id, { status: ["done"] }).length, 0);
    store.close();
  });

  it("version и ACL: исполнитель, поручивший и owner комнаты редактируют комнатную задачу; устаревшая версия → 409; viewer → forbidden", () => {
    const { store, owner, ada, bob, outsider, room } = setup();
    const task = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Собрать заказ", roomId: room.id, assigneeUserId: ada.id, assignedByUserId: owner.id });
    assert.equal(task.version, 1);
    const byAssignee = store.updateTaskActor(task.id, owner.tenantId, ada.id, { title: "Собрать заказ №1", version: 1 });
    assert.equal(byAssignee.ok, true);
    if (byAssignee.ok) assert.equal(byAssignee.task.version, 2);
    const stale = store.updateTaskActor(task.id, owner.tenantId, bob.id, { title: "Старая версия", version: 1 });
    assert.equal(stale.ok, false);
    if (!stale.ok) { assert.equal(stale.reason, "version_conflict"); assert.equal(stale.currentVersion, 2); }
    const byAssigner = store.updateTaskActor(task.id, owner.tenantId, owner.id, { details: "поручик" }); // без version → last-write-wins
    assert.equal(byAssigner.ok, true);
    const byOutsider = store.updateTaskActor(task.id, owner.tenantId, outsider.id, { title: "чужое" });
    assert.equal(byOutsider.ok, false);
    if (!byOutsider.ok) assert.equal(byOutsider.reason, "not_found");
    // viewer комнаты
    store.updateRoomMemberRole({ roomId: room.id, tenantId: owner.tenantId, userId: bob.id, role: "viewer" });
    const byViewer = store.updateTaskActor(task.id, owner.tenantId, bob.id, { title: "viewer" });
    assert.equal(byViewer.ok, false);
    if (!byViewer.ok) assert.equal(byViewer.reason, "forbidden");
    store.close();
  });

  it("taskAction: accept/decline/complete/reopen + закрытие задачи гасит напоминания", () => {
    const { store, owner, ada, room } = setup();
    const task = store.createTask({ tenantId: owner.tenantId, userId: owner.id, title: "Проверить", roomId: room.id, assigneeUserId: ada.id, assignedByUserId: owner.id, dueAt: "2027-01-05T10:00:00.000Z" });
    const rem = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "Проверить", schedule: { kind: "once", at: "2027-01-05T09:00:00.000Z" }, nextRunAt: "2027-01-05T09:00:00.000Z", taskId: task.id });
    const declined = store.taskAction(task.id, owner.tenantId, ada.id, "decline", { reason: "не моё" });
    assert.equal(declined.ok, true);
    if (declined.ok) { assert.equal(declined.task.status, "cancelled"); assert.equal(declined.task.declineReason, "не моё"); }
    assert.equal(store.getReminder(rem.id)!.status, "done");
    assert.equal(store.getReminder(rem.id)!.nextRunAt, undefined);
    const reopened = store.taskAction(task.id, owner.tenantId, owner.id, "reopen");
    assert.equal(reopened.ok, true);
    const accepted = store.taskAction(task.id, owner.tenantId, ada.id, "accept");
    assert.equal(accepted.ok, true);
    if (accepted.ok) { assert.equal(accepted.task.status, "in_progress"); assert.ok(accepted.task.acceptedAt); }
    const completed = store.taskAction(task.id, owner.tenantId, ada.id, "complete");
    assert.equal(completed.ok, true);
    if (completed.ok) assert.equal(completed.task.status, "done");
    store.close();
  });

  it("события: создание, видимость, version, отмена", () => {
    const { store, owner, ada, outsider, room } = setup();
    const ev = store.createCalendarEvent({ tenantId: owner.tenantId, userId: owner.id, title: "Смена", startsAt: "2027-01-05T08:00:00.000Z", endsAt: "2027-01-05T16:00:00.000Z", roomId: room.id });
    assert.equal(ev.version, 1);
    assert.equal(store.listCalendarEvents(owner.tenantId, ada.id, "2027-01-01T00:00:00.000Z", "2027-01-10T00:00:00.000Z").length, 1);
    assert.equal(store.listCalendarEvents(owner.tenantId, outsider.id, "2027-01-01T00:00:00.000Z", "2027-01-10T00:00:00.000Z").length, 0);
    const upd = store.updateEventActor(ev.id, owner.tenantId, ada.id, { title: "Смена утро", version: 1 });
    assert.equal(upd.ok, true);
    const stale = store.updateEventActor(ev.id, owner.tenantId, ada.id, { title: "x", version: 1 });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.reason, "version_conflict");
    const cancel = store.updateEventActor(ev.id, owner.tenantId, owner.id, { status: "cancelled" });
    assert.equal(cancel.ok, true);
    assert.equal(store.listCalendarEvents(owner.tenantId, owner.id, "2027-01-01T00:00:00.000Z", "2027-01-10T00:00:00.000Z").length, 0);
    store.close();
  });

  it("claimDueReminders: attempts растёт только на сорванных захватах, финализация сбрасывает; 5 успешных не паузят, 5 сорванных → paused", () => {
    const { store, owner } = setup();
    const rem = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "Зарядка", schedule: { kind: "rrule", rrule: "FREQ=DAILY", dtstart: "2027-01-01T07:00:00.000Z" }, nextRunAt: "2027-01-01T07:00:00.000Z" });
    let nextRun = "2027-01-01T07:00:00.000Z";
    for (let i = 1; i <= 7; i++) {
      const dueNow = new Date(new Date(nextRun).getTime() + 1000).toISOString();
      const claimed = store.claimDueReminders(dueNow);
      assert.equal(claimed.length, 1, `захват #${i}`);
      assert.equal(claimed[0].attempts, 1);
      nextRun = new Date(new Date(nextRun).getTime() + 86_400_000).toISOString();
      const ok = store.finalizeReminder(rem.id, claimed[0].claimToken!, { status: "active", nextRunAt: nextRun, lastRunAt: dueNow });
      assert.equal(ok, true);
      const after = store.getReminder(rem.id)!;
      assert.equal(after.attempts, 0, "финализация сбрасывает attempts");
      assert.equal(after.status, "active");
    }
    assert.equal(store.pauseExhaustedReminders(new Date().toISOString()).filter((r) => r.id === rem.id).length, 0, "7 успешных срабатываний не паузят");
    // теперь 5 сорванных подряд
    let t = new Date(nextRun).getTime() + 1000;
    for (let i = 0; i < 5; i++) {
      const now = new Date(t).toISOString();
      const claimed = store.claimDueReminders(now, 50, 60_000);
      assert.equal(claimed.length, 1, `сорванный захват #${i + 1}`);
      store.failReminderClaim(rem.id, claimed[0].claimToken!, "boom");
      t += 61_000; // lease истекла
    }
    const paused = store.pauseExhaustedReminders(new Date(t).toISOString());
    assert.equal(paused.some((r) => r.id === rem.id), true);
    assert.equal(store.getReminder(rem.id)!.status, "paused");
    assert.equal(store.getReminder(rem.id)!.lastError, "claim_lease_expired");
    store.close();
  });

  it("requeueStaleReminderClaims: упавший процесс не теряет напоминание и не дублирует claim", () => {
    const { store, owner } = setup();
    const rem = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "x", schedule: { kind: "once", at: "2027-01-02T10:00:00.000Z" }, nextRunAt: "2027-01-02T10:00:00.000Z" });
    const claimed = store.claimDueReminders("2027-01-02T10:00:05.000Z");
    assert.equal(claimed.length, 1);
    // процесс «упал» — lease истекла, next_run_at остался
    assert.equal(store.dueReminders("2027-01-02T10:00:05.000Z").length, 1);
    const requeued = store.requeueStaleReminderClaims(new Date(new Date("2027-01-02T10:00:05.000Z").getTime() + 61_000).toISOString());
    assert.equal(requeued, 1);
    const again = store.claimDueReminders(new Date(new Date("2027-01-02T10:00:05.000Z").getTime() + 62_000).toISOString());
    assert.equal(again.length, 1);
    assert.equal(again[0].attempts, 2);
    store.close();
  });

  it("follow-up: once получает слот, rrule перевзводит, пауза гасит", () => {
    const { store, owner } = setup();
    const once = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "одно", schedule: { kind: "once", at: "2027-01-02T10:00:00.000Z" }, nextRunAt: "2027-01-02T10:00:00.000Z" });
    const c = store.claimDueReminders("2027-01-02T10:00:05.000Z")[0];
    store.finalizeReminder(once.id, c.claimToken!, { status: "done", nextRunAt: null, followupAt: "2027-01-02T13:00:00.000Z", followupSentAt: null, lastRunAt: "2027-01-02T10:00:05.000Z" });
    assert.equal(store.dueFollowups("2027-01-02T12:59:00.000Z").length, 0);
    const due = store.dueFollowups("2027-01-02T13:00:01.000Z");
    assert.equal(due.length, 1, "follow-up у done-напоминания срабатывает");
    store.markFollowupSent(once.id, "2027-01-02T13:00:02.000Z");
    assert.equal(store.dueFollowups("2027-01-02T14:00:00.000Z").length, 0, "ровно один раз");
    // пауза гасит слот
    const r = store.createReminder({ tenantId: owner.tenantId, userId: owner.id, text: "rrule", schedule: { kind: "rrule", rrule: "FREQ=DAILY", dtstart: "2027-01-02T09:00:00.000Z" }, nextRunAt: "2027-01-02T09:00:00.000Z" });
    const c2 = store.claimDueReminders("2027-01-02T09:00:05.000Z").find((x) => x.id === r.id)!;
    store.finalizeReminder(r.id, c2.claimToken!, { status: "active", nextRunAt: "2027-01-03T09:00:00.000Z", followupAt: "2027-01-02T12:00:00.000Z", followupSentAt: null, lastRunAt: "2027-01-02T09:00:05.000Z" });
    store.setReminderStatus(r.id, owner.tenantId, owner.id, "paused");
    assert.equal(store.getReminder(r.id)!.followupAt, undefined);
    assert.equal(store.dueFollowups("2027-01-02T12:00:01.000Z").length, 0);
    store.close();
  });

  it("schedule prefs: дефолты и обновление", () => {
    const { store, owner } = setup();
    const prefs = store.getSchedulePrefs(owner.id);
    assert.equal(prefs.quietStart, "23:00");
    assert.equal(prefs.quietEnd, "08:00");
    assert.equal(prefs.defaultChannel, "both");
    assert.equal(prefs.followupAfterMin, 180);
    const upd = store.updateSchedulePrefs(owner.id, { digestAt: "09:30", followupAfterMin: 60 });
    assert.equal(upd.digestAt, "09:30");
    assert.equal(upd.followupAfterMin, 60);
    store.markDigestSent(owner.id, "2027-01-02");
    assert.equal(store.getSchedulePrefs(owner.id).digestSentOn, "2027-01-02");
    store.close();
  });
});

describe("nextOccurrence / quietDeferUntil (core)", () => {
  it("DAILY/WEEKLY/MONTHLY без BY* — прежнее поведение", () => {
    assert.equal(nextOccurrence({ kind: "rrule", rrule: "FREQ=DAILY", dtstart: "2027-01-01T07:00:00.000Z" }, "2027-01-01T07:00:00.000Z", "Europe/Moscow"), "2027-01-02T07:00:00.000Z");
    assert.equal(nextOccurrence({ kind: "rrule", rrule: "FREQ=WEEKLY;INTERVAL=2", dtstart: "2027-01-01T07:00:00.000Z" }, "2027-01-01T07:00:00.000Z", "Europe/Moscow"), "2027-01-15T07:00:00.000Z");
    assert.equal(nextOccurrence({ kind: "rrule", rrule: "FREQ=MONTHLY", dtstart: "2027-01-31T07:00:00.000Z" }, "2027-01-31T07:00:00.000Z", "Europe/Moscow"), "2027-02-28T07:00:00.000Z");
  });
  it("BYDAY: по будням", () => {
    // 2027-01-08 — пятница
    const next = nextOccurrence({ kind: "rrule", rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", dtstart: "2027-01-08T09:00:00.000Z" }, "2027-01-08T09:00:00.000Z", "Europe/Moscow");
    assert.equal(next, "2027-01-11T09:00:00.000Z");
  });
  it("BYMONTHDAY: клэмпинг к последнему дню и -1", () => {
    assert.equal(nextOccurrence({ kind: "rrule", rrule: "FREQ=MONTHLY;BYMONTHDAY=31", dtstart: "2027-01-31T09:00:00.000Z" }, "2027-03-31T09:00:00.000Z", "Europe/Moscow"), "2027-04-30T09:00:00.000Z");
    assert.equal(nextOccurrence({ kind: "rrule", rrule: "FREQ=MONTHLY;BYMONTHDAY=-1", dtstart: "2028-01-31T09:00:00.000Z" }, "2028-01-31T09:00:00.000Z", "Europe/Moscow"), "2028-02-29T09:00:00.000Z");
  });
  it("quietDeferUntil: внутри тихих часов → quiet_end в TZ; вне → undefined", () => {
    const inQuiet = quietDeferUntil("2027-01-02T21:30:00.000Z", "Europe/Moscow", "23:00", "08:00"); // 00:30 MSK
    assert.equal(inQuiet, "2027-01-03T05:00:00.000Z"); // 08:00 MSK
    const outside = quietDeferUntil("2027-01-02T10:00:00.000Z", "Europe/Moscow", "23:00", "08:00"); // 13:00 MSK
    assert.equal(outside, undefined);
    assert.equal(localYMD("2027-01-02T21:30:00.000Z", "Europe/Moscow"), "2027-01-03");
  });
});
