import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500012";
const MASTER = Buffer.alloc(32, 62);

describe("G5-08 isolated automation context", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function makeConversation(title: string): string {
    return runtime.store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title }).id;
  }

  async function createAutomation(recipe: Record<string, unknown>, conversationId: string): Promise<string> {
    const res = await api("/api/app/automations", {
      method: "POST",
      body: JSON.stringify({ name: `Isolation ${Date.now()}-${Math.random()}`, triggerType: "manual", conversationId, recipe: { prompt: "Фоновая задача", operationMode: "act", ...recipe } }),
    });
    assert.equal(res.status, 201);
    return ((await res.json()) as { automation: { id: string } }).automation.id;
  }

  async function triggerAndRun(automationId: string): Promise<{ runId: string; turnId: string }> {
    const res = await api(`/api/app/automations/${encodeURIComponent(automationId)}/trigger`, { method: "POST", body: "{}" });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { run: { id: string }; turnId: string };
    assert.equal(await runtime.worker.tick(), true);
    return { runId: body.run.id, turnId: body.turnId };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-isolation-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    const provider = runtime.providers.create(owner, { kind: "mock", label: "Mock", models: { main: "mock" } });
    runtime.providers.activate(owner, provider.id);
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("runs isolated automation in a fresh conversation", async () => {
    const source = makeConversation("Isolated source");
    runtime.store.appendMessage({ conversationId: source, role: "user", content: "Старая личная история" });
    const automationId = await createAutomation({}, source);
    const automationBefore = runtime.store.getAutomation(automationId, tenantId);
    const { turnId } = await triggerAndRun(automationId);
    const turn = runtime.store.getTurn(turnId);
    assert.ok(turn);
    assert.notEqual(turn?.conversationId, source);
    const runConversation = runtime.store.getConversation(turn!.conversationId);
    assert.match(String(runConversation?.title ?? ""), /Automation run:/);
    const runMessages = runtime.store.listMessages(turn!.conversationId, { limit: 20 });
    assert.ok(runMessages.some((message) => message.content.includes("Фоновый запуск автоматизации: истории чата нет, опирайся на инструкцию и память.")));
    assert.equal(runMessages.some((message) => message.content.includes("Старая личная история")), false);
    const automationAfter = runtime.store.getAutomation(automationId, tenantId);
    assert.equal(String(automationAfter?.conversation_id), String(automationBefore?.conversation_id));
  });

  it("legacy conversation mode keeps the original conversation", async () => {
    const source = makeConversation("Legacy context source");
    const automationId = await createAutomation({ context: "conversation" }, source);
    const beforeCount = runtime.store.listConversations(tenantId, ownerId, 200).length;
    const { turnId } = await triggerAndRun(automationId);
    const turn = runtime.store.getTurn(turnId);
    assert.equal(turn?.conversationId, source);
    const messages = runtime.store.listMessages(source, { limit: 20 });
    assert.ok(messages.some((message) => message.content.includes("Фоновая задача")));
    assert.equal(runtime.store.listConversations(tenantId, ownerId, 200).length, beforeCount);
  });

  it("attach_history is rejected in isolated mode", async () => {
    const source = makeConversation("Attach history rejected");
    const res = await api("/api/app/automations", {
      method: "POST",
      body: JSON.stringify({
        name: "Bad attach history",
        triggerType: "manual",
        conversationId: source,
        recipe: { prompt: "Сводка", attach_history: true },
      }),
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error?: string }).error, "validation_error");
    const legacy = await api("/api/app/automations", {
      method: "POST",
      body: JSON.stringify({
        name: "Good attach history",
        triggerType: "manual",
        conversationId: source,
        recipe: { prompt: "Сводка", context: "conversation", attach_history: true },
      }),
    });
    assert.equal(legacy.status, 201);
  });
});
