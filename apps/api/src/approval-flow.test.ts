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

describe("approval and permission flow", () => {
  it("pauses on strict approval, resumes after approve, and denies writes in readonly", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-approval-flow-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 3), voiceDir: path.join(home, "voice") });
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
        const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
        if (hasToolResult) {
          return sse([{ choices: [{ delta: { content: "Готово: задача обработана." } }] }]);
        }
        return sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      function: { name: "task_create", arguments: "{\"title\":\"Купить хлеб\"}" },
                    },
                  ],
                },
              },
            ],
          },
        ]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Approval flow" });
      const first = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "approval-1" });
      store.appendMessage({ conversationId: conv.id, turnId: first.turn.id, role: "user", content: "Создай задачу купить хлеб" });
      store.setPermissionMode(owner.id, "strict");
      assert.equal(await worker.tick(), true);
      const waiting = store.getTurn(first.turn.id);
      assert.equal(waiting?.status, "waiting_approval");
      assert.equal(store.listTasks(owner.tenantId, owner.id).length, 0);
      const approvals = store.listApprovals(owner.tenantId, owner.id, "pending");
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0]?.toolName, "task_create");
      assert.ok(store.getPendingTool(first.turn.id));

      store.decideApproval(approvals[0]!.id, owner.tenantId, owner.id, "approve", "ok", owner.id);
      assert.equal((await worker.tick()), true);
      const finished = store.getTurn(first.turn.id);
      assert.equal(finished?.status, "completed");
      const tasks = store.listTasks(owner.tenantId, owner.id);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.title, "Купить хлеб");
      assert.equal(store.getApproval(approvals[0]!.id)?.status, "consumed");

      // readonly: next write tool is denied and not executed
      const conv2 = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Readonly flow" });
      const second = store.createTurn({ conversationId: conv2.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "approval-2" });
      store.appendMessage({ conversationId: conv2.id, turnId: second.turn.id, role: "user", content: "Создай ещё задачу" });
      store.setPermissionMode(owner.id, "readonly");
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(second.turn.id)?.status, "completed");
      assert.equal(store.listTasks(owner.tenantId, owner.id).length, 1);
      assert.equal(store.listApprovals(owner.tenantId, owner.id, "pending").length, 0);
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
