/**
 * Durable worker leases, steering, and event cursors.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrchestrationService } from "../../src/runtime/orchestration/index.js";
import { OrchestrationStore } from "../../src/runtime/orchestration/store.js";

const dirs: string[] = [];
function tempDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-worker-"));
  dirs.push(dir);
  return path.join(dir, "orch.sqlite");
}

describe("orchestration worker", () => {
  it("claims with leases, renews, reclaims expired and processes handlers", async () => {
    let nowMs = Date.parse("2026-01-01T00:00:00.000Z");
    const now = () => new Date(nowMs).toISOString();
    const service = new OrchestrationService({
      store: new OrchestrationStore({
        filePath: tempDb(),
        now,
      }),
      now,
    });
    service.enqueueTurn(
      "t1",
      { sessionKey: "tg:1", message: "hello" },
      "cmd-1",
    );
    // provider.prompt effect exists; register a handler for it.
    const worker = service.createEffectWorker({
      workerId: "w1",
      leaseMs: 1000,
      heartbeatMs: 100,
      now: () => new Date(nowMs),
    });
    let calls = 0;
    worker.register("provider.prompt", async () => {
      calls++;
      return { ok: true };
    });
    // No handler for turn.finalize yet (not created until provider_done).
    const result = await worker.runOnce();
    assert.equal(result.processed, 1);
    assert.equal(calls, 1);
    const effects = service.store.listEffects({ aggregateId: "t1" });
    assert.equal(effects[0].status, "done");

    // Expired lease: claim, move clock past lease, another worker reclaims.
    service.enqueueTurn("t2", { sessionKey: "tg:2", message: "crash" }, "cmd-2");
    const e2 = service.store.listEffects({ aggregateId: "t2" })[0];
    const claimed = service.store.claimDueEffects("dead-worker", now(), 16, 1000);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].id, e2.id);
    assert.ok(claimed[0].leaseUntil);
    nowMs += 500;
    assert.equal(service.store.renewEffectLease(e2.id, "dead-worker", new Date(nowMs + 1000).toISOString()), true);
    assert.equal(service.store.renewEffectLease(e2.id, "other-worker", new Date(nowMs + 1000).toISOString()), false);
    nowMs += 1000;
    const reclaimed = service.store.claimDueEffects("w2", now(), 16, 1000);
    assert.equal(reclaimed.length, 1);
    assert.equal(reclaimed[0].lockedBy, "w2");
    service.close();
  });

  it("steer emits durable event and listEventsSince supports cursor", () => {
    const service = new OrchestrationService({
      store: new OrchestrationStore({
        filePath: tempDb(),
      }),
    });
    service.enqueueTurn("t1", { sessionKey: "tg:1", message: "start" }, "c1");
    service.startTurn("t1", "c2");
    const steer = service.steerTurn("t1", "уточнение", "c3");
    assert.equal(steer.error, undefined);
    assert.equal(steer.events[0].type, "turn.steered");
    const all = service.listEventsSince(0, 100);
    assert.ok(all.length >= 3);
    const last = all.at(-1)!;
    const after = service.listEventsSince(last.seq, 100);
    assert.equal(after.length, 0);
    assert.equal(service.listEventsSince(last.seq - 1, 100)[0].seq, last.seq);
    const invalid = service.steerTurn("missing", "x", "c4");
    assert.equal(invalid.error, "turn_not_found");
    service.close();
  });

  it("retry backoff and dead-letter after maxAttempts", async () => {
    let nowMs = Date.parse("2026-01-01T00:00:00.000Z");
    const service = new OrchestrationService({
      store: new OrchestrationStore({
        filePath: tempDb(),
        now: () => new Date(nowMs).toISOString(),
      }),
      now: () => new Date(nowMs).toISOString(),
    });
    service.enqueueTurn("t1", { sessionKey: "tg:1", message: "x" }, "c1");
    const worker = service.createEffectWorker({
      workerId: "w1",
      maxAttempts: 2,
      baseBackoffMs: 10,
      now: () => new Date(nowMs),
    });
    worker.register("provider.prompt", async () => {
      throw new Error("boom");
    });
    const first = await worker.runOnce();
    assert.equal(first.failed, 1);
    const effect = service.store.listEffects({ aggregateId: "t1" })[0];
    assert.equal(effect.status, "pending");
    assert.equal(effect.attempts, 1);
    nowMs += 20;
    const second = await worker.runOnce();
    assert.equal(second.failed, 1);
    const dead = service.store.listEffects({ aggregateId: "t1" })[0];
    assert.equal(dead.status, "failed");
    assert.equal(dead.attempts, 2);
    service.close();
  });
});
