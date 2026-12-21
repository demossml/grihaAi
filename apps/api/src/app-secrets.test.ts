import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000321";
const MASTER = Buffer.alloc(32, 17);
const TOKEN = "agt_secret_integration_1234567890";

function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function cookieFrom(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("PWA user-provided API secrets", () => {
  let home = "";
  let server: http.Server;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let url = "";
  let receivedAuthorization = "";
  const providerBodies: Array<Record<string, unknown>> = [];

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-app-secrets-"));
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1";
    process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
    delete process.env.GRIHA_HTTP_ALLOWED_SECRET_REFS;
    server = http.createServer((req, res) => {
      receivedAuthorization = req.headers.authorization ?? "";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, authorization: receivedAuthorization }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    process.env.GRIHA_HTTP_ALLOWED_PORTS = String(address.port);
    url = `http://127.0.0.1:${address.port}/health`;

    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      providerBodies.push(body);
      if (providerBodies.length === 1) {
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_secret_1",
                      function: {
                        name: "http_request",
                        arguments: JSON.stringify({
                          url,
                          method: "GET",
                          auth: { type: "bearer", secretRef: "secret:API_127_0_0_1" },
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
        { choices: [{ delta: { content: "Проверил API по сохранённому секрету." } }] },
        { usage: { prompt_tokens: 20, completion_tokens: 6 } },
      ]);
    };
    runtime = createSecretaryRuntime({
      store,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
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
  });

  after(() => {
    runtime.store.close();
    server.close();
    delete process.env.GRISH_AI_HOME;
    delete process.env.GRIHA_HTTP_ALLOW_PRIVATE;
    delete process.env.GRIHA_HTTP_ALLOW_HTTP;
    delete process.env.GRIHA_HTTP_ALLOWED_PORTS;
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

  it("stores a pasted token encrypted, redacts the message, and uses it via secretRef", async () => {
    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);

    interface CreatedChatBody {
      conversation: { id: string; title?: string };
    }
    interface SentMessageBody {
      turnId: string;
      storedText?: string;
    }
    const created = await authed("/api/app/chat", {
      method: "POST",
      body: JSON.stringify({ title: `Токен ${TOKEN}` }),
    });
    assert.equal(created.status, 200);
    const createdBody = (await created.json()) as CreatedChatBody;
    const conv = createdBody.conversation;
    assert.equal(conv.title?.includes(TOKEN), false);

    const sent = await authed(`/api/app/chat/${conv.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: `Вот тебе токен для ${url}: ${TOKEN}\nПодключайся`, dialogueMode: "agent" }),
    });
    assert.equal(sent.status, 202);
    const sentBody = (await sent.json()) as SentMessageBody;
    assert.ok(sentBody.turnId);
    assert.equal(sentBody.storedText?.includes(TOKEN), false);
    assert.match(sentBody.storedText ?? "", /secret:API_127_0_0_1/);

    const storedMessages = runtime.store.listMessages(conv.id, { limit: 20 });
    assert.equal(storedMessages.some((message) => message.content.includes(TOKEN)), false);

    const secrets = runtime.store.listAppSecrets(owner.tenantId, owner.id);
    assert.equal(secrets.length, 1);
    assert.equal(secrets[0]?.name, "API_127_0_0_1");
    assert.equal(secrets[0]?.host, "127.0.0.1");
    const record = runtime.store.getAppSecretRecord(owner.tenantId, owner.id, "API_127_0_0_1");
    assert.ok(record);
    assert.equal(record.ciphertext.includes(TOKEN), false);
    assert.ok(runtime.store.listAudit({ tenantId: owner.tenantId, limit: 20 }).some((event) => event.action === "secret.saved"));

    const listed = await authed("/api/app/secrets");
    assert.equal(listed.status, 200);
    const listedText = await listed.text();
    assert.equal(listedText.includes(TOKEN), false);
    assert.match(listedText, /API_127_0_0_1/);

    assert.equal(await runtime.worker.tick(), true);
    assert.equal(receivedAuthorization, `Bearer ${TOKEN}`);
    assert.equal(runtime.store.getTurn(sentBody.turnId)?.status, "completed");

    const firstProvider = JSON.stringify(providerBodies[0]);
    assert.equal(firstProvider.includes(TOKEN), false);
    assert.match(firstProvider, /secret:API_127_0_0_1/);
    const toolFinished = runtime.store.listEvents(sentBody.turnId, 0).filter((event) => event.type === "tool.finished");
    assert.equal(toolFinished.length, 1);
    assert.equal(toolFinished[0]?.payload.ok, true);
    assert.equal(JSON.stringify(toolFinished[0]?.payload).includes(TOKEN), false);
    assert.equal(JSON.stringify(runtime.store.listMemory(owner.tenantId, owner.id)).includes(TOKEN), false);
  });
});
