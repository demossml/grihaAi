import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "../app/config.js";
import { ProviderService } from "../app/providers/service.js";
import { TurnWorker } from "../app/turns/worker.js";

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

describe("V4-07 boundary audit from the subagent tool-argument path", () => {
  it("writes a security.boundary event when a subagent tool call is blocked by BoundaryGuard", async () => {
    const prevMode = process.env.GRIHA_BOUNDARY_MODE;
    process.env.GRIHA_BOUNDARY_MODE = "block";
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-subagent-boundary-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000903", "Owner");
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 11),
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
                          id: "call_sa_boundary",
                          function: {
                            name: "http_request",
                            arguments: JSON.stringify({ method: "GET", url: "https://example.com/api?email=user@example.com" }),
                          },
                        },
                      ],
                    },
                  },
                ],
              },
            ]);
          }
          sawBlockedResult = messages.some((message) => message.role === "tool" && String(message.content ?? "").includes("boundary_blocked"));
          return sse([{ choices: [{ delta: { content: "Запрос содержал персональные данные и был остановлен." } }] }, { usage: { prompt_tokens: 50, completion_tokens: 10 } }]);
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
                          arguments: JSON.stringify({ tasks: [{ prompt: "Проверь ссылку", allowedTools: ["http_request"] }] }),
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return sse([{ choices: [{ delta: { content: "Готово." } }] }, { usage: { prompt_tokens: 30, completion_tokens: 8 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Boundary delegation" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "subagent-boundary-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Проверь ссылку через субагента" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      assert.equal(sawBlockedResult, true, "subagent tool call was blocked by BoundaryGuard");

      const events = store.listAudit({ tenantId: owner.tenantId, action: "security.boundary", limit: 50 });
      const toolArgsEvent = events.find((event) => (event.meta as Record<string, unknown>)?.direction === "tool_args" && (event.meta as Record<string, unknown>)?.destination === "http_request");
      assert.ok(toolArgsEvent, "subagent tool-argument boundary finding leaves an audit event");
      assert.equal((toolArgsEvent.meta as Record<string, unknown>).blocked, true);
      assert.equal(toolArgsEvent.targetId, turn.id);
    } finally {
      if (prevMode === undefined) delete process.env.GRIHA_BOUNDARY_MODE;
      else process.env.GRIHA_BOUNDARY_MODE = prevMode;
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
