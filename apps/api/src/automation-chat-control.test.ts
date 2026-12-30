import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { createAutomation } from "./app/automations/service.js";

const OWNER = "777500013";
const MASTER = Buffer.alloc(32, 63);

describe("G5-11 automation chat control tools", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerId = "";
  let tenantId = "";

  async function executeTool(turn: unknown, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const worker = runtime.worker as unknown as { executeTool: (turn: unknown, name: string, args: Record<string, unknown>) => Promise<unknown> };
    return (await worker.executeTool(turn, name, args)) as Record<string, unknown>;
  }

  function turnFor(userId: string, key: string): unknown {
    const conv = runtime.store.createConversation({ tenantId, userId, channel: "pwa", title: `Control ${key}` });
    return runtime.store.createTurn({ conversationId: conv.id, userId, tenantId, channel: "pwa", idempotencyKey: key }).turn;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-auto-chat-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("lists automations via tool", async () => {
    const automation = createAutomation(runtime.store, {
      tenantId,
      userId: ownerId,
      data: { name: "Listed automation", triggerType: "manual", recipe: { prompt: "Сводка" } },
    });
    const result = await executeTool(turnFor(ownerId, "g5-11-list"), "automation_list", {});
    assert.equal(result.ok, true);
    const list = result.automations as Array<{ id: string; name: string; triggerType: string; enabled: boolean }>;
    const found = list.find((item) => item.id === String(automation.id));
    assert.ok(found);
    assert.equal(found?.name, "Listed automation");
    assert.equal(found?.triggerType, "manual");
    assert.equal(found?.enabled, true);
  });

  it("updates cron and recomputes next run", async () => {
    const automation = createAutomation(runtime.store, {
      tenantId,
      userId: ownerId,
      data: { name: "Cron automation", triggerType: "schedule", trigger: { cron: "0 9 * * *" }, timezone: "UTC", recipe: { prompt: "Сводка" } },
    });
    const before = runtime.store.getAutomation(String(automation.id), tenantId);
    const result = await executeTool(turnFor(ownerId, "g5-11-update"), "automation_update", {
      id: String(automation.id),
      cron: "*/5 * * * *",
      timezone: "UTC",
      name: "Cron updated",
      prompt: "Новый prompt",
    });
    assert.equal(result.ok, true);
    const updated = runtime.store.getAutomation(String(automation.id), tenantId);
    assert.equal(updated?.name, "Cron updated");
    const trigger = JSON.parse(String(updated?.trigger_json ?? "{}")) as { cron?: string };
    assert.equal(trigger.cron, "*/5 * * * *");
    const recipe = JSON.parse(String(updated?.recipe_json ?? "{}")) as { prompt?: string };
    assert.equal(recipe.prompt, "Новый prompt");
    assert.notEqual(updated?.next_run_at, before?.next_run_at);
    assert.ok(Number.isFinite(Date.parse(String(updated?.next_run_at))));
    assert.equal(new Date(String(updated?.next_run_at)).getUTCMinutes() % 5, 0);
    const audits = runtime.store.listAudit({ tenantId, action: "automation.updated", limit: 20 });
    assert.ok(audits.some((row) => row.targetId === String(automation.id)));
  });

  it("pauses and resumes automation", async () => {
    const automation = createAutomation(runtime.store, {
      tenantId,
      userId: ownerId,
      data: { name: "Toggle automation", triggerType: "manual", recipe: { prompt: "Сводка" } },
    });
    const paused = await executeTool(turnFor(ownerId, "g5-11-pause"), "automation_set_enabled", { id: String(automation.id), enabled: false });
    assert.equal(paused.ok, true);
    assert.equal(Number(runtime.store.getAutomation(String(automation.id), tenantId)?.enabled), 0);
    const resumed = await executeTool(turnFor(ownerId, "g5-11-resume"), "automation_set_enabled", { id: String(automation.id), enabled: true });
    assert.equal(resumed.ok, true);
    assert.equal(Number(runtime.store.getAutomation(String(automation.id), tenantId)?.enabled), 1);
  });

  it("hides another tenant's automation", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-auto-chat", telegramId: "777500090", displayName: "Other", role: "owner" });
    const foreign = createAutomation(runtime.store, {
      tenantId: "tenant-other-auto-chat",
      userId: other.id,
      data: { name: "Foreign secret automation", triggerType: "manual", recipe: { prompt: "Секрет" } },
    });
    const turn = turnFor(ownerId, "g5-11-foreign");
    const updated = await executeTool(turn, "automation_update", { id: String(foreign.id), name: "hack" });
    assert.equal(updated.ok, false);
    assert.equal(updated.error, "automation_not_found");
    const enabled = await executeTool(turn, "automation_set_enabled", { id: String(foreign.id), enabled: false });
    assert.equal(enabled.ok, false);
    assert.equal(enabled.error, "automation_not_found");
    const runs = await executeTool(turn, "automation_runs", { id: String(foreign.id) });
    assert.equal(runs.ok, false);
    assert.equal(runs.error, "automation_not_found");
    const list = await executeTool(turn, "automation_list", {});
    const ids = (list.automations as Array<{ id: string }>).map((item) => item.id);
    assert.equal(ids.includes(String(foreign.id)), false);
  });

  it("requires automation.manage capability", async () => {
    const employee = runtime.store.createUser({ tenantId, telegramId: "777500089", displayName: "Employee", role: "employee" });
    const turn = turnFor(employee.id, "g5-11-employee");
    const list = await executeTool(turn, "automation_list", {});
    assert.equal(list.ok, false);
    assert.equal(list.error, "capability_denied");
    const update = await executeTool(turn, "automation_update", { id: "missing", cron: "0 9 * * *" });
    assert.equal(update.ok, false);
    assert.equal(update.error, "capability_denied");
  });
});
