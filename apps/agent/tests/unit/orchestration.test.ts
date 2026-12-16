/**
 * Durable orchestration: idempotent commands, turn state machine, outbox
 * ordering/retries and crash recovery.
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EffectWorker,
  OrchestrationService,
  OrchestrationStore,
  TurnOrchestrator,
} from "../../src/runtime/orchestration/index.js";

const dirs: string[] = [];

function tempService(nowRef: { value: string }): { service: OrchestrationService; store: OrchestrationStore } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-"));
  dirs.push(dir);
  const store = new OrchestrationStore({ filePath: path.join(dir, "orchestration.sqlite") });
  let seq = 0;
  const service = new OrchestrationService({
    store,
    orchestrator: new TurnOrchestrator({
      idFactory: () => `id-${++seq}`,
      now: () => nowRef.value,
    }),
    idFactory: () => `cmd-${++seq}`,
    now: () => nowRef.value,
  });
  return { service, store };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("orchestration", () => {
  it("enqueue → start → provider_done → finalize; events and projection persist", () => {
    const now = { value: "2026-01-01T00:00:00.000Z" };
    const { service } = tempService(now);
    const enq = service.enqueueTurn(
      "turn-1",
      { sessionKey: "tg:1:-100", chatId: "-100", userId: "1", message: "привет" },
      "cmd-enq",
    );
    assert.equal(enq.duplicate, false);
    assert.equal(enq.effects.length, 1);
    assert.equal(enq.effects[0].kind, "provider.prompt");
    assert.equal(service.store.getTurn("turn-1")?.status, "queued");

    service.startTurn("turn-1", "cmd-start");
    assert.equal(service.store.getTurn("turn-1")?.status, "running");

    const done = service.providerDone("turn-1", { text: "ответ" }, "cmd-done");
    assert.equal(done.effects[0].kind, "turn.finalize");
    assert.equal(service.store.getTurn("turn-1")?.status, "provider_done");

    service.finalizeTurn("turn-1", { ok: true, reply: { text: "ответ" } }, "cmd-fin");
    const turn = service.store.getTurn("turn-1");
    assert.equal(turn?.status, "completed");
    assert.equal(turn?.reply?.text, "ответ");
    assert.deepEqual(
      service.store.listEvents("turn-1").map((e) => e.type),
      ["turn.enqueued", "turn.started", "turn.provider_done", "turn.finalized"],
    );
    service.close();
  });

  it("repeated command id returns stored receipt and applies nothing", () => {
    const now = { value: "2026-01-01T00:00:00.000Z" };
    const { service } = tempService(now);
    const first = service.enqueueTurn(
      "turn-dup",
      { sessionKey: "tg:1:-100", message: "раз" },
      "same-command",
    );
    const second = service.enqueueTurn(
      "turn-dup",
      { sessionKey: "tg:1:-100", message: "раз" },
      "same-command",
    );
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(service.store.listEvents("turn-dup").length, 1);
    assert.equal(service.store.listEffects({ aggregateId: "turn-dup" }).length, 1);
    service.close();
  });

  it("invalid transition does not mutate state", () => {
    const now = { value: "2026-01-01T00:00:00.000Z" };
    const { service } = tempService(now);
    const result = service.startTurn("missing", "cmd-missing");
    assert.equal(result.receipt.ok, false);
    assert.match(String(result.receipt.reason), /turn_not_found/);
    service.close();
  });

  it("EffectWorker processes effects once, retries failures with backoff, and retires interrupted", async () => {
    const nowRef = { value: "2026-01-01T00:00:00.000Z" };
    const { service, store } = tempService(nowRef);
    service.enqueueTurn(
      "turn-effect",
      { sessionKey: "tg:1:-100", message: "x" },
      "enq-effect",
    );
    const worker = new EffectWorker(store, {
      workerId: "w1",
      maxAttempts: 2,
      baseBackoffMs: 1000,
      maxBackoffMs: 5000,
      now: () => new Date(nowRef.value),
    });
    let calls = 0;
    worker.register("provider.prompt", async () => {
      calls++;
      return { ok: true };
    });
    worker.register("turn.finalize", async () => {
      throw new Error("boom");
    });

    const first = await worker.runOnce();
    assert.equal(first.processed, 1);
    assert.equal(calls, 1);
    assert.equal(store.getEffect(store.listEffects()[0].id)?.status, "done");

    // turn.finalize is only due after provider_done creates it; advance state.
    service.startTurn("turn-effect", "start-effect");
    service.providerDone("turn-effect", { text: "ok" }, "done-effect");
    const finalizeEffect = store.listEffects({ aggregateId: "turn-effect" }).find((e) => e.kind === "turn.finalize");
    assert.ok(finalizeEffect);
    const second = await worker.runOnce();
    assert.equal(second.failed, 1);
    assert.equal(store.getEffect(finalizeEffect!.id)?.attempts, 1);
    assert.equal(store.getEffect(finalizeEffect!.id)?.status, "pending");
    // Not due yet (backoff 1000ms).
    nowRef.value = "2026-01-01T00:00:00.500Z";
    const notDue = await worker.runOnce();
    assert.equal(notDue.failed, 0);
    nowRef.value = "2026-01-01T00:00:02.000Z";
    await worker.runOnce();
    assert.equal(store.getEffect(finalizeEffect!.id)?.status, "failed");
    service.close();
  });

  it("recovery retires interrupted running effects and fails their turns", () => {
    const nowRef = { value: "2026-01-01T00:00:00.000Z" };
    const { service, store } = tempService(nowRef);
    service.enqueueTurn("turn-crash", { sessionKey: "tg:1:-100", message: "x" }, "enq-crash");
    service.startTurn("turn-crash", "start-crash");
    const claimed = store.claimDueEffects("lost-worker", nowRef.value);
    assert.equal(claimed.length, 1);
    const worker = new EffectWorker(store, { workerId: "w2", now: () => new Date(nowRef.value) });
    const retired = worker.recover();
    assert.equal(retired.length, 1);
    assert.equal(retired[0].status, "retired");
    assert.equal(store.getTurn("turn-crash")?.status, "failed");
    assert.equal(store.getTurn("turn-crash")?.errorCode, "interrupted");
    service.close();
  });

  it("completeTurn marks inline effects done so workers do not replay prompts", () => {
    const now = { value: "2026-01-01T00:00:00.000Z" };
    const { service, store } = tempService(now);
    service.enqueueTurn("t-inline", { sessionKey: "tg:1", message: "x" }, "e-inline");
    service.startTurn("t-inline", "s-inline");
    const completed = service.completeInlineEffects("t-inline", "provider.prompt");
    assert.equal(completed, 1);
    assert.equal(store.listEffects({ aggregateId: "t-inline" })[0].status, "done");

    service.providerDone("t-inline", { text: "ok" }, "done-inline");
    service.finalizeTurn("t-inline", { ok: true, reply: { text: "ok" } }, "fin-inline");
    assert.equal(service.completeInlineEffects("t-inline", "turn.finalize"), 1);
    assert.equal(
      store.listEffects({ aggregateId: "t-inline" }).filter((e) => e.status === "pending").length,
      0,
    );
    service.close();
  });

  it("timeout and cancel transitions are durable", () => {
    const now = { value: "2026-01-01T00:00:00.000Z" };
    const { service } = tempService(now);
    service.enqueueTurn("t-timeout", { sessionKey: "tg:1", message: "x" }, "e1");
    service.startTurn("t-timeout", "s1");
    service.timeoutTurn("t-timeout", "to1");
    assert.equal(service.store.getTurn("t-timeout")?.status, "timeout");

    service.enqueueTurn("t-cancel", { sessionKey: "tg:1", message: "x" }, "e2");
    service.cancelTurn("t-cancel", "c1");
    assert.equal(service.store.getTurn("t-cancel")?.status, "cancelled");
    service.close();
  });
});
