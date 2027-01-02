import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

function makeCtx() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-ctv2-tools-"));
  process.env.GRISH_AI_HOME = home;
  const nowRef = { value: new Date("2027-01-02T10:00:00.000Z") };
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"), () => nowRef.value);
  const owner = store.ensureOwner("777000444", "Owner");
  const config = resolveSecretaryConfig({ devMode: true, ownerTelegramId: "777000444", masterKey: Buffer.alloc(32, 63), voiceDir: path.join(home, "voice") });
  const providers = new ProviderService(store, config, async () => new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } }));
  const worker = new TurnWorker(store, providers, () => nowRef.value);
  return { store, owner, worker, cleanup: () => { store.close(); delete process.env.GRISH_AI_HOME; fs.rmSync(home, { recursive: true, force: true }); } };
}

describe("W4: предложения и инструменты", () => {
  it("подтверждение своего предложения исполняет действие через тот же валидирующий слой; повторно/чужое — нельзя", async () => {
    const ctx = makeCtx();
    try {
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, title: "Чат", channel: "pwa" });
      const prop = ctx.worker.createProposal({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        conversationId: conv.id,
        kind: "task",
        payload: { title: "Предложенная задача", dueAt: "2027-01-03T09:00:00.000Z" },
      });
      const other = ctx.store.createUser({ tenantId: ctx.owner.tenantId, displayName: "Чужой", role: "employee" });
      const foreign = await ctx.worker.resolveProposal({ tenantId: ctx.owner.tenantId, userId: other.id, proposalId: prop.id, decision: "accept" });
      assert.equal(foreign.ok, false);
      assert.equal((foreign as { error: string }).error, "not_found");
      const res = await ctx.worker.resolveProposal({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, proposalId: prop.id, decision: "accept" });
      assert.equal(res.ok, true);
      const tasks = ctx.store.listTasksFiltered(ctx.owner.tenantId, ctx.owner.id, {});
      assert.ok(tasks.some((t) => t.title === "Предложенная задача"));
      assert.equal(ctx.store.getProposal(prop.id)!.status, "accepted");
      const again = await ctx.worker.resolveProposal({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, proposalId: prop.id, decision: "accept" });
      assert.equal(again.ok, false);
      assert.equal((again as { error: string }).error, "not_pending");
      assert.equal(ctx.store.listTasksFiltered(ctx.owner.tenantId, ctx.owner.id, {}).filter((t) => t.title === "Предложенная задача").length, 1, "дважды не исполняется");
    } finally { ctx.cleanup(); }
  });

  it("предложение комнатного поручения с исполнителем не из комнаты: при подтверждении assignee_not_room_member, предложение остаётся pending", async () => {
    const ctx = makeCtx();
    try {
      const ada = ctx.store.createUser({ tenantId: ctx.owner.tenantId, displayName: "Ада", role: "employee" });
      const stranger = ctx.store.createUser({ tenantId: ctx.owner.tenantId, displayName: "Посторонний", role: "employee" });
      const space = ctx.store.ensureDefaultSpaceForTenant(ctx.owner.tenantId)!;
      const room = ctx.store.createRoom({ tenantId: ctx.owner.tenantId, spaceId: space.id, creatorId: ctx.owner.id, title: "Склад", visibility: "private", memberIds: [ada.id] });
      const prop = ctx.worker.createProposal({
        tenantId: ctx.owner.tenantId,
        userId: ctx.owner.id,
        conversationId: room.id,
        roomId: room.id,
        kind: "assignment",
        payload: { title: "Проверить полки", roomId: room.id, assigneeUserId: stranger.id },
      });
      const res = await ctx.worker.resolveProposal({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, proposalId: prop.id, decision: "accept" });
      assert.equal(res.ok, false);
      assert.equal((res as { error: string }).error, "assignee_not_room_member");
      assert.equal(ctx.store.getProposal(prop.id)!.status, "pending");
      assert.equal(ctx.store.listTasksFiltered(ctx.owner.tenantId, ctx.owner.id, {}).length, 0);
      const bad = await ctx.worker.resolveProposal({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, proposalId: prop.id, decision: "accept" });
      assert.equal(bad.ok, false, "повторная попытка без исправления так же отклоняется");
      void space;
    } finally { ctx.cleanup(); }
  });
});
