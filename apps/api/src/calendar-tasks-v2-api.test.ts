import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAppWithRuntime } from "./index.js";

const OWNER = "777000222";
const MASTER = Buffer.alloc(32, 9);

let home = "";
let runtime: ReturnType<typeof createAppWithRuntime>;
let app: ReturnType<typeof createAppWithRuntime>["app"];
let ownerCookie = "";
let adaCookie = "";
let bobCookie = "";
let outsiderCookie = "";
let adaId = "";
let bobId = "";
let outsiderId = "";
let roomId = "";
let ownerId = "";

async function call(cookie: string, pathname: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await app.request(pathname, {
    ...init,
    headers: { ...(init.headers ?? {}), Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}) },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-ctv2-api-"));
  process.env.GRISH_AI_HOME = home;
  runtime = createAppWithRuntime({
    apiKey: "test-key",
    secretary: { config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") } },
  });
  app = runtime.app;
  const store = runtime.secretaryRuntime!.store;
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  ownerCookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
  const owner = store.getUserByTelegramId(OWNER)!;
  ownerId = owner.id;
  const ada = store.createUser({ tenantId: owner.tenantId, displayName: "Ада", role: "employee" });
  const bob = store.createUser({ tenantId: owner.tenantId, displayName: "Боб", role: "employee" });
  const outsider = store.createUser({ tenantId: owner.tenantId, displayName: "Чужой", role: "employee" });
  adaId = ada.id;
  bobId = bob.id;
  outsiderId = outsider.id;
  const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
  store.removeSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, actorId: owner.id, userId: outsider.id });
  const room = store.createRoom({ tenantId: owner.tenantId, spaceId: space.id, creatorId: owner.id, title: "Склад", visibility: "space", memberIds: [ada.id, bob.id] });
  roomId = room.id;
  adaCookie = `griha_app_session=${store.createSession(ada.id).token}`;
  bobCookie = `griha_app_session=${store.createSession(bob.id).token}`;
  outsiderCookie = `griha_app_session=${store.createSession(outsider.id).token}`;
});

after(() => {
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W2: API задач и поручений", () => {
  it("поручение в комнате: исполнитель обязан быть участником и не viewer", async () => {
    const notMember = await call(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "x", roomId, assigneeUserId: outsiderId }) });
    assert.equal(notMember.status, 400);
    assert.equal(notMember.body.error, "assignee_not_room_member");
    const store = runtime.secretaryRuntime!.store;
    store.updateRoomMemberRole({ roomId, tenantId: ownerId ? store.getUser(ownerId)!.tenantId : "", userId: bobId, role: "viewer" });
    const viewer = await call(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "x", roomId, assigneeUserId: bobId }) });
    assert.equal(viewer.status, 400);
    assert.equal(viewer.body.error, "assignee_is_viewer");
    const personal = await call(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "x", assigneeUserId: adaId }) });
    assert.equal(personal.status, 400);
    assert.equal(personal.body.details.reason, "assignee_requires_room");
  });

  it("полный цикл поручения, version-контракт и мягкое удаление", async () => {
    const created = await call(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Собрать заказ", roomId, assigneeUserId: adaId, dueAt: "2027-02-01T10:00:00.000Z" }) });
    assert.equal(created.status, 200);
    const task = created.body.task;
    assert.equal(task.version, 1);
    assert.equal(task.assigneeUserId, adaId);
    assert.equal(task.assignedByUserId, ownerId);
    assert.equal(task.roomId, roomId);

    // исполнитель принимает
    const accepted = await call(adaCookie, `/api/app/tasks/${task.id}/accept`, { method: "POST", body: "{}" });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.task.status, "in_progress");
    assert.equal(accepted.body.task.version, 2);

    // устаревшая версия → 409
    const stale = await call(ownerCookie, `/api/app/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ title: "старая", version: 1 }) });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, "version_conflict");
    assert.equal(stale.body.details.currentVersion, 2);

    // поручивший (owner комнаты) с верной версией → 200
    const byAssigner = await call(ownerCookie, `/api/app/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ details: "поручик", version: 2 }) });
    assert.equal(byAssigner.status, 200);
    assert.equal(byAssigner.body.task.version, 3);

    // без версии → last-write-wins
    const noVersion = await call(adaCookie, `/api/app/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ priority: "high" }) });
    assert.equal(noVersion.status, 200);
    assert.equal(noVersion.body.task.version, 4);

    // посторонний → 404
    const foreign = await call(outsiderCookie, `/api/app/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ title: "чужое" }) });
    assert.equal(foreign.status, 404);

    // viewer комнаты → 403
    const store = runtime.secretaryRuntime!.store;
    const owner = store.getUser(ownerId)!;
    store.updateRoomMemberRole({ roomId, tenantId: owner.tenantId, userId: bobId, role: "viewer" });
    const viewerEdit = await call(bobCookie, `/api/app/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ title: "viewer" }) });
    assert.equal(viewerEdit.status, 404, "viewer комнаты не редактирует (как и раньше — 404)");

    // мягкое удаление: status=cancelled, запись остаётся
    const del = await call(adaCookie, `/api/app/tasks/${task.id}`, { method: "DELETE" });
    assert.equal(del.status, 200);
    assert.equal(del.body.task.status, "cancelled");
    assert.ok(store.getTask(task.id));
    const delForeign = await call(outsiderCookie, `/api/app/tasks/${task.id}`, { method: "DELETE" });
    assert.equal(delForeign.status, 404);

    // фильтры
    const mine = await call(adaCookie, "/api/app/tasks?scope=mine&status=cancelled,done");
    assert.equal(mine.status, 200);
    assert.equal(mine.body.tasks.some((t: any) => t.id === task.id), true);
    const rooms = await call(adaCookie, "/api/app/tasks?scope=rooms");
    assert.equal(rooms.body.tasks.every((t: any) => Boolean(t.roomId)), true);
  });

  it("idempotencyKey: повторный POST не создаёт дубль", async () => {
    const body = JSON.stringify({ title: "Один раз", idempotencyKey: "api-idem-1" });
    const a = await call(ownerCookie, "/api/app/tasks", { method: "POST", body });
    const b = await call(ownerCookie, "/api/app/tasks", { method: "POST", body });
    assert.equal(a.body.task.id, b.body.task.id);
  });
});

describe("W2: события, календарь, настройки расписания, напоминания", () => {
  it("события: CRUD, version 409, отмена, проверка диапазона календаря", async () => {
    const created = await call(ownerCookie, "/api/app/events", { method: "POST", body: JSON.stringify({ title: "Смена", startsAt: "2027-02-01T08:00:00.000Z", endsAt: "2027-02-01T16:00:00.000Z", roomId }) });
    assert.equal(created.status, 200);
    const ev = created.body.event;
    assert.equal(ev.version, 1);
    const list = await call(adaCookie, "/api/app/events?from=2027-02-01T00:00:00.000Z&to=2027-02-02T00:00:00.000Z");
    assert.equal(list.body.events.some((e: any) => e.id === ev.id), true);
    const bad = await call(ownerCookie, "/api/app/events", { method: "POST", body: JSON.stringify({ title: "x", startsAt: "2027-02-01T16:00:00.000Z", endsAt: "2027-02-01T08:00:00.000Z" }) });
    assert.equal(bad.status, 400);
    const upd = await call(adaCookie, `/api/app/events/${ev.id}`, { method: "PATCH", body: JSON.stringify({ title: "Смена утро", version: 1 }) });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.event.version, 2);
    const stale = await call(adaCookie, `/api/app/events/${ev.id}`, { method: "PATCH", body: JSON.stringify({ title: "x", version: 1 }) });
    assert.equal(stale.status, 409);
    const cal = await call(ownerCookie, "/api/app/calendar?from=2027-02-01T00:00:00.000Z&to=2027-02-03T00:00:00.000Z");
    assert.equal(cal.status, 200);
    assert.equal(cal.body.days.some((d: any) => d.events.some((e: any) => e.id === ev.id)), true);
    const tooBig = await call(ownerCookie, "/api/app/calendar?from=2027-01-01T00:00:00.000Z&to=2027-06-01T00:00:00.000Z");
    assert.equal(tooBig.status, 400);
    const cancel = await call(ownerCookie, `/api/app/events/${ev.id}/cancel`, { method: "POST", body: "{}" });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.event.status, "cancelled");
    const afterCancel = await call(adaCookie, "/api/app/events?from=2027-02-01T00:00:00.000Z&to=2027-02-02T00:00:00.000Z");
    assert.equal(afterCancel.body.events.some((e: any) => e.id === ev.id), false);
  });

  it("schedule-prefs: чтение и обновление", async () => {
    const get = await call(ownerCookie, "/api/app/schedule-prefs");
    assert.equal(get.status, 200);
    assert.equal(get.body.prefs.quietStart, "23:00");
    const bad = await call(ownerCookie, "/api/app/schedule-prefs", { method: "PATCH", body: JSON.stringify({ quietStart: "25:00" }) });
    assert.equal(bad.status, 400);
    const patch = await call(ownerCookie, "/api/app/schedule-prefs", { method: "PATCH", body: JSON.stringify({ digestAt: "09:15", followupAfterMin: 90 }) });
    assert.equal(patch.status, 200);
    assert.equal(patch.body.prefs.digestAt, "09:15");
    assert.equal(patch.body.prefs.followupAfterMin, 90);
  });

  it("напоминания: relative от срока задачи, done, snooze без minutes → 15", async () => {
    const task = await call(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Сдать отчёт", dueAt: "2027-02-10T12:00:00.000Z" }) });
    const rel = await call(ownerCookie, "/api/app/reminders", { method: "POST", body: JSON.stringify({ text: "За час до сдачи", kind: "relative", taskId: task.body.task.id, before: { hours: 1 } }) });
    assert.equal(rel.status, 200);
    assert.equal(rel.body.reminder.nextRunAt, "2027-02-10T11:00:00.000Z");
    assert.equal(rel.body.reminder.kind, "relative");
    const noDue = await call(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Без срока" }) });
    const badRel = await call(ownerCookie, "/api/app/reminders", { method: "POST", body: JSON.stringify({ text: "x", kind: "relative", taskId: noDue.body.task.id, before: { hours: 1 } }) });
    assert.equal(badRel.status, 400);
    const done = await call(ownerCookie, `/api/app/reminders/${rel.body.reminder.id}/done`, { method: "POST", body: "{}" });
    assert.equal(done.status, 200);
    assert.equal(done.body.reminder.status, "done");
    assert.equal(done.body.reminder.nextRunAt, undefined);
    const abs = await call(ownerCookie, "/api/app/reminders", { method: "POST", body: JSON.stringify({ text: "Абс", schedule: { kind: "once", at: "2027-02-01T09:00:00.000Z" } }) });
    const before = Date.now();
    const snooze = await call(ownerCookie, `/api/app/reminders/${abs.body.reminder.id}/snooze`, { method: "POST", body: "{}" });
    assert.equal(snooze.status, 200);
    const delta = new Date(snooze.body.reminder.nextRunAt).getTime() - before;
    assert.ok(delta >= 14 * 60_000 && delta <= 17 * 60_000, `ожидали ~15 минут, получили ${delta} мс`);
  });
});
