import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { AppSecretVault, openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

const OWNER = "777000602";
const MASTER = Buffer.alloc(32, 42);
const SINGLE_USE_TOKEN = "agt_test_single_use_timesheet_token";

function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("coffee_timesheet_status does not need a store (COF-11)", () => {
  it("calls /me before resolving a store even for a single-use token", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-coffee-status-"));
    const envKeys = [
      "GRISH_AI_HOME",
      "GRIHA_HTTP_ALLOW_PRIVATE",
      "GRIHA_HTTP_ALLOW_HTTP",
      "GRIHA_HTTP_ALLOWED_PORTS",
      "GRIHA_COFFEE_BASE_URL",
      "GRIHA_COFFEE_TOKEN",
      "GRIHA_APP_API_TOKEN",
      "GRIHA_COFFEE_STORE_UUID",
      "GRIHA_SKILL_SANDBOX",
      "GRIHA_SANDBOX_BACKEND",
    ] as const;
    const previous = new Map(envKeys.map((key) => [key, process.env[key]]));
    const requested: string[] = [];
    const server = http.createServer((req, res) => {
      requested.push((req.url ?? "").split("?")[0] ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      if ((req.url ?? "").startsWith("/api/agent/v1/me")) {
        res.end(JSON.stringify({ ok: true, token: { id: "t1" }, scopes: ["timesheet:read"] }));
        return;
      }
      if ((req.url ?? "").startsWith("/api/agent/v1/stores")) {
        res.end(JSON.stringify({ stores: [{ uuid: "store-1", name: "A" }, { uuid: "store-2", name: "B" }] }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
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
      // Deterministic: legacy path (no auto-seed) unless a backend is intentionally available.
      process.env.GRIHA_SKILL_SANDBOX = "enforce";
      process.env.GRIHA_SANDBOX_BACKEND = "none";
      delete process.env.GRIHA_COFFEE_TOKEN;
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
      vault.save({
        tenantId: owner.tenantId,
        userId: owner.id,
        name: "API_APP_67COFFEE_RU",
        value: SINGLE_USE_TOKEN,
        host: "127.0.0.1",
        hint: "6.7 Coffee",
        usageMode: "single_use",
      });

      let requests = 0;
      let advertised: string[] = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        requests += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function?: { name?: string } }> };
        if (requests === 1) {
          advertised = (body.tools ?? []).map((tool) => tool.function?.name ?? "");
          return sse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_status", function: { name: "coffee_timesheet_status", arguments: "{}" } },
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
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Coffee status" });
      const turn = store.createTurn({
        conversationId: conv.id,
        userId: owner.id,
        tenantId: owner.tenantId,
        channel: "pwa",
        mode: "agent",
        idempotencyKey: "coffee-status-1",
      }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Покажи табель кофейни за декабрь" });

      assert.equal(await worker.tick(), true);
      assert.ok(advertised.includes("coffee_timesheet_status"), `coffee_timesheet_status must be advertised, got: ${advertised.join(", ")}`);
      const finished = store.listEvents(turn.id, 0).filter((event) => event.type === "tool.finished");
      assert.equal(finished.length, 1, "exactly one tool call expected");
      assert.equal((finished[0]?.payload as { ok?: boolean }).ok, true, JSON.stringify(finished[0]?.payload));
      assert.deepEqual(requested.filter((url) => url.startsWith("/api/agent/v1")), ["/api/agent/v1/me"]);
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
  });
});
