import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "./store.js";

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-proposals-"));
  const nowRef = { value: new Date("2027-01-02T10:00:00.000Z") };
  const store = openSecretaryStore(path.join(dir, "sec.sqlite"), () => nowRef.value);
  const owner = store.ensureOwner("tg-proposals-1", "Owner");
  return { store, owner, nowRef, cleanup: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

describe("W4: pending_proposals (§4.6)", () => {
  it("своё предложение закрывается один раз; повторное — not_pending; чужое — not_found", () => {
    const ctx = fresh();
    try {
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, title: "Чат", channel: "pwa" });
      const p = ctx.store.createProposal({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, conversationId: conv.id, kind: "task", payload: { title: "Позвонить" } });
      const other = ctx.store.createUser({ tenantId: ctx.owner.tenantId, displayName: "Other", role: "employee" });
      assert.equal(ctx.store.closeProposal(p.id, ctx.owner.tenantId, other.id, "accepted").ok, false);
      const first = ctx.store.closeProposal(p.id, ctx.owner.tenantId, ctx.owner.id, "accepted");
      assert.equal(first.ok, true);
      const again = ctx.store.closeProposal(p.id, ctx.owner.tenantId, ctx.owner.id, "accepted");
      assert.equal(again.ok, false);
      assert.equal((again as { reason: string }).reason, "not_pending");
    } finally { ctx.cleanup(); }
  });

  it("просроченное предложение не исполняется и помечается expired", () => {
    const ctx = fresh();
    try {
      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, title: "Чат", channel: "pwa" });
      const p = ctx.store.createProposal({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, conversationId: conv.id, kind: "reminder", payload: { text: "x", at: "2027-01-02T11:00:00.000Z" } });
      ctx.nowRef.value = new Date("2027-01-02T11:30:00.000Z");
      const res = ctx.store.closeProposal(p.id, ctx.owner.tenantId, ctx.owner.id, "accepted");
      assert.equal(res.ok, false);
      assert.equal((res as { reason: string }).reason, "expired");
      assert.equal(ctx.store.getProposal(p.id)!.status, "expired");
      // sweep
      ctx.nowRef.value = new Date("2027-01-02T13:00:00.000Z");
      const p2 = ctx.store.createProposal({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, conversationId: conv.id, kind: "task", payload: {} });
      ctx.nowRef.value = new Date("2027-01-02T14:10:00.000Z");
      const expired = ctx.store.expireProposals(ctx.nowRef.value.toISOString());
      assert.equal(expired.includes(p2.id), true);
    } finally { ctx.cleanup(); }
  });
});
