import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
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

describe("PWA worker http_request tool", () => {
  it("selects and executes http_request through the worker", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-http-worker-"));
    process.env.GRISH_AI_HOME = home;
    process.env.GRIHA_HTTP_ALLOW_PRIVATE = "1";
    process.env.GRIHA_HTTP_ALLOW_HTTP = "1";
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    process.env.GRIHA_HTTP_ALLOWED_PORTS = String(address.port);
    const url = `http://127.0.0.1:${address.port}/health`;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 4), voiceDir: path.join(home, "voice") });
      let providerCalls = 0;
      const fetchImpl: typeof fetch = async (_input, init) => {
        providerCalls += 1;
        if (providerCalls === 1) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function: { name: string } }> };
          assert.ok(body.tools?.some((tool) => tool.function.name === "http_request"), "http_request schema must be sent to provider");
          return sse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_http_1", function: { name: "http_request", arguments: JSON.stringify({ url, method: "GET" }) } },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return sse([{ choices: [{ delta: { content: `Проверил: 200 по ${url}` } }] }, { usage: { prompt_tokens: 20, completion_tokens: 8 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "HTTP tool" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "http-tool-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: `Сделай HTTP запрос ${url}` });
      assert.equal(await worker.tick(), true);
      const finished = store.getTurn(turn.id);
      assert.equal(finished?.status, "completed");
      const toolFinished = store.listEvents(turn.id, 0).filter((event) => event.type === "tool.finished");
      assert.equal(toolFinished.length, 1);
      assert.equal(toolFinished[0]?.payload.ok, true);
      assert.equal(toolFinished[0]?.payload.name, "http_request");
      assert.equal(store.getHttpSkillEnabled(owner.id), true);
    } finally {
      store.close();
      server.close();
      await once(server, "close");
      delete process.env.GRISH_AI_HOME;
      delete process.env.GRIHA_HTTP_ALLOW_PRIVATE;
      delete process.env.GRIHA_HTTP_ALLOW_HTTP;
      delete process.env.GRIHA_HTTP_ALLOWED_PORTS;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
