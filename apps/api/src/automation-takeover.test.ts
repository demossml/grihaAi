import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { createAutomation } from "./app/automations/service.js";

const OWNER = "777500014";
const MASTER = Buffer.alloc(32, 64);

describe("G5-12 automation takeover", () => {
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

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-takeover-"));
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

  it("cancels a queued run and suppresses delivery", async () => {
    const source = makeConversation("Takeover source");
    const target = makeConversation("Takeover target");
    const automation = createAutomation(runtime.store, {
      tenantId,
      userId: ownerId,
      data: { name: "Takeover", triggerType: "manual", conversationId: source, recipe: { prompt: "Сводка", delivery: { to: [{ type: "conversation", id: target }], notify: "always" } } },
    });
    const triggered = await api(`/api/app/automations/${encodeURIComponent(String(automation.id))}/trigger`, { method: "POST", body: "{}" });
    assert.equal(triggered.status, 202);
    const runId = ((await triggered.json()) as { run: { id: string } }).run.id;
    const cancelled = await api(`/api/app/automations/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: "{}" });
    assert.equal(cancelled.status, 200);
    const body = (await cancelled.json()) as { ok: boolean; run: { status: string } };
    assert.equal(body.ok, true);
    assert.equal(body.run.status, "cancelled");
    assert.equal(await runtime.worker.tick(), true);
    assert.equal(runtime.store.listMessages(target, { limit: 20 }).length, 0);
    assert.equal(String(runtime.store.getAutomationRun(runId, tenantId)?.status), "cancelled");
    const audits = runtime.store.listAudit({ tenantId, action: "automation.run.cancelled", limit: 20 });
    assert.ok(audits.some((row) => row.targetId === runId));
  });

  it("returns 409 when run already delivered", async () => {
    const automation = createAutomation(runtime.store, {
      tenantId,
      userId: ownerId,
      data: { name: "Delivered run", triggerType: "manual", recipe: { prompt: "Сводка" } },
    });
    const run = runtime.store.createAutomationRun({ automationId: String(automation.id), tenantId, triggerSource: "manual", input: {}, status: "delivered" });
    const res = await api(`/api/app/automations/runs/${encodeURIComponent(String(run.id))}/cancel`, { method: "POST", body: "{}" });
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { error?: string }).error, "automation_run_conflict");
  });

  it("is idempotent for cancelled run", async () => {
    const automation = createAutomation(runtime.store, {
      tenantId,
      userId: ownerId,
      data: { name: "Cancelled twice", triggerType: "manual", recipe: { prompt: "Сводка" } },
    });
    const run = runtime.store.createAutomationRun({ automationId: String(automation.id), tenantId, triggerSource: "manual", input: {}, status: "cancelled" });
    const first = await api(`/api/app/automations/runs/${encodeURIComponent(String(run.id))}/cancel`, { method: "POST", body: "{}" });
    const second = await api(`/api/app/automations/runs/${encodeURIComponent(String(run.id))}/cancel`, { method: "POST", body: "{}" });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(((await second.json()) as { run: { status: string } }).run.status, "cancelled");
  });

  it("is tenant-scoped", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-takeover", telegramId: "777500088", displayName: "Other", role: "owner" });
    const foreign = createAutomation(runtime.store, {
      tenantId: "tenant-other-takeover",
      userId: other.id,
      data: { name: "Foreign takeover", triggerType: "manual", recipe: { prompt: "Секрет" } },
    });
    const foreignRun = runtime.store.createAutomationRun({ automationId: String(foreign.id), tenantId: "tenant-other-takeover", triggerSource: "manual", input: {}, status: "queued" });
    const res = await api(`/api/app/automations/runs/${encodeURIComponent(String(foreignRun.id))}/cancel`, { method: "POST", body: "{}" });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { error?: string }).error, "automation_run_not_found");
  });
});
