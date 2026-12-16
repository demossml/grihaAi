import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TelegramSessionPool } from "../../.pi/extensions/telegram-bot/TelegramSessionPool.js";
import { TelegramProgressReporter } from "../../.pi/extensions/telegram-bot/telegram-progress.js";
import { TelegramBridge } from "../../.pi/extensions/telegram-bot/TelegramBridge.js";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

type Listener = (event: unknown) => void;

class ControlledSession {
  listeners: Listener[] = [];
  prompts: string[] = [];
  lastText = "";
  disposed = false;
  sessionId = `s-${Math.random().toString(36).slice(2)}`;
  autoEnd = false;
  private promptWaiters: Array<{ count: number; resolve: () => void }> = [];

  waitForPrompt(count: number): Promise<void> {
    if (this.prompts.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      this.promptWaiters.push({ count, resolve });
    });
  }

  subscribe(listener: Listener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  async prompt(message: string): Promise<void> {
    this.prompts.push(message);
    this.lastText = `ответ на: ${message}`;
    for (const waiter of [...this.promptWaiters]) {
      if (this.prompts.length >= waiter.count) {
        this.promptWaiters = this.promptWaiters.filter((w) => w !== waiter);
        waiter.resolve();
      }
    }
    if (this.autoEnd) this.emit({ type: "agent_end", messages: [], willRetry: false });
    return new Promise<never>(() => {});
  }

  emit(event: unknown): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  emitEnd(): void {
    this.emit({ type: "agent_end", messages: [], willRetry: false });
  }

  getLastAssistantText(): string {
    return this.lastText;
  }

  get isStreaming(): boolean {
    return false;
  }

  dispose(): void {
    this.disposed = true;
  }
}

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("telegram queue reorder", () => {
  it("lists, reorders and cancels pending turns while one is running", async () => {
    const sessions: ControlledSession[] = [];
    const pool = new TelegramSessionPool({
      sessionFactory: async () => {
        const s = new ControlledSession();
        sessions.push(s);
        return s as unknown as AgentSession;
      },
    });
    const key = "tg:1:1";
    const a = pool.handleMessage(key, 1, "A", { chatId: "1" });
    const b = pool.handleMessage(key, 1, "B", { chatId: "1" });
    const c = pool.handleMessage(key, 1, "C", { chatId: "1" });
    await sessions[0]?.waitForPrompt?.(1);
    await flush();
    const session = sessions[0];
    assert.deepEqual(session.prompts, ["A"]);

    const snapshot = pool.getQueueSnapshot(key);
    assert.equal(snapshot.running?.preview, "A");
    assert.deepEqual(
      snapshot.pending.map((p) => p.preview),
      ["B", "C"],
    );
    assert.equal(pool.moveQueued(key, 1, 2), true);
    assert.deepEqual(
      pool.getQueueSnapshot(key).pending.map((p) => p.preview),
      ["C", "B"],
    );
    assert.equal(pool.moveQueued(key, 0, 1), false);
    assert.equal(pool.cancelQueued(key, 1), true);
    assert.equal((await c).text, "Ход отменён.");

    session.emitEnd();
    await session.waitForPrompt(2);
    assert.deepEqual(session.prompts, ["A", "B"]);
    session.emitEnd();
    assert.equal((await a).text, "ответ на: A");
    assert.equal((await b).text, "ответ на: B");
    assert.equal(pool.getQueueSnapshot(key).pending.length, 0);
    await pool.reset(key);
  });
});

describe("telegram progress", () => {
  it("emits deterministic progress on start and tool events", async () => {
    const session = new ControlledSession();
    const pool = new TelegramSessionPool({
      sessionFactory: async () => session as unknown as AgentSession,
    });
    const events: string[] = [];
    const promise = pool.handleMessage("tg:1:1", 1, "привет", {
      chatId: "1",
      onProgress: (text) => events.push(text),
    });
    await session.waitForPrompt(1);
    await flush();
    assert.equal(events[0], "⏳ Обрабатываю запрос…");
    session.emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "Привет, " },
    });
    session.emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "мир" },
    });
    assert.ok(events.some((e) => e === "💬 Привет, мир"));
    session.emit({
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "read_file",
      args: { path: "a" },
    });
    assert.ok(events.includes("🛠 read_file…"));
    session.emit({
      type: "tool_execution_end",
      toolCallId: "t1",
      toolName: "read_file",
      isError: false,
      result: "ok",
    });
    assert.ok(events.includes("✅ read_file"));
    session.lastText = "готово";
    session.emitEnd();
    assert.equal((await promise).text, "готово");
  });

  it("ProgressReporter sends once, edits throttled and deletes on finish", async () => {
    let now = 0;
    const calls: string[] = [];
    const reporter = new TelegramProgressReporter(
      {
        send: async (_chatId, text) => {
          calls.push(`send:${text}`);
          return 42;
        },
        edit: async (_chatId, messageId, text) => {
          calls.push(`edit:${messageId}:${text}`);
        },
        delete: async (_chatId, messageId) => {
          calls.push(`delete:${messageId}`);
        },
      },
      { throttleMs: 100, now: () => now },
    );
    await reporter.update(10, undefined, "one");
    await reporter.update(10, undefined, "one");
    await reporter.update(10, undefined, "two");
    now = 200;
    await reporter.update(10, undefined, "three");
    await reporter.finish(10, undefined);
    assert.deepEqual(calls, ["send:one", "edit:42:three", "delete:42"]);
  });

  it("TelegramBridge /queue delegates to queueHandler", async () => {
    const sent: string[] = [];
    let seenArgs = "";
    const bridge = new TelegramBridge(
      [123],
      async () => ({ text: "x" }),
      async (_chatId, text) => {
        sent.push(text);
      },
      {
        queueHandler: async (args, ctx) => {
          seenArgs = `${args}|${ctx.sessionKey}`;
          return "queue-ok";
        },
      },
    );
    await bridge.handleUpdate({
      updateId: 1,
      message: { from: { id: 123 }, chat: { id: 999 }, text: "/queue move 2 1" },
    });
    assert.equal(seenArgs, "move 2 1|tg:123:999");
    assert.deepEqual(sent, ["queue-ok"]);
  });
});

