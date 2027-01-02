import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { deriveTaskActionKey, signTaskAction, TASK_ACTION_TTL_MS } from "./app/notifications/task-action.js";

const OWNER_TG = "777000811";
const MASTER = Buffer.alloc(32, 44);
const TASK_SECRET = deriveTaskActionKey(MASTER);
const NOW = new Date("2026-12-19T10:00:00.000Z");

describe("Calendar & Tasks v2 API", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let owner: ReturnType<ReturnType<typeof openSecretaryStore>["ensureOwner"]>;
  let member: ReturnType<ReturnType<typeof openSecretaryStore>["createUser"]>;
  let outsider: ReturnType<ReturnType<typeof openSecretaryStore>["createUser"]>;
  let viewer: ReturnType<ReturnType<typeof openSecretaryStore>["createUser"]>;
  let roomId = "";
  let ownerCookie = "";
  let memberCookie = "";
  let outsiderCookie = "";
  let viewerCookie = "";
  let personalConversationId = "";

  function cookieFor(token: string): string {
    return `griha_app_session=${token}`;
  }

  async function req(cookie: string, pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-calendar-api-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"), () => NOW);
    runtime = createSecretaryRuntime({
      store,
      config: { devMode: true, ownerTelegramId: OWNER_TG, masterKey: MASTER },
      now: () => NOW,
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    owner = store.ensureOwner(OWNER_TG, "Owner");
    member = store.createUser({ tenantId: owner.tenantId, displayName: "Member", role: "employee" });
    outsider = store.createUser({ tenantId: owner.tenantId, displayName: "Outsider", role: "employee" });
    viewer = store.createUser({ tenantId: owner.tenantId, displayName: "Viewer", role: "employee" });
    const space = store.ensureDefaultSpaceForTenant(owner.tenantId)!;
    store.addSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, userId: member.id, role: "member", addedBy: owner.id });
    store.addSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, userId: viewer.id, role: "member", addedBy: owner.id });
    store.removeSpaceMember({ spaceId: space.id, tenantId: owner.tenantId, actorId: owner.id, userId: outsider.id });
    const room = store.createRoom({ tenantId: owner.tenantId, spaceId: space.id, creatorId: owner.id, title: "Склад", visibility: "space", memberIds: [member.id, viewer.id] });
    roomId = room.id;
    // viewer must be read-only in the room
    store.addConversationMember({ conversationId: room.id, tenantId: owner.tenantId, userId: viewer.id, role: "viewer", addedBy: owner.id });
    const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Личный чат" });
    personalConversationId = conv.id;
    ownerCookie = cookieFor(store.createSession(owner.id).token);
    memberCookie = cookieFor(store.createSession(member.id).token);
    outsiderCookie = cookieFor(store.createSession(outsider.id).token);
    viewerCookie = cookieFor(store.createSession(viewer.id).token);
  });

  after(() => {
    delete process.env.GRIHA_CALENDAR_TASKS_DISABLED;
    runtime.store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("handles task CRUD, assignment ACL, version conflicts and soft cancel", async () => {
    const due = "2026-12-20T15:00:00.000Z";
    const badPersonal = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Личное поручение", assigneeUserId: member.id }) });
    assert.equal(badPersonal.status, 400);
    assert.equal(((await badPersonal.json()) as { error: string }).error, "assignee_requires_room");
    const badAssignee = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Плохой исполнитель", roomId, dueAt: due, assigneeUserId: outsider.id }) });
    assert.equal(badAssignee.status, 400);
    assert.equal(((await badAssignee.json()) as { error: string }).error, "assignee_not_room_member");
    const viewerCreate = await req(viewerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "От viewer", roomId }) });
    assert.equal(viewerCreate.status, 403);
    assert.equal(((await viewerCreate.json()) as { error: string }).error, "conversation_read_only");

    const created = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Заказать воду", roomId, dueAt: due, priority: "high", assigneeUserId: member.id, idempotencyKey: "api-task-1" }) });
    assert.equal(created.status, 200);
    const createdBody = (await created.json()) as { ok: boolean; task: { id: string; version: number; roomId: string; assigneeUserId: string; status: string } };
    assert.equal(createdBody.task.version, 1);
    assert.equal(createdBody.task.roomId, roomId);
    assert.equal(createdBody.task.assigneeUserId, member.id);
    const taskId = createdBody.task.id;
    const dedup = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Другой заголовок", idempotencyKey: "api-task-1" }) });
    assert.equal(((await dedup.json()) as { deduplicated?: boolean }).deduplicated, true);

    const personal = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Личная задача", dueAt: "2026-12-18T10:00:00.000Z" }) });
    const personalId = ((await personal.json()) as { task: { id: string } }).task.id;

    const memberList = await req(memberCookie, "/api/app/tasks");
    const memberTasks = ((await memberList.json()) as { tasks: Array<{ id: string; overdue?: boolean }> }).tasks;
    assert.ok(memberTasks.some((t) => t.id === taskId));
    assert.ok(!memberTasks.some((t) => t.id === personalId));
    const ownerList = await req(ownerCookie, "/api/app/tasks");
    const ownerTasks = ((await ownerList.json()) as { tasks: Array<{ id: string; overdue?: boolean }> }).tasks;
    assert.equal(ownerTasks[0]?.id, personalId, "overdue first");
    assert.equal(ownerTasks[0]?.overdue, true);
    const roomsOnly = await req(ownerCookie, "/api/app/tasks?scope=rooms");
    assert.ok(((await roomsOnly.json()) as { tasks: Array<{ roomId?: string }> }).tasks.every((t) => Boolean(t.roomId)));

    const foreignComplete = await req(memberCookie, `/api/app/tasks/${personalId}/complete`, { method: "POST" });
    assert.equal(foreignComplete.status, 404);
    assert.equal(((await foreignComplete.json()) as { error: string }).error, "task_not_found");

    const accept = await req(memberCookie, `/api/app/tasks/${taskId}/accept`, { method: "POST" });
    assert.equal(accept.status, 200);
    assert.equal(((await accept.json()) as { task: { status: string } }).task.status, "in_progress");
    const acceptAgain = await req(ownerCookie, `/api/app/tasks/${taskId}/accept`, { method: "POST" });
    assert.equal(acceptAgain.status, 403);

    const conflict = await req(ownerCookie, `/api/app/tasks/${taskId}`, { method: "PATCH", body: JSON.stringify({ title: "Не то", version: 99 }) });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as { error: string }).error, "version_conflict");
    const patch = await req(ownerCookie, `/api/app/tasks/${taskId}`, { method: "PATCH", body: JSON.stringify({ title: "Заказать воду 2", version: 2 }) });
    assert.equal(patch.status, 200);
    assert.equal(((await patch.json()) as { task: { version: number } }).task.version, 3);

    const complete = await req(memberCookie, `/api/app/tasks/${taskId}/complete`, { method: "POST" });
    assert.equal(complete.status, 200);
    assert.equal(((await complete.json()) as { task: { status: string } }).task.status, "done");
    const reopen = await req(ownerCookie, `/api/app/tasks/${taskId}/reopen`, { method: "POST" });
    assert.equal(reopen.status, 200);
    assert.equal(((await reopen.json()) as { task: { status: string } }).task.status, "open");

    const cancelled = await req(ownerCookie, `/api/app/tasks/${taskId}`, { method: "DELETE" });
    assert.equal(cancelled.status, 200);
    assert.equal(((await cancelled.json()) as { task: { status: string } }).task.status, "cancelled");
    const cancelledList = await req(ownerCookie, "/api/app/tasks?status=cancelled");
    assert.ok(((await cancelledList.json()) as { tasks: Array<{ id: string }> }).tasks.some((t) => t.id === taskId));
  });

  it("handles events, calendar aggregation, schedule prefs and kill switch", async () => {
    const bad = await req(ownerCookie, "/api/app/events", { method: "POST", body: JSON.stringify({ title: "Плохое", startsAt: "2026-12-20T12:00:00.000Z", endsAt: "2026-12-20T11:00:00.000Z" }) });
    assert.equal(bad.status, 400);
    const created = await req(ownerCookie, "/api/app/events", { method: "POST", body: JSON.stringify({ title: "Встреча", startsAt: "2026-12-20T12:00:00.000Z", endsAt: "2026-12-20T13:00:00.000Z", location: "Zoom", idempotencyKey: "evt-1" }) });
    assert.equal(created.status, 200);
    const eventBody = (await created.json()) as { event: { id: string; version: number } };
    const eventId = eventBody.event.id;
    const dedup = await req(ownerCookie, "/api/app/events", { method: "POST", body: JSON.stringify({ title: "Дубль", startsAt: "2026-12-20T12:00:00.000Z", endsAt: "2026-12-20T13:00:00.000Z", idempotencyKey: "evt-1" }) });
    assert.equal(((await dedup.json()) as { deduplicated?: boolean }).deduplicated, true);
    const evConflict = await req(ownerCookie, `/api/app/events/${eventId}`, { method: "PATCH", body: JSON.stringify({ title: "X", version: 9 }) });
    assert.equal(evConflict.status, 409);
    const evPatch = await req(ownerCookie, `/api/app/events/${eventId}`, { method: "PATCH", body: JSON.stringify({ title: "Встреча 2", version: 1 }) });
    assert.equal(evPatch.status, 200);
    assert.equal(((await evPatch.json()) as { event: { version: number } }).event.version, 2);

    const task = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Дело на 20-е", dueAt: "2026-12-20T09:00:00.000Z" }) });
    assert.equal(task.status, 200);
    const reminder = await req(ownerCookie, "/api/app/reminders", { method: "POST", body: JSON.stringify({ text: "Напоминание на 20-е", schedule: { kind: "once", at: "2026-12-20T10:00:00.000Z" } }) });
    assert.equal(reminder.status, 200);

    const calendar = await req(ownerCookie, "/api/app/calendar?from=2026-12-19T21:00:00.000Z&to=2026-12-20T20:59:59.000Z");
    assert.equal(calendar.status, 200);
    const calBody = (await calendar.json()) as { timezone: string; days: Array<{ date: string; counts: { meeting: number; task: number; reminder: number }; items: Array<{ kind: string }> }> };
    const day = calBody.days.find((d) => d.date === "2026-12-20")!;
    assert.equal(day.counts.meeting, 1);
    assert.equal(day.counts.task, 1);
    assert.equal(day.counts.reminder, 1);
    assert.ok(day.items.some((i) => i.kind === "meeting"));
    const tooLong = await req(ownerCookie, "/api/app/calendar?from=2026-01-01T00:00:00.000Z&to=2026-04-01T00:00:00.000Z");
    assert.equal(tooLong.status, 400);

    const cancelEvent = await req(ownerCookie, `/api/app/events/${eventId}/cancel`, { method: "POST" });
    assert.equal(cancelEvent.status, 200);
    assert.equal(((await cancelEvent.json()) as { event: { status: string } }).event.status, "cancelled");
    const calendarAfter = await req(ownerCookie, "/api/app/calendar?from=2026-12-19T21:00:00.000Z&to=2026-12-20T20:59:59.000Z");
    const calAfter = (await calendarAfter.json()) as { days: Array<{ date: string; counts: { meeting: number } }> };
    assert.equal(calAfter.days.find((d) => d.date === "2026-12-20")?.counts.meeting, 0);

    const prefs = await req(ownerCookie, "/api/app/schedule-prefs");
    assert.equal(prefs.status, 200);
    const prefsBody = (await prefs.json()) as { prefs: { quietStart: string; quietEnd: string; digestAt: string; defaultChannel: string; followupAfterMin: number } };
    assert.equal(prefsBody.prefs.quietStart, "23:00");
    assert.equal(prefsBody.prefs.quietEnd, "08:00");
    const badPrefs = await req(ownerCookie, "/api/app/schedule-prefs", { method: "PATCH", body: JSON.stringify({ quietStart: "25:99" }) });
    assert.equal(badPrefs.status, 400);
    const patchPrefs = await req(ownerCookie, "/api/app/schedule-prefs", { method: "PATCH", body: JSON.stringify({ quietStart: "22:30", followupAfterMin: 60 }) });
    assert.equal(patchPrefs.status, 200);
    assert.equal(((await patchPrefs.json()) as { prefs: { quietStart: string; followupAfterMin: number } }).prefs.quietStart, "22:30");

    process.env.GRIHA_CALENDAR_TASKS_DISABLED = "1";
    try {
      const disabled = await req(ownerCookie, "/api/app/calendar?from=2026-12-19T21:00:00.000Z&to=2026-12-20T20:59:59.000Z");
      assert.equal(disabled.status, 404);
      assert.equal(((await disabled.json()) as { error: string }).error, "feature_disabled");
      const disabledProposals = await req(ownerCookie, "/api/app/proposals");
      assert.equal(disabledProposals.status, 404);
      assert.equal(((await disabledProposals.json()) as { error: string }).error, "feature_disabled");
    } finally {
      delete process.env.GRIHA_CALENDAR_TASKS_DISABLED;
    }
  });

  it("recalculates relative reminders and supports snooze/done", async () => {
    const due = "2026-12-22T15:00:00.000Z";
    const task = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Сдать отчёт", dueAt: due }) });
    const taskId = ((await task.json()) as { task: { id: string } }).task.id;
    const reminder = await req(ownerCookie, "/api/app/reminders", { method: "POST", body: JSON.stringify({ text: "За день до отчёта", kind: "relative", taskId, before: { days: 1 } }) });
    assert.equal(reminder.status, 200);
    const remBody = (await reminder.json()) as { reminder: { id: string; nextRunAt: string } };
    assert.equal(remBody.reminder.nextRunAt, "2026-12-21T15:00:00.000Z");
    const moved = await req(ownerCookie, `/api/app/tasks/${taskId}`, { method: "PATCH", body: JSON.stringify({ dueAt: "2026-12-23T15:00:00.000Z" }) });
    assert.equal(moved.status, 200);
    const reminders = await req(ownerCookie, "/api/app/reminders");
    const list = ((await reminders.json()) as { reminders: Array<{ id: string; nextRunAt: string }> }).reminders;
    assert.equal(list.find((r) => r.id === remBody.reminder.id)?.nextRunAt, "2026-12-22T15:00:00.000Z");
    const snooze = await req(ownerCookie, `/api/app/reminders/${remBody.reminder.id}/snooze`, { method: "POST", body: JSON.stringify({ minutes: 30 }) });
    assert.equal(snooze.status, 200);
    const snoozed = ((await snooze.json()) as { reminder: { nextRunAt: string; status: string } }).reminder;
    assert.equal(snoozed.nextRunAt, "2026-12-19T10:30:00.000Z");
    assert.equal(snoozed.status, "active");
    const badSnooze = await req(ownerCookie, `/api/app/reminders/${remBody.reminder.id}/snooze`, { method: "POST", body: JSON.stringify({ minutes: 1 }) });
    assert.equal(badSnooze.status, 400);
    const done = await req(ownerCookie, `/api/app/reminders/${remBody.reminder.id}/done`, { method: "POST" });
    assert.equal(done.status, 200);
    assert.equal(((await done.json()) as { reminder: { status: string } }).reminder.status, "done");
  });

  it("enforces one-shot signed action tokens on notification routes", async () => {
    const task = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Закрыть кнопкой", dueAt: "2026-12-19T09:00:00.000Z" }) });
    const taskId = ((await task.json()) as { task: { id: string } }).task.id;
    const token = signTaskAction({ taskId, userId: owner.id, tenantId: owner.tenantId, expiresAtMs: NOW.getTime() + TASK_ACTION_TTL_MS, secret: TASK_SECRET });
    const ok = await req(ownerCookie, `/api/app/tasks/${taskId}/complete`, { method: "POST", headers: { "x-griha-action-token": token } });
    assert.equal(ok.status, 200);
    const replay = await req(ownerCookie, `/api/app/tasks/${taskId}/complete`, { method: "POST", headers: { "x-griha-action-token": token } });
    assert.equal(replay.status, 409);
    assert.equal(((await replay.json()) as { error: string }).error, "task_action_token_reused");

    const otherTask = await req(ownerCookie, "/api/app/tasks", { method: "POST", body: JSON.stringify({ title: "Другая" }) });
    const otherId = ((await otherTask.json()) as { task: { id: string } }).task.id;
    const wrongTargetToken = signTaskAction({ taskId: otherId, userId: owner.id, tenantId: owner.tenantId, expiresAtMs: NOW.getTime() + 60_000, secret: TASK_SECRET });
    const wrongTarget = await req(ownerCookie, `/api/app/tasks/${taskId}/complete`, { method: "POST", headers: { "x-griha-action-token": wrongTargetToken } });
    assert.equal(wrongTarget.status, 403);
    const wrongUserToken = signTaskAction({ taskId: otherId, userId: member.id, tenantId: owner.tenantId, expiresAtMs: NOW.getTime() + 60_000, secret: TASK_SECRET });
    const wrongUser = await req(ownerCookie, `/api/app/tasks/${otherId}/complete`, { method: "POST", headers: { "x-griha-action-token": wrongUserToken } });
    assert.equal(wrongUser.status, 403);
    const expiredToken = signTaskAction({ taskId: otherId, userId: owner.id, tenantId: owner.tenantId, expiresAtMs: NOW.getTime() - 1000, secret: TASK_SECRET });
    const expired = await req(ownerCookie, `/api/app/tasks/${otherId}/complete`, { method: "POST", headers: { "x-griha-action-token": expiredToken } });
    assert.equal(expired.status, 401);
    assert.equal(((await expired.json()) as { error: string }).error, "task_action_token_expired");

    const reminder = await req(ownerCookie, "/api/app/reminders", { method: "POST", body: JSON.stringify({ text: "Кнопка снизу", schedule: { kind: "once", at: "2026-12-19T11:00:00.000Z" } }) });
    const reminderId = ((await reminder.json()) as { reminder: { id: string } }).reminder.id;
    const remToken = signTaskAction({ reminderId, taskId: otherId, userId: owner.id, tenantId: owner.tenantId, expiresAtMs: NOW.getTime() + 60_000, secret: TASK_SECRET });
    const snooze = await req(ownerCookie, `/api/app/reminders/${reminderId}/snooze`, { method: "POST", headers: { "x-griha-action-token": remToken }, body: JSON.stringify({ minutes: 15 }) });
    assert.equal(snooze.status, 200);
    assert.equal(((await snooze.json()) as { reminder: { nextRunAt: string } }).reminder.nextRunAt, "2026-12-19T10:15:00.000Z");
  });

  it("validates and executes pending proposals with tenant/user ACL", async () => {
    const created = await req(ownerCookie, "/api/app/proposals", {
      method: "POST",
      body: JSON.stringify({ conversationId: personalConversationId, kind: "task", payload: { name: "task_create", args: { title: "Из предложения", roomId } } }),
    });
    assert.equal(created.status, 200);
    const proposalId = ((await created.json()) as { proposal: { id: string } }).proposal.id;
    const foreign = await req(memberCookie, `/api/app/proposals/${proposalId}/accept`, { method: "POST" });
    assert.equal(foreign.status, 404);
    const accept = await req(ownerCookie, `/api/app/proposals/${proposalId}/accept`, { method: "POST" });
    assert.equal(accept.status, 200);
    const accepted = (await accept.json()) as { ok: boolean; result: { ok: boolean; task?: { title: string } } };
    assert.equal(accepted.result.ok, true);
    assert.equal(accepted.result.task?.title, "Из предложения");
    const replay = await req(ownerCookie, `/api/app/proposals/${proposalId}/accept`, { method: "POST" });
    assert.equal(replay.status, 404);

    const decline = await req(ownerCookie, "/api/app/proposals", {
      method: "POST",
      body: JSON.stringify({ conversationId: personalConversationId, payload: { name: "task_create", args: { title: "Отклонённое" } } }),
    });
    const declineId = ((await decline.json()) as { proposal: { id: string } }).proposal.id;
    const declined = await req(ownerCookie, `/api/app/proposals/${declineId}/decline`, { method: "POST" });
    assert.equal(declined.status, 200);
    assert.equal(((await declined.json()) as { proposal: { status: string } }).proposal.status, "declined");

    const expiredId = runtime.store.createPendingProposal({ tenantId: owner.tenantId, userId: owner.id, conversationId: personalConversationId, payload: { name: "task_create", args: { title: "Старое" } }, ttlMs: -1000 });
    const expired = await req(ownerCookie, `/api/app/proposals/${expiredId}/accept`, { method: "POST" });
    assert.equal(expired.status, 404);

    const badPayload = await req(ownerCookie, "/api/app/proposals", {
      method: "POST",
      body: JSON.stringify({ conversationId: personalConversationId, roomId, payload: { name: "task_create", args: { title: "Не тому", roomId, assigneeUserId: outsider.id } } }),
    });
    assert.equal(badPayload.status, 200);
    const badId = ((await badPayload.json()) as { proposal: { id: string } }).proposal.id;
    const badAccept = await req(ownerCookie, `/api/app/proposals/${badId}/accept`, { method: "POST" });
    assert.equal(badAccept.status, 400);
    assert.equal(((await badAccept.json()) as { error: string }).error, "assignee_not_room_member");
    const stillPending = await req(ownerCookie, "/api/app/proposals?status=pending");
    assert.ok(((await stillPending.json()) as { proposals: Array<{ id: string; status: string }> }).proposals.some((p) => p.id === badId && p.status === "pending"));
  });
});
