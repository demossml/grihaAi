import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { buildDialogueContext } from "./app/turns/context-builder.js";
import { getToolCatalogEntry } from "@griha/tool-catalog";

const OWNER = "777000999";
const MASTER = Buffer.alloc(32, 23);
const COFFEE_TOKEN = "agt_test_coffee_sales_token_123456";
const SCX_TOKEN = "scx_test_external_key_123456";
const SELLER_REQUEST =
  "Так, мне надо построить рейтинг по продавцам параметры: это продажа десертов, продажа, общая продажа и продажа с картой. В целом сам можешь добавить всё, что там ещё надо, да, рейтинг.";

function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function cookieFrom(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("PWA coffee seller sales rating", () => {
  let home = "";
  let server: http.Server;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let baseUrl = "";
  let reqAuth = "";
  let reqUrl = "";
  let requestUrls: string[] = [];
  let sellerDelayMs = 0;
  let providerCalls: Array<Record<string, unknown>> = [];
  let providerHandler: (body: Record<string, unknown>) => Response = () => sse([{ choices: [{ delta: { content: "" } }] }]);

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-coffee-sales-"));
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1";
    process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
    delete process.env.GRIHA_HTTP_ALLOWED_SECRET_REFS;
    delete process.env.GRIHA_COFFEE_TOKEN;
    delete process.env.GRIHA_APP_API_TOKEN;
    delete process.env.GRIHA_COFFEE_STORE_UUID;
    server = http.createServer(async (req, res) => {
      reqAuth = req.headers.authorization ?? "";
      reqUrl = req.url ?? "";
      requestUrls.push(reqUrl);
      res.writeHead(200, { "Content-Type": "application/json" });
      if (reqUrl.startsWith("/api/agent/v1/stores")) {
        res.end(JSON.stringify({ stores: [{ uuid: "store-1", name: "Кофейня 67" }] }));
        return;
      }
      if (reqUrl.startsWith("/api/agent/v1/sales/sellers")) {
        if (sellerDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, sellerDelayMs));
        if (res.destroyed) return;
        res.end(
          JSON.stringify({
            ok: true,
            storeUuid: "store-1",
            storeName: "Кофейня 67",
            month: "2026-12",
            sellers: [
              {
                rank: 1,
                sellerKey: "emp-1",
                sellerName: "Иван",
                salesCount: 1,
                totalSalesKop: 80000,
                totalSalesRub: 800,
                dessertQty: 1,
                dessertSalesKop: 40000,
                dessertSalesRub: 400,
                cardSalesKop: 80000,
                cardSalesRub: 800,
                bankCardSalesKop: 50000,
                bankCardSalesRub: 500,
              },
            ],
            totals: { totalSalesKop: 80000, totalSalesRub: 800, dessertSalesKop: 40000, cardSalesKop: 80000 },
          }),
        );
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    process.env.GRIHA_HTTP_ALLOWED_PORTS = String(address.port);
    baseUrl = `http://127.0.0.1:${address.port}/api/agent/v1`;
    process.env.GRIHA_COFFEE_BASE_URL = baseUrl;

    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    const vault = new AppSecretVault(store, MASTER);

    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      providerCalls.push(body);
      return providerHandler(body);
    };
    runtime = createSecretaryRuntime({
      store,
      config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
      fetchImpl,
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(login.status, 200);
    cookie = cookieFrom(login);

    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    runtime.providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
    // Seeded directly as a personal saved secret; production host is app.67coffee.ru.
    vault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "API_APP_67COFFEE_RU",
      value: COFFEE_TOKEN,
      host: "127.0.0.1",
      hint: "6.7 Coffee",
    });
    // An external API key (scx_) saved alongside — must never be picked up by
    // coffee_sales_sellers, which requires the agent (agt_) token.
    vault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "API_APP_67COFFEE_RU_EXTERNAL",
      value: SCX_TOKEN,
      host: "127.0.0.1",
      hint: "6.7 Coffee external API",
    });
  });

  after(() => {
    runtime.store.close();
    server.close();
    delete process.env.GRISH_AI_HOME;
    delete process.env.GRIHA_HTTP_ALLOW_PRIVATE;
    delete process.env.GRIHA_HTTP_ALLOW_HTTP;
    delete process.env.GRIHA_HTTP_ALLOWED_PORTS;
    delete process.env.GRIHA_COFFEE_BASE_URL;
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  async function newConversation(): Promise<string> {
    const created = await authed("/api/app/chat", { method: "POST", body: JSON.stringify({ title: "Рейтинг" }) });
    assert.equal(created.status, 200);
    const body = (await created.json()) as { conversation: { id: string } };
    return body.conversation.id;
  }

  it("calls coffee_sales_sellers with the saved token and returns real rating data", async () => {
    providerCalls = [];
    reqAuth = "";
    reqUrl = "";
    let step = 0;
    providerHandler = () => {
      step += 1;
      if (step === 1) {
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_coffee_sales",
                      function: {
                        name: "coffee_sales_sellers",
                        arguments: JSON.stringify({ month: "2026-12" }),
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
        { choices: [{ delta: { content: "Рейтинг за декабрь: 1. Иван — общая продажа 800 ₽, десерты 400 ₽, с картой 800 ₽." } }] },
        { usage: { prompt_tokens: 30, completion_tokens: 12 } },
      ]);
    };

    const convId = await newConversation();
    const sent = await authed(`/api/app/chat/${convId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: SELLER_REQUEST }),
    });
    assert.equal(sent.status, 202);
    const sentBody = (await sent.json()) as { turnId: string };
    assert.ok(sentBody.turnId);

    assert.equal(await runtime.worker.tick(), true);
    assert.equal(runtime.store.getTurn(sentBody.turnId)?.status, "completed");

    const firstBody = providerCalls[0];
    assert.ok(firstBody);
    const tools = (firstBody.tools ?? []) as Array<{ function?: { name?: string } }>;
    assert.ok(tools.some((tool) => tool.function?.name === "coffee_sales_sellers"));
    assert.match(JSON.stringify(firstBody), /secret:API_APP_67COFFEE_RU/);
    assert.equal(JSON.stringify(providerCalls).includes(COFFEE_TOKEN), false);

    assert.equal(reqAuth, `Bearer ${COFFEE_TOKEN}`);
    assert.notEqual(reqAuth, `Bearer ${SCX_TOKEN}`);
    assert.match(reqUrl, /\/api\/agent\/v1\/sales\/sellers\?/);
    assert.match(reqUrl, /storeUuid=store-1/);
    assert.match(reqUrl, /month=2026-12/);

    const toolFinished = runtime.store.listEvents(sentBody.turnId, 0).filter((event) => event.type === "tool.finished");
    assert.equal(toolFinished.length, 1);
    assert.equal(toolFinished[0]?.payload.ok, true);

    const secondBody = providerCalls[1];
    assert.ok(secondBody);
    const serialized = JSON.stringify(secondBody);
    assert.match(serialized, /Иван/);
    assert.match(serialized, /80000/);
    assert.match(serialized, /dessertSalesKop/);
    assert.match(serialized, /cardSalesKop/);

    const messages = runtime.store.listMessages(convId, { limit: 10 });
    const assistant = messages.find((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.match(assistant.content, /Иван/);
    assert.notEqual(assistant.content.trim(), "Готово.");
  });

  it("uses a saved coffee token inside a group room", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    runtime.secretVault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "API_APP_67COFFEE_RU",
      value: COFFEE_TOKEN,
      host: "127.0.0.1",
      usageMode: "reusable",
    });
    const space = runtime.store.createSpace({ tenantId: owner.tenantId, ownerUserId: owner.id, name: "Coffee space", kind: "business" });
    const room = runtime.store.createRoom({
      tenantId: owner.tenantId,
      spaceId: space.id,
      creatorId: owner.id,
      title: "Coffee room",
      aiMode: "always",
    });
    let step = 0;
    providerHandler = () => {
      step += 1;
      if (step === 1) {
        return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "group_coffee", function: { name: "coffee_sales_sellers", arguments: JSON.stringify({ storeUuid: "store-1", month: "2026-12" }) } }] } }] }]);
      }
      return sse([{ choices: [{ delta: { content: "Данные получены." } }] }]);
    };
    reqAuth = "";
    requestUrls = [];
    providerCalls = [];
    const sent = await authed(`/api/app/rooms/${room.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: SELLER_REQUEST }),
    });
    assert.equal(sent.status, 202);
    const sentBody = (await sent.json()) as { turnId?: string; aiTriggered: boolean };
    assert.equal(sentBody.aiTriggered, true);
    assert.ok(sentBody.turnId);
    assert.equal(await runtime.worker.tick(), true);
    assert.equal(runtime.store.getTurn(sentBody.turnId)?.status, "completed");
    assert.equal(reqAuth, `Bearer ${COFFEE_TOKEN}`);
    assert.ok(requestUrls.some((url) => url.includes("/sales/sellers")));
    assert.match(JSON.stringify(providerCalls[0]), /secret:API_APP_67COFFEE_RU/);
  });

  it("says the model returned an empty answer instead of replying Готово", async () => {
    providerCalls = [];
    providerHandler = () => sse([{ choices: [{ delta: { content: "" } }] }]);
    const convId = await newConversation();
    const sent = await authed(`/api/app/chat/${convId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "?" }),
    });
    assert.equal(sent.status, 202);
    const sentBody = (await sent.json()) as { turnId: string };
    assert.equal(await runtime.worker.tick(), true);
    assert.equal(runtime.store.getTurn(sentBody.turnId)?.status, "completed");
    const assistant = runtime.store.listMessages(convId, { limit: 10 }).find((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.notEqual(assistant.content.trim(), "Готово.");
    assert.match(assistant.content, /Гриша не отвечает/);
    assert.match(assistant.content, /пустой ответ от модели/);
    const emptyEvent = runtime.store.listEvents(sentBody.turnId, 0).find((event) => event.type === "turn.empty_response");
    assert.ok(emptyEvent);
    assert.equal(emptyEvent.payload.reason, "empty_model_response");
  });

  it("reports an empty tool-loop result instead of replying Готово", async () => {
    providerCalls = [];
    providerHandler = () =>
      sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_empty_loop",
                    function: { name: "coffee_sales_sellers", arguments: "{}" },
                  },
                ],
              },
            },
          ],
        },
      ]);
    const convId = await newConversation();
    const sent = await authed(`/api/app/chat/${convId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: SELLER_REQUEST }),
    });
    assert.equal(sent.status, 202);
    const sentBody = (await sent.json()) as { turnId: string };
    assert.equal(await runtime.worker.tick(), true);
    assert.equal(runtime.store.getTurn(sentBody.turnId)?.status, "completed");
    const assistant = runtime.store.listMessages(convId, { limit: 10 }).find((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.notEqual(assistant.content.trim(), "Готово.");
    assert.match(assistant.content, /Гриша не отвечает/);
    assert.match(assistant.content, /после вызова инструментов/);
    const emptyEvent = runtime.store.listEvents(sentBody.turnId, 0).find((event) => event.type === "turn.empty_response");
    assert.ok(emptyEvent);
    assert.equal(emptyEvent.payload.reason, "tool_loop_exhausted");
  });

  it("consumes a single-use coffee key on exactly one request and never calls /stores", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    runtime.secretVault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "API_APP_67COFFEE_RU",
      value: COFFEE_TOKEN,
      host: "127.0.0.1",
      usageMode: "single_use",
    });
    const toolThenAnswer = (callId: string) => {
      const toolStream = sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: callId, function: { name: "coffee_sales_sellers", arguments: JSON.stringify({ storeUuid: "store-1", month: "2026-12" }) } },
                ],
              },
            },
          ],
        },
      ]);
      const finalStream = sse([{ choices: [{ delta: { content: "Готово." } }] }]);
      let step = 0;
      return () => (++step === 1 ? toolStream : finalStream);
    };

    requestUrls = [];
    providerHandler = toolThenAnswer("call_single_1");
    const convId = await newConversation();
    const sent = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", body: JSON.stringify({ text: SELLER_REQUEST }) });
    const sentBody = (await sent.json()) as { turnId: string };
    assert.equal(await runtime.worker.tick(), true);
    assert.equal(runtime.store.getTurn(sentBody.turnId)?.status, "completed");
    assert.equal(requestUrls.length, 1, "single-use key must make exactly one Coffee request");
    assert.match(requestUrls[0]!, /\/sales\/sellers/);
    const finished = runtime.store.listEvents(sentBody.turnId, 0).find((event) => event.type === "tool.finished");
    assert.equal(finished?.payload.ok, true);

    requestUrls = [];
    providerHandler = toolThenAnswer("call_single_2");
    const convId2 = await newConversation();
    const sent2 = await authed(`/api/app/chat/${convId2}/messages`, { method: "POST", body: JSON.stringify({ text: SELLER_REQUEST }) });
    const sentBody2 = (await sent2.json()) as { turnId: string };
    assert.equal(await runtime.worker.tick(), true);
    assert.equal(requestUrls.length, 0, "consumed single-use key must not be sent again");
    const failed = runtime.store.listEvents(sentBody2.turnId, 0).find((event) => event.type === "tool.finished");
    assert.equal(failed?.payload.ok, false);
    assert.equal(failed?.payload.error, "secret_single_use_consumed");
  });

  it("retries an empty model answer instead of replying Готово", async () => {
    providerCalls = [];
    let step = 0;
    providerHandler = () => {
      step += 1;
      if (step === 1) return sse([{ choices: [{ delta: { content: "" } }] }]);
      return sse([
        { choices: [{ delta: { content: "Данные рейтинга получены." } }] },
        { usage: { prompt_tokens: 20, completion_tokens: 5 } },
      ]);
    };

    const convId = await newConversation();
    const sent = await authed(`/api/app/chat/${convId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: SELLER_REQUEST }),
    });
    assert.equal(sent.status, 202);
    const sentBody = (await sent.json()) as { turnId: string };
    assert.equal(await runtime.worker.tick(), true);
    assert.equal(runtime.store.getTurn(sentBody.turnId)?.status, "completed");
    assert.equal(providerCalls.length, 2);
    assert.match(JSON.stringify(providerCalls[1]), /Вызови подходящий инструмент/);
    const assistant = runtime.store.listMessages(convId, { limit: 10 }).find((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.equal(assistant.content, "Данные рейтинга получены.");
  });

  it("honours GRIHA_COFFEE_TIMEOUT_MS", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    runtime.secretVault.save({
      tenantId: owner.tenantId,
      userId: owner.id,
      name: "API_APP_67COFFEE_RU",
      value: COFFEE_TOKEN,
      host: "127.0.0.1",
      usageMode: "reusable",
    });
    sellerDelayMs = 300;
    const runSellerTurn = async (): Promise<Record<string, unknown> | undefined> => {
      let step = 0;
      providerHandler = () => {
        step += 1;
        if (step === 1) {
          return sse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_coffee_timeout", function: { name: "coffee_sales_sellers", arguments: JSON.stringify({ storeUuid: "store-1", month: "2026-12" }) } },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return sse([{ choices: [{ delta: { content: "Ответ по данным." } }] }]);
      };
      const convId = await newConversation();
      const sent = await authed(`/api/app/chat/${convId}/messages`, { method: "POST", body: JSON.stringify({ text: SELLER_REQUEST }) });
      assert.equal(sent.status, 202);
      const { turnId } = (await sent.json()) as { turnId: string };
      assert.equal(await runtime.worker.tick(), true);
      return runtime.store.listEvents(turnId, 0).find((event) => event.type === "tool.finished")?.payload;
    };
    try {
      process.env.GRIHA_COFFEE_TIMEOUT_MS = "100";
      const timedOut = await runSellerTurn();
      assert.equal(timedOut?.ok, false, JSON.stringify(timedOut));
      assert.equal(timedOut?.error, "timeout");
      process.env.GRIHA_COFFEE_TIMEOUT_MS = "5000";
      const ok = await runSellerTurn();
      assert.equal(ok?.ok, true, JSON.stringify(ok));
    } finally {
      delete process.env.GRIHA_COFFEE_TIMEOUT_MS;
      sellerDelayMs = 0;
    }
  });

  it("coffee block follows V4-10/D24: store UUID or unresolved agent ref alone do not enable it", () => {
    const keys = ["GRIHA_COFFEE_TOKEN", "GRIHA_APP_API_TOKEN", "GRIHA_COFFEE_BASE_URL", "GRIHA_COFFEE_AGENT_SECRET_REF", "GRIHA_COFFEE_STORE_UUID"] as const;
    const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) delete process.env[key];
    const store = openSecretaryStore(":memory:");
    try {
      const owner = store.ensureOwner("777900024", "Owner");
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "coffee-env" });
      const systemText = (suffix: string): string => {
        const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: `coffee-env-${suffix}` }).turn;
        const ctx = buildDialogueContext({ store, turn, user: owner, userMessage: "Привет, как дела?", requestedMode: "agent" });
        return ctx.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n");
      };
      assert.equal(systemText("none").includes("## 6.7 Coffee"), false);
      process.env.GRIHA_COFFEE_STORE_UUID = "store-1";
      assert.equal(systemText("store").includes("## 6.7 Coffee"), false);
      delete process.env.GRIHA_COFFEE_STORE_UUID;
      process.env.GRIHA_COFFEE_AGENT_SECRET_REF = "secret:API_APP_67COFFEE_RU";
      assert.equal(systemText("secret-ref").includes("## 6.7 Coffee"), false);
      process.env.GRIHA_COFFEE_TOKEN = "agt_test";
      assert.equal(systemText("token").includes("## 6.7 Coffee"), true);
    } finally {
      store.close();
      for (const key of keys) {
        const value = saved[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("coffee tools are always available and the catalog says so", async () => {
    assert.deepEqual(getToolCatalogEntry("coffee_sales_sellers")?.availability, ["always"]);
    assert.deepEqual(getToolCatalogEntry("coffee_timesheet_get")?.availability, ["always"]);
    assert.deepEqual(getToolCatalogEntry("coffee_timesheet_periods")?.availability, ["always"]);
    assert.deepEqual(getToolCatalogEntry("coffee_timesheet_status")?.availability, ["always"]);
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    const user = runtime.store.createUser({ tenantId: owner.tenantId, telegramId: "777900026", displayName: "No coffee", role: "employee" });
    const conv = runtime.store.createConversation({ tenantId: owner.tenantId, userId: user.id, channel: "pwa", title: "no-coffee" });
    const turn = runtime.store.createTurn({ conversationId: conv.id, userId: user.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "w7-26-1" }).turn;
    const executeTool = (
      runtime.worker as unknown as { executeTool: (turn: unknown, name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>> }
    ).executeTool.bind(runtime.worker);
    const result = await executeTool(turn, "coffee_timesheet_get", { month: "2026-12" });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.error, "coffee_not_configured");
  });
});
