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

describe("PWA worker tgcli tools", () => {
  it("routes tgcli_status and returns unconfigured state without network", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-tgcli-worker-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000222", "Owner");
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 5),
        voiceDir: path.join(home, "voice"),
      });
      let providerCalls = 0;
      const fetchImpl: typeof fetch = async (_input, init) => {
        providerCalls += 1;
        if (providerCalls === 1) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function: { name: string } }> };
          assert.ok(body.tools?.some((tool) => tool.function.name === "tgcli_status"), "tgcli_status schema must be sent to provider");
          return sse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_tgcli_1", function: { name: "tgcli_status", arguments: "{}" } },
                    ],
                  },
                },
              ],
            },
          ]);
        }
        return sse([{ choices: [{ delta: { content: "Telegram CLI пока не подключён." } }] }, { usage: { prompt_tokens: 20, completion_tokens: 8 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "TGCLI" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "tgcli-tool-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Подключи Telegram CLI" });
      assert.equal(await worker.tick(), true);
      const finished = store.getTurn(turn.id);
      assert.equal(finished?.status, "completed");
      const toolFinished = store.listEvents(turn.id, 0).filter((event) => event.type === "tool.finished");
      assert.equal(toolFinished.length, 1);
      assert.equal(toolFinished[0]?.payload.ok, true);
      assert.equal(toolFinished[0]?.payload.name, "tgcli_status");
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("PWA worker host tools", () => {
  it("requires owner approval before host_exec", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-host-worker-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000223", "Owner");
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 6),
        voiceDir: path.join(home, "voice"),
      });
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls += 1;
        if (calls === 1) {
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_host_1", function: { name: "host_exec", arguments: JSON.stringify({ argv: ["node", "-e", "console.log('ok')"] }) } }] } }] }]);
        }
        return sse([{ choices: [{ delta: { content: "Жду подтверждения." } }] }, { usage: { prompt_tokens: 10, completion_tokens: 4 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Host" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "host-exec-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Выполни команду на машине: node -e console.log('ok')" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "waiting_approval");
      const approvals = store.listApprovals(owner.tenantId, owner.id, "pending");
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0]?.toolName, "host_exec");
      assert.equal(store.listHostOperations(owner.tenantId, owner.id).length, 0);
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("PWA worker workflows", () => {
  it("runs a safe read-only workflow and persists steps/output", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-wf-worker-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000224", "Owner");
      const config = resolveSecretaryConfig({
        enabled: true,
        devMode: true,
        ownerTelegramId: owner.telegramId,
        masterKey: Buffer.alloc(32, 7),
        voiceDir: path.join(home, "voice"),
      });
      const providers = new ProviderService(store, config, async () => sse([]));
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "WF" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "wf-turn-1" }).turn;
      const run = store.createWorkflowRun({ tenantId: owner.tenantId, userId: owner.id, conversationId: conv.id, turnId: turn.id, name: "task_overview", input: {} });
      assert.equal(await worker.tick(), true);
      const updated = store.getWorkflowRun(run.id, owner.tenantId, owner.id);
      assert.equal(updated?.status, "completed");
      const steps = store.listWorkflowSteps(run.id);
      assert.equal(steps.length, 1);
      assert.equal(steps[0]?.status, "done");
      assert.match(String(updated?.output_json ?? ""), /tasks/);
      const delivered = store.listMessages(conv.id).filter((message) => message.role === "assistant" && message.kind === "system");
      assert.equal(delivered.length, 1);
      const createdEvents = store
        .listConversationEvents(conv.id, 0, 100)
        .filter((event) => event.type === "message.created" && String(event.payload.content ?? "").startsWith("Workflow "));
      assert.equal(createdEvents.length, 1);
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("PWA worker workflow signals", () => {
  it("pauses at wait_signal and resumes after signal", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-wf-signal-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000225", "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 8), voiceDir: path.join(home, "voice") });
      const providers = new ProviderService(store, config, async () => sse([]));
      const worker = new TurnWorker(store, providers);
      const run = store.createWorkflowRun({ tenantId: owner.tenantId, userId: owner.id, name: "knowledge_brief_confirm", input: { query: "test" } });
      await worker.tick();
      assert.equal(store.getWorkflowRun(run.id, owner.tenantId, owner.id)?.status, "waiting_signal");
      store.addWorkflowSignal(run.id, "confirm", { ok: true });
      store.updateWorkflowRun(run.id, { status: "queued" });
      await worker.tick();
      assert.equal(store.getWorkflowRun(run.id, owner.tenantId, owner.id)?.status, "completed");
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("PWA worker generative UI", () => {
  it("validates render_ui spec and attaches it to the assistant message", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-ui-worker-"));
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000226", "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 9), voiceDir: path.join(home, "voice") });
      const spec = {
        root: "dashboard",
        elements: {
          dashboard: { type: "Stack", props: { gap: "md" }, children: ["metrics"] },
          metrics: { type: "MetricGrid", props: { items: [{ label: "Выручка", value: "100 ₽" }] }, children: [] },
        },
      };
      let calls = 0;
      const fetchImpl: typeof fetch = async (_input, init) => {
        calls += 1;
        if (calls === 1) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: Array<{ function: { name: string } }> };
          assert.ok(body.tools?.some((tool) => tool.function.name === "render_ui"), "render_ui schema must be sent to provider");
          return sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_ui_1", function: { name: "render_ui", arguments: JSON.stringify({ spec }) } }] } }] }]);
        }
        return sse([{ choices: [{ delta: { content: "Вот результаты." } }] }, { usage: { prompt_tokens: 20, completion_tokens: 8 } }]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "UI" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", mode: "agent", idempotencyKey: "ui-tool-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Покажи результаты по сегодня" });
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      const assistant = store.listMessages(conv.id).find((message) => message.role === "assistant" && message.content === "Вот результаты.");
      assert.ok(assistant, "assistant message saved");
      assert.deepEqual(assistant?.ui, spec);
      const created = store.listConversationEvents(conv.id, 0, 100).filter((event) => event.type === "message.created");
      assert.ok(created.some((event) => event.payload.ui !== undefined));
    } finally {
      store.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
