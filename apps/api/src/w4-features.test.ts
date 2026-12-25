import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 31);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Cookie: cookie,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
    },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w4-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

after(() => {
  store?.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W4: hooks, automations, goals", () => {
  it("creates/pre-evaluates/deletes lifecycle hooks", async () => {
    const created = await authed("/api/app/hooks", {
      method: "POST",
      body: JSON.stringify({ name: "deny host", event: "PreToolUse", matcher: "^host_", handler: { type: "builtin", action: "deny", reason: "host tools disabled" } }),
    });
    assert.equal(created.status, 201);
    const hookId = ((await created.json()) as { hook: { id: string } }).hook.id;
    const evaluated = await authed("/api/app/hooks/evaluate", { method: "POST", body: JSON.stringify({ event: "PreToolUse", payload: { toolName: "host_exec" } }) });
    assert.equal(evaluated.status, 200);
    const body = (await evaluated.json()) as { evaluation: { decision: string; reasons: string[] } };
    assert.equal(body.evaluation.decision, "deny");
    assert.equal(body.evaluation.reasons.includes("host tools disabled"), true);
    const benign = await authed("/api/app/hooks/evaluate", { method: "POST", body: JSON.stringify({ event: "PreToolUse", payload: { toolName: "task_list" } }) });
    assert.equal(((await benign.json()) as { evaluation: { decision: string } }).evaluation.decision, "allow");
    const deleted = await authed(`/api/app/hooks/${hookId}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
  });

  it("creates, triggers and verifies HMAC webhook automations", async () => {
    const created = await authed("/api/app/automations", {
      method: "POST",
      body: JSON.stringify({
        name: "daily digest",
        triggerType: "schedule",
        trigger: { cron: "*/5 * * * *" },
        timezone: "UTC",
        mode: "concurrent",
        recipe: { prompt: "Сделай сводку", operationMode: "act" },
      }),
    });
    assert.equal(created.status, 201);
    const automation = (await created.json()) as { automation: { id: string; next_run_at?: string } };
    assert.ok(automation.automation.id);
    assert.ok(automation.automation.next_run_at);
    const keyRes = await authed(`/api/app/automations/${automation.automation.id}/webhook-keys`, { method: "POST", body: "{}" });
    assert.equal(keyRes.status, 201);
    const secret = ((await keyRes.json()) as { secret: string }).secret;
    const rawBody = JSON.stringify({ event: "ping", value: 1 });
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
    const ingress = await app.request(`/api/app/automations/webhook/${automation.automation.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-griha-timestamp": ts, "x-griha-signature": `sha256=${signature}`, "x-griha-event-id": "evt-1" },
      body: rawBody,
    });
    assert.equal(ingress.status, 202);
    const replay = await app.request(`/api/app/automations/webhook/${automation.automation.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-griha-timestamp": ts, "x-griha-signature": `sha256=${signature}`, "x-griha-event-id": "evt-1" },
      body: rawBody,
    });
    assert.equal(replay.status, 401);
    const manual = await authed(`/api/app/automations/${automation.automation.id}/trigger`, { method: "POST", body: "{}" });
    assert.equal(manual.status, 202);
    const runs = await authed(`/api/app/automations/${automation.automation.id}/runs`);
    assert.equal(runs.status, 200);
    const runBody = (await runs.json()) as { runs: unknown[] };
    assert.ok(runBody.runs.length >= 2);
    const paused = await authed(`/api/app/automations/${automation.automation.id}/pause`, { method: "POST", body: "{}" });
    assert.equal(paused.status, 200);
  });

  it("creates goals, updates steps and completes on all steps done", async () => {
    const created = await authed("/api/app/goals", {
      method: "POST",
      body: JSON.stringify({ title: "Запуск", objective: "Проверить план", steps: [{ title: "Шаг 1" }, { title: "Шаг 2" }] }),
    });
    assert.equal(created.status, 201);
    const goal = (await created.json()) as { goal: { id: string; steps: Array<{ id: string; status: string }> } };
    assert.equal(goal.goal.steps.length, 2);
    const first = await authed(`/api/app/goals/${goal.goal.id}/steps/${goal.goal.steps[0]!.id}`, { method: "POST", body: JSON.stringify({ status: "done", evidence: { result: "ok" } }) });
    assert.equal(first.status, 200);
    assert.equal(((await first.json()) as { goal: { status: string } }).goal.status, "active");
    const second = await authed(`/api/app/goals/${goal.goal.id}/steps/${goal.goal.steps[1]!.id}`, { method: "POST", body: JSON.stringify({ status: "done" }) });
    assert.equal(second.status, 200);
    assert.equal(((await second.json()) as { goal: { status: string } }).goal.status, "completed");
    const paused = await authed(`/api/app/goals/${goal.goal.id}/pause`, { method: "POST", body: "{}" });
    assert.equal(paused.status, 200);
  });
});
