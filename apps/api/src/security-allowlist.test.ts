import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSecretaryStore } from "@griha/secretary-data";
import { buildDialogueContext } from "./app/turns/context-builder.js";
import { resolveSecretaryConfig } from "./app/config.js";
import { ProviderService } from "./app/providers/service.js";
import { TurnWorker } from "./app/turns/worker.js";
import type { User } from "@griha/secretary-core";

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

function toolCallFetch(toolName: string, args: Record<string, unknown>): { fetchImpl: typeof fetch; requests: Array<{ model?: string; tools?: unknown[] }> } {
  const requests: Array<{ model?: string; tools?: unknown[] }> = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; messages?: Array<{ role?: string }>; tools?: unknown[] };
    requests.push({ ...(body.model ? { model: body.model } : {}), ...(body.tools ? { tools: body.tools } : {}) });
    const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
    if (hasToolResult) {
      return sse([{ choices: [{ delta: { content: "Готово." } }] }, { usage: { prompt_tokens: 11, completion_tokens: 7 } }]);
    }
    return sse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_allow_1",
                  function: { name: toolName, arguments: JSON.stringify(args) },
                },
              ],
            },
          },
        ],
      },
      { usage: { prompt_tokens: 20, completion_tokens: 10 } },
    ]);
  };
  return { fetchImpl, requests };
}

function setup(): {
  home: string;
  store: ReturnType<typeof openSecretaryStore>;
  owner: User;
  employee: User;
  config: ReturnType<typeof resolveSecretaryConfig>;
  cleanup: () => void;
} {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-allowlist-"));
  process.env.GRISH_AI_HOME = home;
  delete process.env.GRIHA_ENFORCE_TOOL_ALLOWLIST;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const owner = store.ensureOwner(OWNER_TG, "Owner");
  const invite = store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "employee" });
  const employee = store.redeemInvite(invite.code, "777000222", "Employee");
  assert.ok(employee);
  const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 3), voiceDir: path.join(home, "voice") });
  return {
    home,
    store,
    owner,
    employee,
    config,
    cleanup: () => {
      store.close();
      delete process.env.GRISH_AI_HOME;
      delete process.env.GRIHA_ENFORCE_TOOL_ALLOWLIST;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

async function runTurn(input: {
  store: ReturnType<typeof openSecretaryStore>;
  config: ReturnType<typeof resolveSecretaryConfig>;
  owner: User;
  actor: User;
  fetchImpl: typeof fetch;
  prompt: string;
  key: string;
}): Promise<{ turnId: string; conversationId: string }> {
  const providers = new ProviderService(input.store, input.config, input.fetchImpl);
  providers.create(input.actor, { kind: "deepseek", apiKey: "sk-test", models: { main: "deepseek-chat" } });
  const worker = new TurnWorker(input.store, providers);
  const conv = input.store.createConversation({ tenantId: input.actor.tenantId, userId: input.actor.id, channel: "pwa", title: "Allowlist" });
  const created = input.store.createTurn({ conversationId: conv.id, userId: input.actor.id, tenantId: input.actor.tenantId, channel: "pwa", idempotencyKey: input.key });
  input.store.appendMessage({ conversationId: conv.id, turnId: created.turn.id, role: "user", content: input.prompt });
  assert.equal(await worker.tick(), true);
  return { turnId: created.turn.id, conversationId: conv.id };
}

describe("employee tool allowlist enforcement (R-01)", () => {
  it("denies a tool that is not in the active assignment allowlist and hides its schema", async () => {
    const ctx = setup();
    try {
      ctx.store.createAssignment({
        tenantId: ctx.owner.tenantId,
        createdBy: ctx.owner.id,
        assigneeUserId: ctx.employee.id,
        title: "Список задач",
        instructions: "Покажи список задач.",
        allowedTools: ["task_list"],
      });
      const { fetchImpl, requests } = toolCallFetch("task_create", { title: "Купить хлеб" });
      const { turnId } = await runTurn({
        store: ctx.store,
        config: ctx.config,
        owner: ctx.owner,
        actor: ctx.employee,
        fetchImpl,
        prompt: "Создай задачу купить хлеб",
        key: "allowlist-1",
      });
      assert.equal(ctx.store.getTurn(turnId)?.status, "completed");
      assert.equal(ctx.store.listTasks(ctx.owner.tenantId, ctx.employee.id).length, 0);
      const events = ctx.store.listEvents(turnId, 0);
      const finished = events.find((event) => event.type === "tool.finished");
      assert.ok(finished);
      assert.equal(finished.payload.error, "permission_denied");
      assert.equal(finished.payload.ok, false);
      const started = events.find((event) => event.type === "turn.started");
      assert.ok(started);
      const selectedTools = started.payload.selectedTools as string[];
      assert.equal(selectedTools.includes("task_create"), false);
      assert.equal(selectedTools.length, 0, "decision plan must not be widened to all assigned tools");
      // The denied tool schema is never sent to the model.
      const firstRequest = requests[0];
      assert.ok(firstRequest);
      const sentToolNames = ((firstRequest.tools ?? []) as Array<{ function?: { name?: string } }>).map((tool) => tool.function?.name);
      assert.deepEqual(sentToolNames, []);
      const audit = ctx.store.listAudit({ tenantId: ctx.owner.tenantId, limit: 50 }).filter((entry) => entry.action === "tool.permission_denied");
      assert.equal(audit.length, 1);
      assert.equal(audit[0]?.meta?.tool, "task_create");
    } finally {
      ctx.cleanup();
    }
  });

  it("executes a tool that is explicitly allowed by the assignment", async () => {
    const ctx = setup();
    try {
      ctx.store.createAssignment({
        tenantId: ctx.owner.tenantId,
        createdBy: ctx.owner.id,
        assigneeUserId: ctx.employee.id,
        title: "Список задач",
        instructions: "Покажи список задач.",
        allowedTools: ["task_list", "task_create"],
      });
      const { fetchImpl } = toolCallFetch("task_create", { title: "Отчёт к пятнице" });
      const { turnId } = await runTurn({
        store: ctx.store,
        config: ctx.config,
        owner: ctx.owner,
        actor: ctx.employee,
        fetchImpl,
        prompt: "Создай задачу отчёт к пятнице",
        key: "allowlist-2",
      });
      assert.equal(ctx.store.getTurn(turnId)?.status, "completed");
      const tasks = ctx.store.listTasks(ctx.owner.tenantId, ctx.employee.id);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.title, "Отчёт к пятнице");
      const finished = ctx.store.listEvents(turnId, 0).filter((event) => event.type === "tool.finished");
      assert.equal(finished.length, 1);
      assert.equal(finished[0]?.payload.ok, true);
      assert.equal(finished[0]?.payload.error, undefined);
    } finally {
      ctx.cleanup();
    }
  });

  it("denies write tools for an employee without active assignments", async () => {
    const ctx = setup();
    try {
      const { fetchImpl } = toolCallFetch("task_create", { title: "Тихая задача" });
      const { turnId } = await runTurn({
        store: ctx.store,
        config: ctx.config,
        owner: ctx.owner,
        actor: ctx.employee,
        fetchImpl,
        prompt: "Создай задачу тихая задача",
        key: "allowlist-3",
      });
      assert.equal(ctx.store.getTurn(turnId)?.status, "completed");
      assert.equal(ctx.store.listTasks(ctx.owner.tenantId, ctx.employee.id).length, 0);
      const finished = ctx.store.listEvents(turnId, 0).find((event) => event.type === "tool.finished");
      assert.equal(finished?.payload.error, "permission_denied");
      const started = ctx.store.listEvents(turnId, 0).find((event) => event.type === "turn.started");
      assert.deepEqual(started?.payload.selectedTools, []);
    } finally {
      ctx.cleanup();
    }
  });

  it("keeps owner tools unrestricted and filters schemas only for employees", async () => {
    const ctx = setup();
    try {
      const { fetchImpl } = toolCallFetch("task_create", { title: "Задача владельца" });
      const { turnId } = await runTurn({
        store: ctx.store,
        config: ctx.config,
        owner: ctx.owner,
        actor: ctx.owner,
        fetchImpl,
        prompt: "Создай задачу задача владельца",
        key: "allowlist-4",
      });
      assert.equal(ctx.store.getTurn(turnId)?.status, "completed");
      const tasks = ctx.store.listTasks(ctx.owner.tenantId, ctx.owner.id);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]?.title, "Задача владельца");

      const conv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.employee.id, channel: "pwa", title: "ctx" });
      const turn = ctx.store.createTurn({ conversationId: conv.id, userId: ctx.employee.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "allowlist-ctx" }).turn;
      const employeeCtx = buildDialogueContext({ store: ctx.store, turn, user: ctx.employee, userMessage: "Создай задачу и покажи список" });
      assert.deepEqual(employeeCtx.selectedToolNames, []);

      const ownerConv = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.owner.id, channel: "pwa", title: "ctx-owner" });
      const ownerTurn = ctx.store.createTurn({ conversationId: ownerConv.id, userId: ctx.owner.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "allowlist-ctx-owner" }).turn;
      const ownerCtx = buildDialogueContext({ store: ctx.store, turn: ownerTurn, user: ctx.owner, userMessage: "Создай задачу и покажи список" });
      assert.ok(ownerCtx.selectedToolNames.includes("task_create"));
    } finally {
      ctx.cleanup();
    }
  });
});

  it("executes a tool from the stable advertised pack when the decision plan selected another tool", async () => {
    const ctx = setup();
    try {
      const { fetchImpl, requests } = toolCallFetch("task_create", { title: "Задача из стабильного пака" });
      const { turnId } = await runTurn({
        store: ctx.store,
        config: ctx.config,
        owner: ctx.owner,
        actor: ctx.owner,
        fetchImpl,
        prompt: "Покажи список задач",
        key: "stable-pack-exec",
      });
      assert.equal(ctx.store.getTurn(turnId)?.status, "completed");
      const tools = (requests[0]?.tools ?? []) as Array<{ function?: { name?: string } }>;
      assert.ok(tools.some((tool) => tool.function?.name === "task_create"), "advertised stable pack includes task_create");
      const tasks = ctx.store.listTasks(ctx.owner.tenantId, ctx.owner.id);
      assert.equal(tasks.length, 1, "a tool visible to the model must be executable (no tool_not_allowed_by_plan mismatch)");
      assert.equal(tasks[0]?.title, "Задача из стабильного пака");
    } finally {
      ctx.cleanup();
    }
  });


describe("assignment scope enforcement (R-36 / AUD-BIZ-019)", () => {
  it("allows the assignment's tools only inside the conversations listed in scope", async () => {
    const ctx = setup();
    try {
      ctx.store.createAssignment({
        tenantId: ctx.owner.tenantId,
        createdBy: ctx.owner.id,
        assigneeUserId: ctx.employee.id,
        title: "Только в первом чате",
        instructions: "Создавай задачи только в разрешённом чате.",
        allowedTools: ["task_create"],
        scope: { conversationIds: ["conv_allowed"] },
      });
      const providers = new ProviderService(ctx.store, ctx.config, toolCallFetch("task_create", { title: "Задача из чата" }).fetchImpl);
      providers.create(ctx.employee, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(ctx.store, providers);

      // Disallowed conversation (not in scope).
      const other = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.employee.id, channel: "pwa", title: "Other" });
      const deniedTurn = ctx.store.createTurn({ conversationId: other.id, userId: ctx.employee.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "scope-other" }).turn;
      ctx.store.appendMessage({ conversationId: other.id, turnId: deniedTurn.id, role: "user", content: "Создай задачу из чата" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.listTasks(ctx.owner.tenantId, ctx.employee.id).length, 0, "scope excludes this conversation");
      const deniedEvent = ctx.store.listEvents(deniedTurn.id, 0).find((event) => event.type === "tool.finished");
      assert.equal(deniedEvent?.payload.error, "permission_denied");

      // Allowed conversation: the created conversation id must equal the scope entry. Use the scope id itself by
      // creating a conversation whose id we control via the scope check — pick the id from a fresh assignment.
      const allowed = ctx.store.createConversation({ tenantId: ctx.owner.tenantId, userId: ctx.employee.id, channel: "pwa", title: "Allowed" });
      ctx.store.createAssignment({
        tenantId: ctx.owner.tenantId,
        createdBy: ctx.owner.id,
        assigneeUserId: ctx.employee.id,
        title: "Разрешённый чат",
        instructions: "Создавай задачи здесь.",
        allowedTools: ["task_create"],
        scope: { conversationId: allowed.id },
      });
      const allowedTurn = ctx.store.createTurn({ conversationId: allowed.id, userId: ctx.employee.id, tenantId: ctx.owner.tenantId, channel: "pwa", idempotencyKey: "scope-allowed" }).turn;
      ctx.store.appendMessage({ conversationId: allowed.id, turnId: allowedTurn.id, role: "user", content: "Создай задачу из чата" });
      assert.equal(await worker.tick(), true);
      assert.equal(ctx.store.listTasks(ctx.owner.tenantId, ctx.employee.id).length, 1, "scope grants tools inside the allowed conversation");
    } finally {
      ctx.cleanup();
    }
  });
});
