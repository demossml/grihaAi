import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";

const OWNER_TG = "777000111";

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

function planSubmitFetch(): typeof fetch {
  return async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
    const hasToolResult = (body.messages ?? []).some((message) => message.role === "tool");
    if (hasToolResult) {
      return sse([{ choices: [{ delta: { content: "План отправлен на утверждение." } }] }, { usage: { prompt_tokens: 11, completion_tokens: 7 } }]);
    }
    return sse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_plan_1",
                  function: {
                    name: "plan_submit",
                    arguments: JSON.stringify({
                      title: "План подготовки отчёта",
                      goal: "Собрать и согласовать еженедельный отчёт",
                      steps: [{ id: "s1", title: "Собрать данные" }, { id: "s2", title: "Проверить суммы" }],
                      risks: ["Нет доступа к выгрузке"],
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      { usage: { prompt_tokens: 20, completion_tokens: 10 } },
    ]);
  };
}

describe("plan mode: the model can submit a plan (TLS-01)", () => {
  it("executes plan_submit and creates a pending_approval plan artifact", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-plan-submit-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner(OWNER_TG, "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 3), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, planSubmitFetch());
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);

      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "plan submit" });
      const created = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "plan-submit-1", operationMode: "plan" });
      store.appendMessage({ conversationId: conv.id, turnId: created.turn.id, role: "user", content: "Составь план подготовки еженедельного отчёта" });
      assert.equal(await worker.tick(), true);

      const finished = store.listEvents(created.turn.id, 0).find((event) => event.type === "tool.finished" && event.payload.name === "plan_submit");
      assert.ok(finished, "plan_submit должен быть вызван моделью");
      assert.equal(finished.payload.error, undefined);
      assert.equal(finished.payload.ok, true);

      const plans = store.listPlanArtifacts(owner.tenantId, conv.id);
      assert.equal(plans.length, 1, "plan_submit должен создать ровно один plan artifact");
      assert.equal(plans[0]?.status, "pending_approval");
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
