/**
 * PR-12 eval: memory retrieval precision, scope leakage, stale rejection, rollback.
 */
import assert from "node:assert/strict";
import { MemoryKernelPersistence, MemoryService } from "@griha/agent-kernel";

const NOW = new Date("2026-12-26T12:00:00.000Z");

async function main(): Promise<void> {
  const persistence = new MemoryKernelPersistence();
  const memory = new MemoryService({ persistence, now: () => NOW });
  const pref = await memory.propose({ tenantId: "t1", userId: "u1", scope: "user", kind: "preference", content: "предпочитаю краткие ответы", source: "user", evidenceRefs: ["msg:1"], confidence: 0.95 });
  const fact = await memory.propose({ tenantId: "t1", userId: "u1", scope: "user", kind: "fact", content: "любимая кофейня Бариста", source: "user", evidenceRefs: ["msg:2"], confidence: 0.9 });
  const group = await memory.propose({ tenantId: "t1", conversationId: "room1", roomId: "room1", scope: "room", kind: "decision", content: "встреча команды в 15:00", source: "user", evidenceRefs: ["msg:3"], confidence: 0.9 });
  assert.equal(group.status, "candidate");
  const confirmed = await memory.activate(group.id, "t1", { actorId: "u1", action: "confirm" });
  assert.equal(confirmed?.status, "active");

  const personalRecall = await memory.recall({ tenantId: "t1", userId: "u1", query: "краткие ответы", lane: "fast" });
  assert.ok(personalRecall.records.some((item) => item.id === pref.id));
  assert.equal(personalRecall.records.some((item) => item.id === group.id), false);
  const roomRecall = await memory.recall({ tenantId: "t1", roomId: "room1", query: "встреча", lane: "standard" });
  assert.ok(roomRecall.records.some((item) => item.id === group.id));
  const otherTenant = await memory.recall({ tenantId: "t2", userId: "u1", query: "краткие ответы" });
  assert.equal(otherTenant.records.length, 0);

  const stale = await memory.propose({ tenantId: "t1", userId: "u1", scope: "user", kind: "preference", content: "предпочитаю длинные ответы", source: "conversation", evidenceRefs: ["msg:4"], confidence: 0.7, supersedes: pref.id, fromReflection: true });
  assert.equal(stale.status, "candidate");
  assert.equal((await memory.get(pref.id, "t1"))?.status, "superseded");
  assert.equal((await memory.recall({ tenantId: "t1", userId: "u1", query: "ответы" })).records.some((item) => item.id === pref.id), false);

  const updated = await persistence.update(fact.id, { content: "любимая кофейня новая", version: 2, updatedAt: NOW.toISOString() });
  if (updated) await memory.versioning.recordVersion(updated);
  const rolled = await memory.proposals.rollback(fact.id, "t1", 1);
  assert.equal(rolled?.content, "любимая кофейня Бариста");
  assert.equal((await memory.versioning.history(fact.id)).length >= 2, true);
  console.log(JSON.stringify({ ok: true, eval: "memory", checks: { recall: personalRecall.records.length, scopeLeak: 0, staleRejected: true, rollback: rolled?.version } }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
