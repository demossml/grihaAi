import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { SERVER_TRUSTED_SECRET_REF } from "@griha/http-client";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker, resolveCoffeeSecretRef } from "./app/turns/worker.js";

const OWNER = "777000601";
const MASTER = Buffer.alloc(32, 41);
const SAVED_TOKEN = "agt_test_saved_chat_token_123456";
const ENV_TOKEN = "agt_test_env_priority_token_123456";

interface CoffeeTurnResult {
  seen: Array<{ url: string; auth: string }>;
  finished: Array<{ ok?: boolean; error?: string }>;
}

function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

/** Один ход с tool-call `coffee_timesheet_periods`. env задаётся явно, остальное — изолированно. */
async function runCoffeeTurn(env: { coffeeToken?: string }, savedToken?: string): Promise<CoffeeTurnResult> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-coffee-token-"));
  const envKeys = [
    "GRISH_AI_HOME",
    "GRIHA_HTTP_ALLOW_PRIVATE",
    "GRIHA_HTTP_ALLOW_HTTP",
    "GRIHA_HTTP_ALLOWED_PORTS",
    "GRIHA_COFFEE_BASE_URL",
    "GRIHA_CLI_SKILL_TEST_MODE",
    "GRIHA_CLI_SKILL_TEST_BASE_URL",
    "GRIHA_COFFEE_TOKEN",
    "GRIHA_APP_API_TOKEN",
    "GRIHA_COFFEE_STORE_UUID",
    "GRIHA_SKILL_SANDBOX",
    "GRIHA_SANDBOX_ALLOW_HOST",
  ] as const;
  const previous = new Map(envKeys.map((key) => [key, process.env[key]]));
  const seen: Array<{ url: string; auth: string }> = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url ?? "", auth: req.headers.authorization ?? "" });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, periods: [] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  try {
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1";
    process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
    process.env.GRIHA_HTTP_ALLOWED_PORTS = String(address.port);
    process.env.GRIHA_COFFEE_BASE_URL = `http://127.0.0.1:${address.port}/api/agent/v1`;
    process.env.GRIHA_CLI_SKILL_TEST_MODE = "1";
    process.env.GRIHA_CLI_SKILL_TEST_BASE_URL = `http://127.0.0.1:${address.port}`;
    // D6: тест может исполнить навык — sandbox-режим задаём явно, а не надеемся на окружение.
    process.env.GRIHA_SKILL_SANDBOX = "shadow";
    process.env.GRIHA_SANDBOX_ALLOW_HOST = "1";
    if (env.coffeeToken) process.env.GRIHA_COFFEE_TOKEN = env.coffeeToken;
    else delete process.env.GRIHA_COFFEE_TOKEN;
    delete process.env.GRIHA_APP_API_TOKEN;
    delete process.env.GRIHA_COFFEE_STORE_UUID;

    const owner = store.ensureOwner(OWNER, "Owner");
    const config = resolveSecretaryConfig({
      enabled: true,
      devMode: true,
      ownerTelegramId: owner.telegramId,
      masterKey: MASTER,
      voiceDir: path.join(home, "voice"),
    });
    const vault = new AppSecretVault(store, MASTER);
    if (savedToken) {
      vault.save({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "API_APP_67COFFEE_RU",
        value: savedToken,
        hint: "6.7 Coffee",
      });
    }

    let requests = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      requests += 1;
      if (requests === 1) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function?: { name?: string } }> };
        const advertised = (body.tools ?? []).map((tool) => tool.function?.name ?? "");
        assert.ok(advertised.includes("coffee_timesheet_periods"), "coffee_timesheet_periods must be advertised");
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_periods",
                      function: { name: "coffee_timesheet_periods", arguments: JSON.stringify({ storeUuid: "store-1" }) },
                    },
                  ],
                },
              },
            ],
          },
        ]);
      }
      return sse([{ choices: [{ delta: { content: "Готово." } }] }, { usage: { prompt_tokens: 10, completion_tokens: 2 } }]);
    };
    const providers = new ProviderService(store, config, fetchImpl);
    providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
    const worker = new TurnWorker(store, providers, () => new Date(), undefined, undefined, vault);
    const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Coffee token" });
    const turn = store.createTurn({
      conversationId: conv.id,
      userId: owner.id,
      tenantId: owner.tenantId,
      channel: "pwa",
      mode: "agent",
      idempotencyKey: `coffee-token-${process.pid}`,
    }).turn;
    store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Покажи табель кофейни за декабрь" });

    assert.equal(await worker.tick(), true);
    const finished = store
      .listEvents(turn.id, 0)
      .filter((event) => event.type === "tool.finished")
      .map((event) => event.payload as { ok?: boolean; error?: string });
    assert.equal(finished.length, 1, "exactly one tool call expected");
    return { seen, finished };
  } finally {
    store.close();
    server.close();
    for (const key of envKeys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

describe("coffee token priority (COF-04 / D5)", () => {
  it("resolves the coffee source with env before the saved secret", () => {
    assert.equal(resolveCoffeeSecretRef({ hasAgentSecret: true, hasEnvToken: true }), SERVER_TRUSTED_SECRET_REF);
    assert.equal(resolveCoffeeSecretRef({ hasAgentSecret: true, hasEnvToken: false }), "secret:API_APP_67COFFEE_RU");
    assert.equal(resolveCoffeeSecretRef({ hasAgentSecret: false, hasEnvToken: true }), SERVER_TRUSTED_SECRET_REF);
    assert.equal(resolveCoffeeSecretRef({ explicitAgentRef: "secret:OTHER", hasAgentSecret: true, hasEnvToken: true }), "secret:OTHER");
    assert.equal(resolveCoffeeSecretRef({ hasAgentSecret: false, hasEnvToken: false }), undefined);
  });

  it("uses the server-side env resolver over a chat-saved coffee secret", async () => {
    const { seen, finished } = await runCoffeeTurn({ coffeeToken: ENV_TOKEN }, SAVED_TOKEN);
    assert.equal(finished[0]?.ok, true, JSON.stringify(finished[0]));
    const call = seen.find((entry) => entry.url.startsWith("/api/agent/v1/timesheet/periods"));
    assert.ok(call, `expected a coffee API call, got: ${seen.map((entry) => entry.url).join(", ")}`);
    assert.equal(call.auth, `Bearer ${ENV_TOKEN}`, "env token must win over the chat-saved secret");
  });

  it("falls back to the saved chat secret when no env token is set", async () => {
    const { seen } = await runCoffeeTurn({}, SAVED_TOKEN);
    const call = seen.find((entry) => entry.url.startsWith("/api/agent/v1/timesheet/periods"));
    assert.ok(call, `expected a coffee API call, got: ${seen.map((entry) => entry.url).join(", ")}`);
    assert.equal(call.auth, `Bearer ${SAVED_TOKEN}`, "saved secret must be used when env is empty");
  });

  it("returns coffee_not_configured when neither env nor saved secret exists", async () => {
    const { seen, finished } = await runCoffeeTurn({});
    assert.equal(finished[0]?.ok, false);
    assert.equal(finished[0]?.error, "coffee_not_configured");
    assert.equal(seen.length, 0, "no coffee request must be made without a token");
  });
});
