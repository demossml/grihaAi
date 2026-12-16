import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrchestrationService, OrchestrationStore, TurnQueueStore } from "../../src/runtime/orchestration/index.js";
import { TelegramSessionPool } from "../../.pi/extensions/telegram-bot/TelegramSessionPool.js";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("durable turn queue", () => {
  it("persists order, reorder and removes interrupted running rows", () => {
    const file = path.join(tempDir("queue-"), "queue.sqlite");
    const store = new TurnQueueStore({ filePath: file, now: () => "2026-01-01T00:00:00Z" });
    store.enqueue({ id: "q-1", sessionKey: "tg:1:1", userId: 1, message: "A", meta: {}, status: "queued" });
    store.enqueue({ id: "q-2", sessionKey: "tg:1:1", userId: 1, message: "B", meta: {}, status: "queued" });
    store.enqueue({ id: "q-3", sessionKey: "tg:1:1", userId: 1, message: "C", meta: {}, status: "queued" });
    store.reorder("tg:1:1", ["q-1", "q-3", "q-2"]);
    store.updateStatus("q-1", "running");
    store.close();

    const reopened = new TurnQueueStore({ filePath: file });
    const pending = reopened.recoverInterrupted();
    assert.deepEqual(
      pending.map((r) => r.id),
      ["q-3", "q-2"],
    );
    reopened.close();
  });

  it("restores pending turns after restart and preserves order", async () => {
    const dir = tempDir("queue-");
    const file = path.join(dir, "queue.sqlite");
    const store = new TurnQueueStore({ filePath: file });
    store.enqueue({
      id: "q-1",
      sessionKey: "tg:1:1",
      userId: 1,
      message: "first",
      meta: { chatId: "1" },
      status: "queued",
    });
    store.enqueue({
      id: "q-2",
      sessionKey: "tg:1:1",
      userId: 1,
      message: "second",
      meta: { chatId: "1" },
      status: "queued",
    });
    store.enqueue({
      id: "q-3",
      sessionKey: "tg:1:1",
      userId: 1,
      message: "interrupted",
      meta: { chatId: "1" },
      status: "running",
    });

    const prompts: string[] = [];
    const pool = new TelegramSessionPool({
      queueStore: store,
      sessionFactory: async () => {
        const session = {
          sessionId: `s-${Math.random()}`,
          listeners: [] as Array<(e: unknown) => void>,
          subscribe(listener: (e: unknown) => void) {
            this.listeners.push(listener);
            return () => {};
          },
          async prompt(message: string) {
            prompts.push(message);
            for (const l of [...this.listeners]) l({ type: "agent_end", messages: [], willRetry: false });
          },
          getLastAssistantText: () => "ok",
          get isStreaming() {
            return false;
          },
          dispose() {},
        };
        // Each prompt resolves synchronously here; ensure text is non-empty.
        (session as unknown as { getLastAssistantText: () => string }).getLastAssistantText = () => "ok";
        return session as unknown as AgentSession;
      },
    });
    const replies: string[] = [];
    const restored = await pool.restoreDurableQueue((_row, reply) => {
      replies.push(reply.text);
    });
    assert.equal(restored, 2);
    // wait for both restored turns to finish
    for (let i = 0; i < 50 && replies.length < 2; i++) {
      await Promise.resolve();
    }
    assert.deepEqual(prompts.map((p) => p.includes("first") || p.includes("second")), [true, true]);
    assert.equal(store.listBySession("tg:1:1").length, 0);
    assert.equal(replies.length, 2);
  });
});

describe("durable runEffect", () => {
  it("runs a registered effect, stores result and is idempotent by key", async () => {
    const dir = tempDir("effects-");
    const service = new OrchestrationService({
      store: new OrchestrationStore({ filePath: path.join(dir, "orch.sqlite") }),
      workerPollMs: 10,
    });
    let calls = 0;
    service.registerEffectHandler("report.render", async (effect) => {
      calls++;
      return { ok: true, echo: effect.payload.value };
    });
    const first = await service.runEffect(
      "report.render",
      "turn:1",
      { value: 42 },
      undefined,
      "report.render:turn:1",
    );
    assert.deepEqual(first, { ok: true, echo: 42 });
    const second = await service.runEffect(
      "report.render",
      "turn:1",
      { value: 42 },
      undefined,
      "report.render:turn:1",
    );
    assert.deepEqual(second, { ok: true, echo: 42 });
    assert.equal(calls, 1);
    await assert.rejects(() =>
      service.runEffect("unknown.kind", "x", {}, undefined, "unknown:1"),
      /no handler/,
    );
    service.close();
  });
});
