import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

function sse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("PWA subagent delegation", () => {
  it("lets the main turn spawn parallel subagents with per-subagent limits", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-subagent-delegation-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000444", "Owner");
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 7),
        voiceDir: path.join(home, "voice"),
      });
      let mainCalls = 0;
      let subagentCalls = 0;
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ role?: string; content?: string }>;
          tools?: Array<{ function: { name: string } }>;
        };
        const messages = body.messages ?? [];
        const isSubagent = messages.some((message) => message.role === "system" && String(message.content ?? "").includes("Ты субагент Гриши"));
        if (isSubagent) {
          subagentCalls += 1;
          const prompt = messages.find((message) => message.role === "user")?.content ?? "";
          return sse([
            { choices: [{ delta: { content: `Результат субагента: ${prompt.slice(0, 40)}` } }] },
            { usage: { prompt_tokens: 120, completion_tokens: 30 } },
          ]);
        }
        mainCalls += 1;
        if (mainCalls === 1) {
          assert.ok(body.tools?.some((tool) => tool.function.name === "subagent_run"), "subagent_run must be advertised");
          return sse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_subagents_1",
                        function: {
                          name: "subagent_run",
                          arguments: JSON.stringify({
                            tasks: [
                              { role: "api_reader", prompt: "Собери продажи за сегодня", allowedTools: ["http_request"], maxIterations: 2, maxToolCalls: 3 },
                              { role: "api_reader", prompt: "Собери продажи за месяц", maxIterations: 2 },
                            ],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return sse([
          { choices: [{ delta: { content: "Итог собран из двух субагентов." } }] },
          { usage: { prompt_tokens: 80, completion_tokens: 12 } },
        ]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Delegation" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "subagent-run-1" }).turn;
      store.appendMessage({
        conversationId: conv.id,
        turnId: turn.id,
        role: "user",
        content: "Собери продажи за сегодня и за месяц и покажи виджет",
      });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      assert.equal(mainCalls, 2);
      assert.equal(subagentCalls, 2, "two subagent provider calls");
      const assistant = store.listMessages(conv.id).find((message) => message.role === "assistant" && message.content.includes("двух субагентов"));
      assert.ok(assistant);

      const runs = store.db.prepare("SELECT * FROM subagent_runs WHERE parent_turn_id = ? ORDER BY created_at ASC").all(turn.id) as Array<Record<string, unknown>>;
      assert.equal(runs.length, 2);
      for (const run of runs) {
        assert.equal(run.status, "completed");
        assert.ok(typeof run.result_summary === "string" && run.result_summary.includes("Результат субагента"));
        assert.ok(Number(run.tokens_used) >= 150, "tokens must be charged to each subagent");
        const limits = JSON.parse(String(run.limits_json)) as { maxIterations: number; maxToolCalls: number; maxTokens: number };
        assert.ok(limits.maxIterations >= 1 && limits.maxIterations <= 8);
        assert.ok(limits.maxToolCalls >= 0);
        assert.ok(limits.maxTokens > 0);
        const tools = JSON.parse(String(run.allowed_tools_json)) as string[];
        assert.equal(tools.includes("subagent_run"), false);
      }
      const firstRun = runs[0]!;
      const firstLimits = JSON.parse(String(firstRun.limits_json)) as { maxIterations: number; maxToolCalls: number };
      assert.equal(firstLimits.maxIterations, 2);
      assert.equal(firstLimits.maxToolCalls, 3);
      assert.deepEqual(JSON.parse(String(firstRun.allowed_tools_json)), ["http_request"]);

      const toolFinished = store.listEvents(turn.id, 0).find((event) => event.type === "tool.finished" && event.payload.name === "subagent_run");
      assert.equal(toolFinished?.payload.ok, true);
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps subagent tools read-only and blocks write HTTP inside a subagent", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-subagent-readonly-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000445", "Owner");
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 8),
        voiceDir: path.join(home, "voice"),
      });
      let subPhase = 0;
      let mainCalls = 0;
      let sawBlockedResult = false;
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string; content?: string }> };
        const messages = body.messages ?? [];
        if (messages.some((message) => message.role === "system" && String(message.content ?? "").includes("Ты субагент Гриши"))) {
          subPhase += 1;
          if (subPhase === 1) {
            return sse([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_sa_http_write",
                          function: { name: "http_request", arguments: JSON.stringify({ method: "POST", url: "https://example.com/api" }) },
                        },
                      ],
                    },
                  },
                ],
              },
            ]);
          }
          sawBlockedResult = messages.some((message) => message.role === "tool" && String(message.content ?? "").includes("subagent_read_only_http_required"));
          return sse([{ choices: [{ delta: { content: "POST запрещён, данные не изменены." } }] }, { usage: { prompt_tokens: 50, completion_tokens: 10 } }]);
        }
        mainCalls += 1;
        if (mainCalls === 1) {
          return sse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_sa_1",
                        function: {
                          name: "subagent_run",
                          arguments: JSON.stringify({ tasks: [{ prompt: "Проверь запись", allowedTools: ["http_request", "host_read_file"] }] }),
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return sse([{ choices: [{ delta: { content: "Готово, read-only соблюдён." } }] }, { usage: { prompt_tokens: 30, completion_tokens: 8 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Readonly delegation" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "subagent-readonly-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Проверь запись в API" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      assert.equal(sawBlockedResult, true, "write HTTP must be rejected inside subagent");
      const runRows = store.db.prepare("SELECT allowed_tools_json FROM subagent_runs WHERE parent_turn_id = ?").all(turn.id) as Array<{ allowed_tools_json: string }>;
      assert.equal(runRows.length, 1);
      const allowed = JSON.parse(runRows[0]!.allowed_tools_json) as string[];
      assert.equal(allowed.includes("host_read_file"), false, "non-readonly/unsafe tools must be filtered out");
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("advertises coffee tools when a coffee token is saved and passes them to subagents", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-subagent-coffee-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000446", "Coffee Owner");
      store.upsertAppSecret({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "API_APP_67COFFEE_RU",
        ciphertext: "test-ciphertext",
        host: "app.67coffee.ru",
      });
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 9),
        voiceDir: path.join(home, "voice"),
      });
      let mainCalls = 0;
      let subagentSawCoffee = false;
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ role?: string; content?: string }>;
          tools?: Array<{ function: { name: string } }>;
        };
        const messages = body.messages ?? [];
        const toolNames = (body.tools ?? []).map((tool) => tool.function.name);
        const isSubagent = messages.some((message) => message.role === "system" && String(message.content ?? "").includes("Ты субагент Гриши"));
        if (isSubagent) {
          subagentSawCoffee = toolNames.includes("coffee_sales_sellers") && toolNames.includes("coffee_timesheet_get");
          return sse([
            { choices: [{ delta: { content: "Данные 6.7 Coffee собраны субагентом." } }] },
            { usage: { prompt_tokens: 90, completion_tokens: 20 } },
          ]);
        }
        mainCalls += 1;
        if (mainCalls === 1) {
          assert.ok(toolNames.includes("coffee_sales_sellers"), "coffee sales tool must be advertised from saved secret");
          assert.ok(toolNames.includes("coffee_timesheet_get"), "coffee timesheet tool must be advertised from saved secret");
          assert.ok(toolNames.includes("subagent_run"), "subagent_run must be advertised");
          return sse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_coffee_subagent",
                        function: {
                          name: "subagent_run",
                          arguments: JSON.stringify({ tasks: [{ role: "coffee_reader", prompt: "Собери продажи и табель 6.7 Coffee" }] }),
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return sse([{ choices: [{ delta: { content: "Виджет по данным 6.7 Coffee готов." } }] }, { usage: { prompt_tokens: 60, completion_tokens: 10 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Coffee delegation" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "subagent-coffee-1" }).turn;
      store.appendMessage({
        conversationId: conv.id,
        turnId: turn.id,
        role: "user",
        content: "Хочу получить продажи за сегодня по Багратиону, за вчера, за месяц, за весь период, и табель в виджетах",
      });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      assert.equal(subagentSawCoffee, true, "subagent must receive coffee read-only tools");
      const runRows = store.db.prepare("SELECT allowed_tools_json FROM subagent_runs WHERE parent_turn_id = ?").all(turn.id) as Array<{ allowed_tools_json: string }>;
      assert.equal(runRows.length, 1);
      const allowed = JSON.parse(runRows[0]!.allowed_tools_json) as string[];
      assert.ok(allowed.includes("coffee_sales_sellers"));
      assert.ok(allowed.includes("coffee_timesheet_get"));
      assert.ok(allowed.includes("coffee_timesheet_periods"));
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
})
