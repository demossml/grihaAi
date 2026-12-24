import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createPwaToolRegistry } from "@griha/core";
import { toolApprovalDecision } from "@griha/secretary-core";
import { createSecretaryRuntime } from "./app/index.js";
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

  it("rejects an approval: the tool is not executed and the turn finishes with approval_rejected", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-approval-reject-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 3), voiceDir: path.join(home, "voice") });
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string }> };
        const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
        if (hasToolResult) return sse([{ choices: [{ delta: { content: "Хорошо, не создаю." } }] }, { usage: { prompt_tokens: 12, completion_tokens: 4 } }]);
        return sse([
          {
            choices: [
              { delta: { tool_calls: [{ index: 0, id: "call_reject_1", function: { name: "task_create", arguments: JSON.stringify({ title: "Нельзя" }) } }] } },
            ],
          },
          { usage: { prompt_tokens: 15, completion_tokens: 5 } },
        ]);
      };
      const providers = new ProviderService(store, config, fetchImpl);
      providers.create(owner, { kind: "deepseek", apiKey: "sk-test" });
      const worker = new TurnWorker(store, providers);
      const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Reject flow" });
      const turn = store.createTurn({ conversationId: conv.id, userId: owner.id, tenantId: owner.tenantId, channel: "pwa", idempotencyKey: "reject-1" }).turn;
      store.appendMessage({ conversationId: conv.id, turnId: turn.id, role: "user", content: "Создай задачу нельзя" });
      store.setPermissionMode(owner.id, "strict");
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "waiting_approval");
      const approval = store.listApprovals(owner.tenantId, owner.id, "pending")[0]!;
      store.decideApproval(approval.id, owner.tenantId, owner.id, "reject", "не сейчас", owner.id);
      assert.equal(await worker.tick(), true);
      assert.equal(store.getTurn(turn.id)?.status, "completed");
      assert.equal(store.listTasks(owner.tenantId, owner.id).length, 0, "rejected tool must not execute");
      const events = store.listEvents(turn.id, 0);
      const finished = events.filter((event) => event.type === "tool.finished");
      assert.equal(finished.length, 1);
      assert.equal(finished[0]?.payload.ok, false);
      assert.equal(finished[0]?.payload.error, "approval_rejected");
      const started = events.filter((event) => event.type === "tool.started");
      assert.equal(started.length, 0, "rejected tool never starts");
      assert.equal(store.getApproval(approval.id)?.status, "rejected");
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("returns 409 when deciding an approval that is no longer pending", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-approval-409-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    try {
      const owner = store.ensureOwner("777000111", "Owner");
      const config = resolveSecretaryConfig({ enabled: true, devMode: true, ownerTelegramId: owner.telegramId, masterKey: Buffer.alloc(32, 3), voiceDir: path.join(home, "voice") });
      const runtime = createSecretaryRuntime({ store, config });
      const app = new Hono().route("/api/app", runtime.routes);
      const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const approval = store.createApproval({
        tenantId: owner.tenantId,
        userId: owner.id,
        conversationId: store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "c" }).id,
        toolName: "task_create",
        actionHash: "hash",
        argsRedacted: {},
        risk: "medium",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const decide = (decision: string) =>
        app.request(`/api/app/approvals/${approval.id}/decide`, {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify({ decision }),
        });
      const first = await decide("approve");
      assert.equal(first.status, 200);
      const second = await decide("approve");
      assert.equal(second.status, 409);
      assert.equal(((await second.json()) as { error: string }).error, "approval_not_pending");
      const contradict = await decide("reject");
      assert.equal(contradict.status, 409);
    } finally {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("applies the shared approval matrix to every mutating PWA tool", () => {
    const registry = createPwaToolRegistry();
    const sampleArgs: Record<string, Record<string, unknown>> = {
      http_request: { method: "POST", url: "https://example.com" },
      invoice_set_status: { status: "paid" },
    };
    const mutating = registry.allSpecs().flatMap((spec) => {
      const meta = registry.metaFor(spec.name, sampleArgs[spec.name] ?? {});
      if (!meta || (!meta.write && !meta.requiresApproval)) return [];
      return [{ name: spec.name, meta }];
    });
    assert.ok(mutating.length > 10, "expected mutating tools in the PWA catalog");
    for (const { name, meta } of mutating) {
      assert.equal(
        toolApprovalDecision("readonly", meta.risk, meta.requiresApproval === true, meta.write),
        "deny",
        `${name} must be denied in readonly`,
      );
      if (meta.requiresApproval) {
        assert.equal(
          toolApprovalDecision("default", meta.risk, true, meta.write),
          "require_approval",
          `${name} must require approval`,
        );
      }
    }
    const metaFor = (name: string) => registry.metaFor(name, sampleArgs[name] ?? {})!;
    const hostExec = metaFor("host_exec");
    assert.equal(toolApprovalDecision("default", hostExec.risk, hostExec.requiresApproval === true, hostExec.write), "require_approval");
    assert.equal(toolApprovalDecision("readonly", hostExec.risk, hostExec.requiresApproval === true, hostExec.write), "deny");

    const taskCreate = metaFor("task_create");
    assert.equal(toolApprovalDecision("strict", taskCreate.risk, taskCreate.requiresApproval === true, taskCreate.write), "require_approval");
    assert.equal(toolApprovalDecision("default", taskCreate.risk, taskCreate.requiresApproval === true, taskCreate.write), "allow");

    const httpPost = metaFor("http_request");
    assert.equal(httpPost.write, true);
    assert.equal(toolApprovalDecision("default", httpPost.risk, httpPost.requiresApproval === true, httpPost.write), "require_approval");
    assert.equal(toolApprovalDecision("readonly", httpPost.risk, httpPost.requiresApproval === true, httpPost.write), "deny");

    const invoicePaid = metaFor("invoice_set_status");
    assert.equal(toolApprovalDecision("auto_safe", invoicePaid.risk, invoicePaid.requiresApproval === true, invoicePaid.write), "require_approval");
  });
});
