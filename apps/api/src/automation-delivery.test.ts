import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500011";
const MASTER = Buffer.alloc(32, 61);

describe("G5-07 automation delivery and quiet mode", () => {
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

  async function createAutomation(recipe: Record<string, unknown>, conversationId?: string): Promise<{ id: string; conversationId?: string }> {
    const res = await api("/api/app/automations", {
      method: "POST",
      body: JSON.stringify({
        name: `Delivery ${Date.now()}-${Math.random()}`,
        triggerType: "manual",
        ...(conversationId ? { conversationId } : {}),
        recipe: { prompt: "Собери сводку", operationMode: "act", ...recipe },
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { automation: { id: string; conversation_id?: string } };
    return { id: body.automation.id, conversationId: body.automation.conversation_id };
  }

  async function triggerAndRun(automationId: string): Promise<{ runId: string; turnId: string }> {
    const res = await api(`/api/app/automations/${encodeURIComponent(automationId)}/trigger`, { method: "POST", body: "{}" });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { run: { id: string }; turnId: string };
    assert.equal(await runtime.worker.tick(), true);
    return { runId: body.run.id, turnId: body.turnId };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-delivery-"));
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

  it("defaults delivery to the source conversation", async () => {
    const source = makeConversation("Source delivery");
    const automation = await createAutomation({}, source);
    const { runId } = await triggerAndRun(automation.id);
    const messages = runtime.store.listMessages(source, { limit: 20 });
    assert.ok(messages.some((message) => message.role === "assistant" && message.content.includes("Mock-ответ")));
    const run = runtime.store.getAutomationRun(runId, tenantId);
    assert.equal(Number(run?.notified), 1);
    assert.equal(Number(run?.quiet), 0);
  });

  it("delivers to explicit target conversation", async () => {
    const source = makeConversation("Source explicit");
    const target = makeConversation("Target explicit");
    const automation = await createAutomation({ delivery: { to: [{ type: "conversation", id: target }], notify: "always" } }, source);
    const { runId } = await triggerAndRun(automation.id);
    const targetMessages = runtime.store.listMessages(target, { limit: 20 });
    assert.ok(targetMessages.some((message) => message.role === "assistant" && message.content.includes("Mock-ответ")));
    const run = runtime.store.getAutomationRun(runId, tenantId);
    const delivered = JSON.parse(String(run?.delivered_to ?? "[]")) as string[];
    assert.deepEqual(delivered, [target]);
    const runsRes = await api(`/api/app/automations/${encodeURIComponent(automation.id)}/runs`);
    assert.equal(runsRes.status, 200);
    const runs = (await runsRes.json()) as { runs: Array<{ quiet: boolean; notified: boolean; deliveredTo: string[] }> };
    assert.equal(runs.runs[0]?.notified, true);
    assert.equal(runs.runs[0]?.quiet, false);
    assert.deepEqual(runs.runs[0]?.deliveredTo, [target]);
  });

  it("rejects delivery to another tenant's conversation", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-delivery", telegramId: "777500091", displayName: "Other", role: "owner" });
    const foreign = runtime.store.createConversation({ tenantId: "tenant-other-delivery", userId: other.id, channel: "pwa", title: "Foreign" });
    const source = makeConversation("Source forbidden");
    const automation = await createAutomation({ delivery: { to: [{ type: "conversation", id: foreign.id }], notify: "always" } }, source);
    const res = await api(`/api/app/automations/${encodeURIComponent(automation.id)}/trigger`, { method: "POST", body: "{}" });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "automation_delivery_forbidden");
    assert.equal(runtime.store.listMessages(foreign.id, { limit: 20 }).length, 0);
    assert.equal(runtime.store.listMessages(source, { limit: 20 }).length, 0);
  });

  it("marks run quiet when notify=on_condition and reply has NO_NOTIFY marker", async () => {
    const source = makeConversation("Source quiet");
    const automation = await createAutomation({
      prompt: "Верни [[NO_NOTIFY]] если сообщать нечего",
      delivery: { notify: "on_condition", condition: "Есть что сообщить" },
    }, source);
    const { runId } = await triggerAndRun(automation.id);
    const run = runtime.store.getAutomationRun(runId, tenantId);
    assert.equal(Number(run?.quiet), 1);
    assert.equal(Number(run?.notified), 0);
    assert.equal(runtime.store.listMessages(source, { limit: 20 }).length, 0);
    const audits = runtime.store.listAudit({ tenantId, action: "automation.run.quiet", limit: 20 });
    assert.ok(audits.some((event) => event.targetId === runId));
  });

  it("notifies when reply has no marker", async () => {
    const source = makeConversation("Source notify");
    const automation = await createAutomation({ delivery: { notify: "on_condition", condition: "Есть что сообщить" } }, source);
    const { runId } = await triggerAndRun(automation.id);
    const run = runtime.store.getAutomationRun(runId, tenantId);
    assert.equal(Number(run?.quiet), 0);
    assert.equal(Number(run?.notified), 1);
    assert.ok(runtime.store.listMessages(source, { limit: 20 }).some((message) => message.role === "assistant"));
  });

  it("requires condition when notify=on_condition", async () => {
    const res = await api("/api/app/automations", {
      method: "POST",
      body: JSON.stringify({
        name: "Invalid condition",
        triggerType: "manual",
        recipe: { prompt: "Сводка", delivery: { notify: "on_condition" } },
      }),
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error?: string }).error, "validation_error");
  });

  it("keeps existing behavior when delivery is absent", async () => {
    const source = makeConversation("Source legacy");
    const automation = await createAutomation({}, source);
    const { runId } = await triggerAndRun(automation.id);
    const run = runtime.store.getAutomationRun(runId, tenantId);
    assert.equal(String(run?.status), "completed");
    assert.equal(Number(run?.quiet), 0);
    assert.equal(Number(run?.notified), 1);
    assert.ok(runtime.store.listMessages(source, { limit: 20 }).some((message) => message.role === "assistant"));
  });
});
