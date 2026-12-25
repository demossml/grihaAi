import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { reviewApprovalWithGuardian } from "./app/guardian/service.js";
import { resolveLiveTransportConfig, VoiceTurnState } from "./app/voice/live/transport.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 41);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";
let ownerId = "";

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
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-w5-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(login.status, 200);
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  ownerId = ((await login.json()) as { user: { id: string } }).user.id;
});

after(() => {
  store?.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("W5: plugins, permissions/guardian, progress, voice transport", () => {
  it("installs a local plugin and runs its hook in an isolated worker with timeout/container", async () => {
    const pluginDir = path.join(home, "plugin-demo");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "manifest.json"), JSON.stringify({ name: "demo-plugin", version: "1.0.0", entry: "index.mjs", capabilities: ["hooks"], hooks: ["PreToolUse"] }));
    fs.writeFileSync(path.join(pluginDir, "index.mjs"), "export default { hooks: { PreToolUse(payload) { return { decision: payload.toolName === 'host_exec' ? 'deny' : 'allow' }; } } };\n");
    const installed = await authed("/api/app/plugins/install", { method: "POST", body: JSON.stringify({ sourcePath: pluginDir }) });
    assert.equal(installed.status, 201);
    const invoked = await authed("/api/app/plugins/demo-plugin/invoke", { method: "POST", body: JSON.stringify({ hook: "PreToolUse", payload: { toolName: "host_exec" } }) });
    assert.equal(invoked.status, 200);
    const result = (await invoked.json()) as { result: { decision: string } };
    assert.equal(result.result.decision, "deny");
    const disabled = await authed("/api/app/plugins/demo-plugin/disable", { method: "POST", body: "{}" });
    assert.equal(disabled.status, 200);
    const blocked = await authed("/api/app/plugins/demo-plugin/invoke", { method: "POST", body: JSON.stringify({ hook: "PreToolUse", payload: {} }) });
    assert.equal(blocked.status, 400);
  });

  it("creates permission profiles and guardian never auto-approves high risk", async () => {
    const profile = await authed("/api/app/permissions/profiles", { method: "POST", body: JSON.stringify({ name: "smart-default", mode: "smart", maxRiskAuto: "low", rules: { host_exec: "ask" } }) });
    assert.equal(profile.status, 201);
    const listed = await authed("/api/app/permissions/profiles");
    assert.equal(listed.status, 200);
    assert.equal(((await listed.json()) as { profiles: unknown[] }).profiles.length >= 1, true);
    const tenantId = store.getUser(ownerId)!.tenantId;
    const high = await reviewApprovalWithGuardian({ store, tenantId, approval: { id: "ap-high", risk: "high", actionHash: "abc" }, mode: "enforce" });
    assert.equal(high.decision, "escalate");
    const lowShadow = await reviewApprovalWithGuardian({ store, tenantId, approval: { id: "ap-low", risk: "low", actionHash: "abc", toolName: "task_create" }, mode: "shadow" });
    assert.equal(lowShadow.decision, "escalate");
    assert.equal(lowShadow.reason.includes("shadow_would_auto_approve"), true);
    const pendingApproval = store.createApproval({ tenantId, userId: ownerId, toolName: "task_create", actionHash: "abc", risk: "low" });
    const lowEnforce = await reviewApprovalWithGuardian({ store, tenantId, approval: { id: pendingApproval.id, risk: "low", actionHash: "abc", toolName: "task_create" }, mode: "enforce" });
    assert.equal(lowEnforce.decision, "auto_approve");
    assert.equal(store.getApproval(pendingApproval.id)?.status, "approved");
    assert.ok(store.listGuardianReviews(tenantId).length >= 3);
  });

  it("serves progress/usage cockpit summary", async () => {
    const user = store.getUser(ownerId)!;
    store.createTask({ tenantId: user.tenantId, userId: ownerId, title: "Open task" });
    const response = await authed("/api/app/progress");
    assert.equal(response.status, 200);
    const body = (await response.json()) as { progress: { tasks: { open: number }; usage: { calls: number } } };
    assert.ok(body.progress.tasks.open >= 1);
    assert.equal(typeof body.progress.usage.calls, "number");
  });

  it("exposes WS voice transport capabilities and tracks turn detection state", async () => {
    const capabilities = await authed("/api/app/voice-live/capabilities");
    assert.equal(capabilities.status, 200);
    const body = (await capabilities.json()) as { transport: { transport: string; turnDetection: { silenceMs: number } } };
    assert.equal(body.transport.transport, "ws");
    const config = resolveLiveTransportConfig({});
    const state = new VoiceTurnState({ turnDetection: { ...config.turnDetection, silenceMs: 100, minSpeechMs: 50 } });
    state.onSpeechFrame(1000);
    state.onSpeechFrame(1100);
    const ended = state.onSilenceFrame(1250);
    assert.equal(ended.turnEnded, true);
    state.onInterrupt();
    assert.equal(state.metrics().interruptions, 1);
  });
});
