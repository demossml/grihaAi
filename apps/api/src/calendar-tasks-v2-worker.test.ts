import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

const OWNER_TG = "777000333";

function sse(events: unknown[]): Response {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close(); } }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function makeCtx(nowRef: { value: Date }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-ctv2-worker-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"), () => nowRef.value);
  const owner = store.ensureOwner(OWNER_TG, "Owner");
  const config = resolveSecretaryConfig({ devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 62), voiceDir: path.join(home, "voice") });
  const providers = new ProviderService(store, config, async () => sse([{ choices: [{ delta: { content: "ok" } }] }]));
  const worker = new TurnWorker(store, providers, () => nowRef.value);
  return { store, owner, worker, cleanup: () => { store.close(); delete process.env.GRISH_AI_HOME; fs.rmSync(home, { recursive: true, force: true }); } };
}

describe("W3: будильник v2 (lease-claim, follow-up, тихие часы, просрочка)", () => {
  it("7 успешных срабатываний rrule DAILY подряд не паузят правило (attempts сбрасывается)", async () => {
    const nowRef = { value: new Date("2027-01-02T04:55:00.000Z") };
    const ctx = makeCtx(nowRef);
    try {
      const reminder = ctx.store.createReminder({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        text: "Зарядка",
        schedule: { kind: "rrule", rrule: "FREQ=DAILY", dtstart: "2027-01-02T05:00:00.000Z" },
        nextRunAt: "2027-01-02T05:00:00.000Z",
      });
      for (let day = 0; day < 7; day++) {
        nowRef.value = new Date(new Date("2027-01-02T05:00:01.000Z").getTime() + day * 86_400_000);
        await ctx.worker.tick();
        const r = ctx.store.getReminder(reminder.id)!;
        assert.equal(r.status, "active", `день ${day + 1}: правило должно оставаться активным`);
        assert.equal(r.attempts, 0, `день ${day + 1}: attempts сброшен финализацией`);
      }
      assert.equal(ctx.store.listNotifications(ctx.owner.tenantId, ctx.owner.id).filter((n) => n.kind === "reminder").length, 7);
    } finally {
      ctx.cleanup();
    }
  });

  it("follow-up: once получает ровно один follow-up; новое срабатывание rrule перевзводит слот", async () => {
    const nowRef = { value: new Date("2027-01-02T10:00:00.000Z") };
    const ctx = makeCtx(nowRef);
    try {
      ctx.store.updateSchedulePrefs(ctx.owner.id, { followupAfterMin: 60 });
      const once = ctx.store.createReminder({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        text: "Позвонить в банк",
        schedule: { kind: "once", at: "2027-01-02T10:00:00.000Z" },
        nextRunAt: "2027-01-02T10:00:00.000Z",
      });
      await ctx.worker.tick();
      assert.equal(ctx.store.getReminder(once.id)!.status, "done");
      assert.ok(ctx.store.getReminder(once.id)!.followupAt, "слот follow-up взведён у done-напоминания");
      const count = () => ctx.store.listNotifications(ctx.owner.tenantId, ctx.owner.id).filter((n) => n.kind === "reminder").length;
      assert.equal(count(), 1);
      nowRef.value = new Date("2027-01-02T11:00:01.000Z");
      await ctx.worker.tick();
      assert.equal(count(), 2, "follow-up пришёл");
      assert.equal(ctx.store.getReminder(once.id)!.followupSentAt !== undefined, true);
      nowRef.value = new Date("2027-01-02T12:30:00.000Z");
      await ctx.worker.tick();
      assert.equal(count(), 2, "ровно один follow-up");
    } finally {
      ctx.cleanup();
    }
  });

  it("тихие часы: уведомление получателя переносится на quiet_end его TZ (next_attempt_at)", async () => {
    const nowRef = { value: new Date("2027-01-02T21:30:00.000Z") }; // 00:30 MSK
    const ctx = makeCtx(nowRef);
    try {
      const r = ctx.store.createReminder({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        text: "Ночью",
        schedule: { kind: "once", at: "2027-01-02T21:30:00.000Z" },
        nextRunAt: "2027-01-02T21:30:00.000Z",
      });
      await ctx.worker.tick();
      const notes = ctx.store.listNotifications(ctx.owner.tenantId, ctx.owner.id).filter((n) => n.kind === "reminder");
      assert.equal(notes.length, 1);
      assert.equal(notes[0]!.nextAttemptAt, "2027-01-03T05:00:00.000Z", "08:00 MSK = 05:00Z");
      assert.equal(ctx.store.getReminder(r.id)!.status, "done", "само напоминание сработало штатно");
    } finally {
      ctx.cleanup();
    }
  });

  it("просрочка: одно уведомление на задачу в день срока, исполнителю и поручившему", async () => {
    const nowRef = { value: new Date("2027-01-02T12:00:00.000Z") };
    const ctx = makeCtx(nowRef);
    try {
      const ada = ctx.store.createUser({ tenantId: ctx.owner.tenantId, displayName: "Ада", role: "employee" });
      const space = ctx.store.ensureDefaultSpaceForTenant(ctx.owner.tenantId)!;
      const room = ctx.store.createRoom({ tenantId: ctx.owner.tenantId, spaceId: space.id, creatorId: ctx.owner.id, title: "Склад", visibility: "space", memberIds: [ada.id] });
      const task = ctx.store.createTask({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, title: "Сдать смену", roomId: room.id, assigneeUserId: ada.id, assignedByUserId: ctx.owner.id, dueAt: "2027-01-02T09:00:00.000Z", timezone: "Europe/Moscow" });
      await ctx.worker.tick();
      const adaNotes = () => ctx.store.listNotifications(ctx.owner.tenantId, ada.id).filter((n) => n.kind === "task");
      assert.equal(adaNotes().length, 1);
      assert.equal(ctx.store.listNotifications(ctx.owner.tenantId, ctx.owner.id).filter((n) => n.kind === "task").length, 1);
      nowRef.value = new Date("2027-01-02T12:05:00.000Z");
      await ctx.worker.tick();
      assert.equal(adaNotes().length, 1, "повторно в тот же день не шлём");
      ctx.store.taskAction(task.id, ctx.owner.tenantId, ada.id, "complete");
      nowRef.value = new Date("2027-01-02T13:00:00.000Z");
      await ctx.worker.tick();
      assert.equal(adaNotes().length, 1, "закрытая задача не напоминается");
    } finally {
      ctx.cleanup();
    }
  });
});
