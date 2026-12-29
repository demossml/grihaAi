import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_DELEGATION_LIMITS,
  DelegationGuard,
  EvolutionClient,
  EvolutionClientError,
  EvolutionSink,
  createEvolutionSinkFromEnv,
  TURN_POLICY,
  ToolRegistry,
  createEvolutionClientFromEnv,
  createPwaToolRegistry,
  emptyResponseText,
  maxTurnIterations,
  maxTurnOutputTokens,
  parseEvolutionCommand,
  runTurnLoop,
  type ToolDefinitionLike,
  type TurnLoopMessage,
} from "./index.js";

const def = (name: string): ToolDefinitionLike => ({
  type: "function",
  function: { name, description: name, parameters: {} },
});

describe("turn policy and delegation", () => {
  it("returns canonical policy values and messages", () => {
    assert.equal(maxTurnIterations("chat"), 1);
    assert.equal(maxTurnIterations("agent"), 5);
    assert.equal(maxTurnOutputTokens("chat"), 300);
    assert.equal(maxTurnOutputTokens("agent"), 600);
    assert.equal(maxTurnOutputTokens("agent", { generativeUi: true }), 1600);
    assert.equal(TURN_POLICY.maxEmptyResponseRetries, 2);
    assert.match(emptyResponseText("empty_model_response"), /пустой ответ/);
    assert.match(emptyResponseText("tool_loop_exhausted"), /после вызова инструментов/);
  });

  it("guards delegation depth, timeout, budget and workers", () => {
    const guard = new DelegationGuard();
    assert.deepEqual(DEFAULT_DELEGATION_LIMITS, {
      maxDepth: 3,
      timeoutMs: 120_000,
      budgetTokens: 32_000,
      maxWorkers: 4,
    });
    assert.deepEqual(
      guard.canDelegate({ currentDepth: 0, elapsedMs: 0, usedTokens: 0, workerCount: 0 }),
      { allowed: true, reason: "ok" },
    );
    assert.match(
      guard.canDelegate({ currentDepth: 3, elapsedMs: 0, usedTokens: 0, workerCount: 0 }).reason,
      /recursion protection/,
    );
    assert.match(
      guard.canDelegate({ currentDepth: 0, elapsedMs: 120_000, usedTokens: 0, workerCount: 0 }).reason,
      /timeout exceeded/,
    );
    assert.match(
      guard.canDelegate({ currentDepth: 0, elapsedMs: 0, usedTokens: 32_000, workerCount: 0 }).reason,
      /budget exceeded/,
    );
    assert.match(
      guard.canDelegate({ currentDepth: 0, elapsedMs: 0, usedTokens: 0, workerCount: 4 }).reason,
      /maxWorkers/,
    );
    assert.equal(guard.remainingTimeout({ currentDepth: 0, elapsedMs: 1000, usedTokens: 0, workerCount: 0 }), 119_000);
    assert.equal(guard.remainingTimeout({ currentDepth: 0, elapsedMs: 200_000, usedTokens: 0, workerCount: 0 }), 0);
    assert.equal(guard.remainingBudget({ currentDepth: 0, elapsedMs: 0, usedTokens: 2000, workerCount: 0 }), 30_000);
    assert.equal(guard.remainingBudget({ currentDepth: 0, elapsedMs: 0, usedTokens: 40_000, workerCount: 0 }), 0);
  });
});

describe("ToolRegistry and PWA registry", () => {
  it("registers definitions/handlers and resolves metadata", async () => {
    const registry = new ToolRegistry();
    assert.deepEqual(registry.names(), []);
    registry.registerDefinition(def("read"), { risk: "low", write: false });
    registry.registerDefinition(def("write"), { risk: "medium", write: true }, () => ({
      risk: "high",
      write: true,
    }));
    registry.registerHandler("read", (a: unknown) => `got:${String(a)}`);
    assert.equal(registry.has("read"), true);
    assert.equal(registry.has("missing"), false);
    assert.equal(registry.hasHandler("read"), true);
    assert.equal(registry.hasHandler("missing"), false);
    assert.deepEqual(registry.get("missing"), undefined);
    assert.equal(registry.get("read")?.risk, "low");
    assert.deepEqual(registry.definitionsFor().map((d) => d.function.name), ["read", "write"]);
    assert.deepEqual(registry.definitionsFor(["write"]).map((d) => d.function.name), ["write"]);
    assert.deepEqual(registry.metaFor("missing"), undefined);
    assert.deepEqual(registry.metaFor("read"), { risk: "low", write: false });
    assert.deepEqual(registry.metaFor("write"), { risk: "high", write: true });
    assert.equal(await registry.invoke("read", ["x"]), "got:x");
    await assert.rejects(() => registry.invoke("missing", []), /tool handler not registered/);
  });

  it("builds PWA tool metadata with dynamic overrides", () => {
    const registry = createPwaToolRegistry([
      def("http_request"),
      def("invoice_set_status"),
      def("unknown_tool"),
      def("task_create"),
    ]);
    assert.deepEqual(registry.metaFor("http_request", { method: "get" }), { risk: "low", write: false });
    assert.deepEqual(registry.metaFor("http_request", { method: "POST" }), { risk: "high", write: true });
    assert.deepEqual(registry.metaFor("http_request", {}), { risk: "low", write: false });
    assert.deepEqual(registry.metaFor("invoice_set_status", { status: "paid" }), { risk: "high", write: true, requiresApproval: true });
    assert.deepEqual(registry.metaFor("invoice_set_status", { status: "cancelled" }), { risk: "high", write: true, requiresApproval: true });
    assert.deepEqual(registry.metaFor("invoice_set_status", { status: "draft" }), { risk: "medium", write: true });
    assert.deepEqual(registry.metaFor("unknown_tool"), { risk: "low", write: false });
    assert.deepEqual(registry.metaFor("task_create"), { risk: "medium", write: true });
    const catalogRegistry = createPwaToolRegistry();
    assert.deepEqual(catalogRegistry.metaFor("host_exec"), { risk: "high", write: true, requiresApproval: true });
    assert.deepEqual(catalogRegistry.metaFor("cli_tool_call"), { risk: "high", write: true, requiresApproval: true });
    assert.deepEqual(catalogRegistry.metaFor("http_request", { method: "POST" }), { risk: "high", write: true });
  });
});

describe("runTurnLoop", () => {
  const messages = (): TurnLoopMessage[] => [{ role: "user", content: "hi" }];

  it("returns final text in chat mode and uses memory auto-save result", async () => {
    const result = await runTurnLoop({
      mode: "chat",
      maxOutputTokens: 100,
      hasTools: false,
      messages: messages(),
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async () => ({ text: "hello", toolCalls: [] }),
      processToolBatch: async () => "continue",
    });
    assert.deepEqual(result, {
      finalText: "hello",
      budgetStopped: false,
      hadToolCalls: false,
      iterationsRun: 1,
      waiting: false,
      cancelled: false,
    });

    const saved = await runTurnLoop({
      mode: "chat",
      maxOutputTokens: 100,
      hasTools: false,
      messages: messages(),
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async () => ({ text: "hello", toolCalls: [] }),
      tryMemoryAutoSave: async (text) => `[saved] ${text}`,
      processToolBatch: async () => "continue",
    });
    assert.equal(saved.finalText, "[saved] hello");
  });

  it("handles tool calls, waiting, cancellation and budget", async () => {
    const m = messages();
    const seen: string[] = [];
    const result = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 3,
      hasTools: true,
      messages: m,
      isCancelled: () => false,
      heartbeat: () => seen.push("beat"),
      applySteering: () => 0,
      reserveIteration: () => "res",
      releaseReservation: (id) => seen.push(`release:${id}`),
      callProvider: async ({ iteration }) =>
        iteration === 0
          ? { text: "", toolCalls: [{ id: "c1", name: "tool", arguments: "{}" }] }
          : { text: "done", toolCalls: [] },
      onToolCall: (call) => seen.push(`call:${call.name}`),
      processToolBatch: async () => {
        seen.push("batch");
        return "continue";
      },
    });
    assert.equal(result.finalText, "done");
    assert.equal(result.hadToolCalls, true);
    assert.equal(result.iterationsRun, 2);
    assert.equal(result.waiting, false);
    assert.equal(result.cancelled, false);
    assert.deepEqual(seen.slice(0, 4), ["beat", "release:res", "call:tool", "batch"]);
    assert.ok(m.some((msg) => msg.role === "assistant" && msg.tool_calls?.length === 1));

    const waiting = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 2,
      hasTools: true,
      messages: messages(),
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async () => ({ text: "wait", toolCalls: [{ id: "c2", name: "tool", arguments: "{}" }] }),
      processToolBatch: async () => "waiting",
    });
    assert.equal(waiting.waiting, true);
    assert.equal(waiting.hadToolCalls, true);

    let repeatedBatches = 0;
    const repeated = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 4,
      hasTools: true,
      messages: messages(),
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async () => ({ text: "", toolCalls: [{ id: "same", name: "tool", arguments: "{\"x\":1}" }] }),
      processToolBatch: async () => {
        repeatedBatches += 1;
        return "continue";
      },
    });
    assert.equal(repeatedBatches, 2);
    assert.equal(repeated.budgetStopped, false);
    assert.equal(repeated.hadToolCalls, true);

    const budget = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      hasTools: true,
      messages: messages(),
      isCancelled: () => false,
      applySteering: () => 0,
      reserveIteration: () => undefined,
      callProvider: async () => {
        throw new Error("should not call provider");
      },
      processToolBatch: async () => "continue",
    });
    assert.equal(budget.budgetStopped, true);
    assert.equal(budget.iterationsRun, 1);

    const cancelledBefore = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      hasTools: true,
      messages: messages(),
      isCancelled: () => true,
      applySteering: () => 0,
      callProvider: async () => {
        throw new Error("provider should not be called");
      },
      processToolBatch: async () => "continue",
    });
    assert.equal(cancelledBefore.cancelled, true);
    assert.equal(cancelledBefore.iterationsRun, 1);

    const cancelledZero = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 0,
      hasTools: true,
      messages: messages(),
      isCancelled: () => true,
      applySteering: () => 0,
      callProvider: async () => ({ text: "x", toolCalls: [] }),
      processToolBatch: async () => "continue",
    });
    assert.equal(cancelledZero.cancelled, true);
    assert.equal(cancelledZero.iterationsRun, 0);

    let cancelledAfterCall = false;
    const cancelled = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      hasTools: true,
      messages: messages(),
      isCancelled: () => cancelledAfterCall,
      applySteering: () => 0,
      callProvider: async () => {
        cancelledAfterCall = true;
        return { text: "x", toolCalls: [] };
      },
      processToolBatch: async () => "continue",
    });
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.finalText, "");
  });

  it("retries once when an agent promises an action without calling a tool", async () => {
    const messages: Array<{ role: string; content?: string | null; tool_calls?: unknown[] }> = [{ role: "user", content: "сделай запрос" }];
    let calls = 0;
    const result = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 600,
      hasTools: true,
      messages,
      isCancelled: () => false,
      applySteering: () => 0,
      shouldRetryWithoutToolCall: (text) => /сейчас\s+проверю/i.test(text),
      callProvider: async () => {
        calls += 1;
        if (calls === 1) return { text: "Сейчас проверю данные.", toolCalls: [] };
        if (calls === 2) return { text: "", toolCalls: [{ id: "tc_1", name: "http_request", arguments: "{}" }] };
        return { text: "Готово", toolCalls: [] };
      },
      processToolBatch: async (current) => {
        current.push({ role: "tool", content: "{}" });
        return "continue";
      },
      tryMemoryAutoSave: async () => null,
    });
    assert.equal(calls, 3);
    assert.equal(result.hadToolCalls, true);
    assert.equal(result.iterationsRun, 3);
    assert.ok(messages.some((message) => typeof message.content === "string" && message.content.includes("пообещал выполнить действие")));
  });

  it("does not retry a promised-action text when tools are unavailable", async () => {
    let calls = 0;
    const result = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 600,
      hasTools: false,
      messages: [{ role: "user", content: "сделай запрос" }],
      isCancelled: () => false,
      applySteering: () => 0,
      shouldRetryWithoutToolCall: () => true,
      callProvider: async () => {
        calls += 1;
        return { text: "Сейчас проверю данные.", toolCalls: [] };
      },
      processToolBatch: async () => "continue",
      tryMemoryAutoSave: async () => null,
    });
    assert.equal(calls, 1);
    assert.equal(result.hadToolCalls, false);
    assert.equal(result.finalText, "Сейчас проверю данные.");
  });

  it("retries empty agent responses and stops when exhausted", async () => {
    const m = messages();
    const retries: string[] = [];
    const result = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 2,
      maxEmptyResponseRetries: 1,
      hasTools: true,
      messages: m,
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async ({ iteration }) => {
        retries.push(`i${iteration}`);
        return iteration === 0 ? { text: "  ", toolCalls: [] } : { text: "ok", toolCalls: [] };
      },
      processToolBatch: async () => "continue",
    });
    assert.equal(result.finalText, "ok");
    assert.equal(result.iterationsRun, 2);
    assert.deepEqual(retries, ["i0", "i1"]);
    assert.equal(m.some((msg) => msg.role === "system" && String(msg.content).includes("пустым")), true);

    const exhausted = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 2,
      maxEmptyResponseRetries: 0,
      hasTools: true,
      messages: messages(),
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async () => ({ text: "", toolCalls: [] }),
      processToolBatch: async () => "continue",
    });
    assert.equal(exhausted.finalText, "");
    assert.equal(exhausted.iterationsRun, 1);
  });

  it("empty-tool retry prompt is neutral and injected as a system message", async () => {
    const messages: TurnLoopMessage[] = [{ role: "user", content: "hi" }];
    let calls = 0;
    const result = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 2,
      maxEmptyResponseRetries: 1,
      hasTools: true,
      messages,
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async () => {
        calls += 1;
        return calls === 1 ? { text: "", toolCalls: [] } : { text: "ok", toolCalls: [] };
      },
      processToolBatch: async () => "continue",
    });
    assert.equal(result.finalText, "ok");
    const retry = messages.find((message) => message.role === "system" && String(message.content ?? "").includes("предыдущий ответ был пустым"));
    assert.ok(retry, "retry prompt must be a system message");
    assert.equal(String(retry?.content ?? "").includes("coffee_sales_sellers"), false);
    assert.equal(messages.some((message) => message.role === "user" && String(message.content ?? "").includes("предыдущий ответ был пустым")), false);
  });

  it("loop guard blocks only the repeated call in a batch", async () => {
    const batches: Array<Array<{ name: string; arguments: string }>> = [];
    const messages: TurnLoopMessage[] = [{ role: "user", content: "hi" }];
    const result = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 3,
      hasTools: true,
      messages,
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async ({ iteration }) => ({
        text: "",
        toolCalls: iteration < 2
          ? [{ id: `list-${iteration}`, name: "task_list", arguments: "{}" }]
          : [
              { id: "list-repeat", name: "task_list", arguments: "{}" },
              { id: "create-fresh", name: "task_create", arguments: "{\"title\":\"new\"}" },
            ],
      }),
      processToolBatch: async (current, toolCalls) => {
        batches.push(toolCalls.map((call) => ({ name: call.name, arguments: call.arguments })));
        current.push({ role: "tool", content: "{}" });
        return "continue";
      },
    });
    assert.equal(result.hadToolCalls, true);
    assert.deepEqual(batches[2], [{ name: "task_create", arguments: "{\"title\":\"new\"}" }]);
    const blocked = messages.find((message) => message.role === "tool" && message.tool_call_id === "list-repeat");
    assert.ok(blocked, "blocked repeated call must get a tool result");
    assert.equal(JSON.parse(String(blocked?.content ?? "{}")).error, "repeated_tool_call_blocked");
  });

  it("handles late steering and tool loop exhaustion", async () => {
    const m = messages();
    let steeringCalls = 0;
    const steered = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 2,
      hasTools: true,
      messages: m,
      isCancelled: () => false,
      applySteering: () => {
        steeringCalls += 1;
        return steeringCalls === 2 ? 1 : 0;
      },
      callProvider: async ({ iteration }) =>
        iteration === 0 ? { text: "partial", toolCalls: [] } : { text: "final", toolCalls: [] },
      processToolBatch: async () => "continue",
    });
    assert.equal(steered.finalText, "final");
    assert.ok(m.some((msg) => msg.role === "assistant" && msg.content === "partial"));

    const exhausted = await runTurnLoop({
      mode: "agent",
      maxOutputTokens: 100,
      maxIterations: 1,
      hasTools: true,
      messages: messages(),
      isCancelled: () => false,
      applySteering: () => 0,
      callProvider: async () => ({ text: "", toolCalls: [{ id: "x", name: "tool", arguments: "{}" }] }),
      processToolBatch: async () => "continue",
    });
    assert.equal(exhausted.finalText, "");
    assert.equal(exhausted.hadToolCalls, true);
    assert.equal(exhausted.iterationsRun, 1);
  });
});

describe("EvolutionClient", () => {
  const makeResponse = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("validates configuration and builds requests for every API method", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return makeResponse(200, { ok: true });
    }) as typeof fetch;
    try {
      const empty = new EvolutionClient({ url: "", token: "" });
      assert.equal(empty.configured, false);
      await assert.rejects(() => empty.listErrors(), EvolutionClientError);
      assert.equal(createEvolutionClientFromEnv({}), undefined);
      assert.equal(
        createEvolutionClientFromEnv({ EVOLUTION_URL: "https://x/", EVOLUTION_AGENT_TOKEN: "t" })?.configured,
        true,
      );

      const client = new EvolutionClient({ url: "https://evo.test/", token: "secret", timeoutMs: 1000 });
      assert.equal(client.configured, true);
      await client.startInvestigation({
        question: "why",
        scope: { kind: "all" },
        context: { a: 1 },
        budget: { max_tokens: 10 },
      });
      await client.startInvestigation({});
      await client.getInvestigation("id/a");
      await client.getReport("r/a");
      await client.listErrors();
      await client.listErrors("open", 5);
      await client.logsQuery({ severity: "ERROR" });
      await client.logsSql("SELECT 1");
      await client.cancelInvestigation("id/a");

      assert.equal(calls[0]?.url, "https://evo.test/api/v1/investigations");
      assert.equal(calls[0]?.init.method, "POST");
      assert.equal(
        (calls[0]?.init.headers as Record<string, string>).Authorization,
        "Bearer secret",
      );
      const firstBody = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
      assert.deepEqual(firstBody, {
        trigger: "manual",
        question: "why",
        scope: { kind: "all" },
        context: { a: 1 },
        budget: { max_tokens: 10 },
      });
      const secondBody = JSON.parse(String(calls[1]?.init.body)) as Record<string, unknown>;
      assert.deepEqual(secondBody, { trigger: "manual" });
      assert.equal(calls[2]?.url, "https://evo.test/api/v1/investigations/id%2Fa");
      assert.equal(calls[3]?.url, "https://evo.test/api/v1/reports/r%2Fa");
      assert.equal(calls[4]?.url, "https://evo.test/api/v1/errors");
      assert.equal(calls[5]?.url, "https://evo.test/api/v1/errors?status=open&limit=5");
      assert.equal(calls[6]?.url, "https://evo.test/api/v1/logs/query");
      assert.equal(calls[7]?.url, "https://evo.test/api/v1/logs/sql");
      assert.equal(calls[8]?.url, "https://evo.test/api/v1/investigations/id%2Fa/cancel");
      assert.equal(calls[8]?.init.method, "POST");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("maps HTTP, parse, network and abort failures", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => makeResponse(400, { error: "bad_request" })) as typeof fetch;
      const client = new EvolutionClient({ url: "https://evo.test", token: "t" });
      await assert.rejects(
        () => client.getReport("x"),
        (err: unknown) => err instanceof EvolutionClientError && err.message === "bad_request" && err.status === 400,
      );

      globalThis.fetch = (async () => makeResponse(502, "not-json")) as typeof fetch;
      await assert.rejects(
        () => client.getReport("x"),
        (err: unknown) => err instanceof EvolutionClientError && err.message === "http_502" && err.status === 502,
      );

      globalThis.fetch = (async () => new Response("", { status: 200 })) as typeof fetch;
      assert.equal(await client.getReport("x"), null);

      globalThis.fetch = (async () => {
        throw new Error("network");
      }) as typeof fetch;
      await assert.rejects(
        () => client.getReport("x"),
        (err: unknown) => err instanceof EvolutionClientError && err.message === "network",
      );

      globalThis.fetch = (async () => {
        throw "string error";
      }) as typeof fetch;
      await assert.rejects(
        () => client.getReport("x"),
        (err: unknown) => err instanceof EvolutionClientError && err.message === "evolution_request_failed",
      );

      globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })) as typeof fetch;
      const fast = new EvolutionClient({ url: "https://evo.test", token: "t", timeoutMs: 5 });
      await assert.rejects(
        () => fast.getReport("x"),
        (err: unknown) => err instanceof EvolutionClientError && err.message === "evolution_timeout",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("parseEvolutionCommand additional branches", () => {
  const now = new Date("2026-12-22T12:00:00.000Z");

  it("parses default, messages, hours and feedback variants", () => {
    assert.equal(parseEvolutionCommand({ text: "  " }), null);
    assert.equal(parseEvolutionCommand({ text: "привет" }), null);
    const feedback = parseEvolutionCommand({
      text: "Гриша, ты ошибся: не тот день",
      conversationId: "tg:1",
      turnId: "turn1",
      messageIds: ["m1"],
      channel: "telegram",
      now,
    });
    assert.equal(feedback?.trigger, "user_feedback");
    assert.deepEqual(feedback?.scope, { kind: "last_messages", count: 10, conversation_id: "tg:1" });
    assert.equal(feedback?.context.correction, "Гриша, ты ошибся: не тот день");
    assert.equal(feedback?.context.channel, "telegram");
    assert.deepEqual(feedback?.context.message_ids, ["m1"]);

    assert.equal(parseEvolutionCommand({ text: "ты неправ", now })?.trigger, "user_feedback");
    assert.equal(parseEvolutionCommand({ text: "неправильный ответ", now })?.trigger, "user_feedback");
    assert.equal(parseEvolutionCommand({ text: "ответ неверный", now })?.trigger, "user_feedback");
    assert.equal(parseEvolutionCommand({ text: "ошибся в ответе", now })?.trigger, "user_feedback");
    assert.equal(parseEvolutionCommand({ text: "выдал неправильный ответ", now })?.trigger, "user_feedback");

    const messages = parseEvolutionCommand({ text: "исследуй последние 15 сообщений", conversationId: "c", now });
    assert.deepEqual(messages?.scope, { kind: "last_messages", count: 15, conversation_id: "c" });
    const clamped = parseEvolutionCommand({ text: "исследуй последние 999 сообщений", now });
    assert.deepEqual(clamped?.scope, { kind: "last_messages", count: 100 });
    const zero = parseEvolutionCommand({ text: "исследуй последние 0 сообщений", now });
    assert.deepEqual(zero?.scope, { kind: "last_window", from: "2026-12-21T12:00:00.000Z", to: "2026-12-22T12:00:00.000Z" });

    const hourErrors = parseEvolutionCommand({ text: "проверь ошибки за час", now });
    assert.deepEqual(hourErrors?.scope, {
      kind: "last_window",
      from: "2026-12-22T11:00:00.000Z",
      to: "2026-12-22T12:00:00.000Z",
      severity: "ERROR",
    });
    const lastHour = parseEvolutionCommand({ text: "исследуй последний час", now });
    assert.equal(lastHour?.scope.kind, "last_window");
    const hourNonError = parseEvolutionCommand({ text: "исследуй последний час логов", now });
    assert.equal(hourNonError?.scope.severity, undefined);
    const lastDay = parseEvolutionCommand({ text: "разбери последний день", now });
    assert.deepEqual(lastDay?.scope, {
      kind: "last_window",
      from: "2026-12-21T12:00:00.000Z",
      to: "2026-12-22T12:00:00.000Z",
    });
    const yesterday = parseEvolutionCommand({ text: "проверь ошибки за сутки", now });
    assert.equal(yesterday?.scope.severity, "ERROR");
    assert.equal(parseEvolutionCommand({ text: "подними контур исследования", now })?.scope.kind, "last_window");
  });
});


describe("EvolutionSink configuration and lifecycle edges", () => {
  it("disables when credentials are missing and handles env factory", () => {
    const missing = new EvolutionSink({ enabled: true, url: "", token: "" });
    assert.equal(missing.isEnabled, false);
    missing.emit({ event_type: "x" });
    assert.equal(missing.sent, 0);
    missing.stop();
    assert.equal(createEvolutionSinkFromEnv({}), undefined);
    assert.equal(createEvolutionSinkFromEnv({ EVOLUTION_ENABLED: "true" }), undefined);
    assert.equal(createEvolutionSinkFromEnv({ EVOLUTION_ENABLED: "1", EVOLUTION_URL: "http://x", EVOLUTION_INGEST_TOKEN: "" }), undefined);
  });

  it("defaults the outbox to $GRISH_AI_HOME/.grish-ai", () => {
    const dir = mkdtempSync(join(tmpdir(), "core-sink-home-"));
    const prevHome = process.env.GRISH_AI_HOME;
    try {
      process.env.GRISH_AI_HOME = dir;
      const sink = new EvolutionSink({ url: "http://127.0.0.1:1", token: "test-token", enabled: true });
      try {
        assert.equal(existsSync(join(dir, ".grish-ai", "evolution-outbox.db")), true);
      } finally {
        sink.stop();
      }
    } finally {
      if (prevHome === undefined) delete process.env.GRISH_AI_HOME;
      else process.env.GRISH_AI_HOME = prevHome;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts/stops idempotently and deduplicates event ids", async () => {
    const dir = mkdtempSync(join(tmpdir(), "core-sink-"));
    try {
      const envSink = createEvolutionSinkFromEnv({
        EVOLUTION_ENABLED: "true",
        EVOLUTION_URL: "http://127.0.0.1:1/",
        EVOLUTION_INGEST_TOKEN: "tok",
        EVOLUTION_OUTBOX_PATH: join(dir, "outbox.db"),
        EVOLUTION_SERVICE: "svc",
      });
      assert.equal(envSink?.isEnabled, true);
      envSink?.start(100_000);
      envSink?.start(100_000);
      envSink?.emit({ event_id: "dup", event_type: "a" });
      envSink?.emit({ event_id: "dup", event_type: "b" });
      envSink?.stop();
      envSink?.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
