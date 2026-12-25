import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { parseGuardianReviewJson } from "./app/guardian/llm.js";
import { evaluateHooksWithPlugins } from "./app/hooks/service.js";
import { installLocalPlugin } from "./app/plugins/service.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 77);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";
let ownerId = "";
const originalDeepseekKey = process.env.DEEPSEEK_API_KEY;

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
  delete process.env.DEEPSEEK_API_KEY;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-final-"));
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
  delete process.env.GRISH_AI_HOME;
  delete process.env.GRIHA_MEMORY_LLM;
  delete process.env.GRIHA_GUARDIAN_LLM;
  if (originalDeepseekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = originalDeepseekKey;
  store?.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("final gaps: LLM wiring and remote executor dispatch", () => {
  it("parses strict guardian JSON and falls back safely when LLM output is not JSON", async () => {
    const parsed = parseGuardianReviewJson("```json\n{\"approve\":true,\"confidence\":0.95,\"reason\":\"safe\"}\n```");
    assert.equal(parsed.approve, true);
    assert.equal(parsed.confidence, 0.95);
    assert.throws(() => parseGuardianReviewJson("Mock-ответ: not json"));
    process.env.GRIHA_GUARDIAN_LLM = "1";
    const approval = store.createApproval({
      tenantId: store.getUser(ownerId)!.tenantId,
      userId: ownerId,
      toolName: "task_create",
      actionHash: "hash-1",
      risk: "low",
      argsRedacted: { title: "safe" },
    });
    const res = await authed(`/api/app/permissions/approvals/${approval.id}/guardian`, { method: "POST", body: JSON.stringify({ mode: "enforce" }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { guardian: { decision: string; reason: string } };
    assert.equal(body.guardian.decision, "escalate");
    assert.match(body.guardian.reason, /reviewer_error|risk_not_eligible/);
  });

  it("uses LLM episodic extraction path and falls back to heuristic on invalid JSON", async () => {
    process.env.GRIHA_MEMORY_LLM = "1";
    const tenantId = store.getUser(ownerId)!.tenantId;
    const conv = store.createConversation({ tenantId, userId: ownerId, channel: "pwa", title: "llm memory fallback" });
    store.appendMessage({ conversationId: conv.id, authorId: ownerId, role: "user", content: "Запомни: я предпочитаю зелёный чай." });
    const res = await authed("/api/app/memory/episodic/extract", { method: "POST", body: JSON.stringify({ conversationId: conv.id, mode: "llm" }) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { mode: string; created: number };
    assert.equal(body.mode, "heuristic");
    assert.ok(body.created >= 1);
    const audits = store.listAudit({ tenantId, limit: 20 });
    assert.ok(audits.some((entry) => entry.action === "memory.episodic.llm_fallback"));
  });

  it("runs installed plugin PreToolUse hooks through the unified hook evaluator", async () => {
    const pluginDir = path.join(home, "guard-plugin");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "manifest.json"), JSON.stringify({ name: "guard-plugin", version: "1.0.0", entry: "index.mjs", capabilities: ["hooks"], hooks: ["PreToolUse"] }));
    fs.writeFileSync(path.join(pluginDir, "index.mjs"), "export default { hooks: { PreToolUse(payload) { return { decision: payload.toolName === 'host_exec' ? 'deny' : 'allow', reason: 'plugin blocked host_exec' }; } } };\n");
    const user = store.getUser(ownerId)!;
    installLocalPlugin(store, { tenantId: user.tenantId, userId: user.id, sourcePath: pluginDir });
    const evaluation = await evaluateHooksWithPlugins(store, { tenantId: user.tenantId, event: "PreToolUse", payload: { toolName: "host_exec" } });
    assert.equal(evaluation.decision, "deny");
    assert.ok(evaluation.reasons.includes("plugin blocked host_exec"));
  });

  it("dispatches, claims and completes remote executor jobs with bearer auth", async () => {
    const registered = await authed("/api/app/acp/remote-executors", {
      method: "POST",
      body: JSON.stringify({ name: "vps-worker", endpoint: "https://worker.example", capabilities: { os: "linux" } }),
    });
    assert.equal(registered.status, 201);
    const regBody = (await registered.json()) as { executor: { id: string; token: string } };
    assert.ok(regBody.executor.token.startsWith("rxt_"));
    const executorId = regBody.executor.id;
    const queued = await authed(`/api/app/acp/remote-executors/${executorId}/jobs`, {
      method: "POST",
      body: JSON.stringify({ command: "echo", args: ["hello"], timeoutMs: 5000 }),
    });
    assert.equal(queued.status, 201);
    const jobId = ((await queued.json()) as { job: { id: string } }).job.id;
    const noAuth = await app.request("/api/app/acp/executor/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(noAuth.status, 401);
    const wrongAuth = await app.request("/api/app/acp/executor/claim", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token-1234567890" }, body: "{}" });
    assert.equal(wrongAuth.status, 401);
    const claimed = await app.request("/api/app/acp/executor/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${regBody.executor.token}` },
      body: "{}",
    });
    assert.equal(claimed.status, 200);
    const claimBody = (await claimed.json()) as { job: { id: string; command: string; args: string[]; leaseToken?: string } };
    assert.equal(claimBody.job.id, jobId);
    assert.equal(claimBody.job.command, "echo");
    assert.deepEqual(claimBody.job.args, ["hello"]);
    assert.ok(claimBody.job.leaseToken);
    const secondClaim = await app.request("/api/app/acp/executor/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${regBody.executor.token}` },
      body: "{}",
    });
    assert.equal(((await secondClaim.json()) as { job: unknown }).job, null);
    const result = await app.request(`/api/app/acp/executor/jobs/${jobId}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${regBody.executor.token}` },
      body: JSON.stringify({ status: "completed", result: { stdout: "hello\n" }, leaseToken: claimBody.job.leaseToken }),
    });
    assert.equal(result.status, 200);
    assert.equal(((await result.json()) as { job: { status: string } }).job.status, "completed");
    const listed = await authed(`/api/app/acp/remote-executors/${executorId}/jobs`);
    assert.equal(listed.status, 200);
    assert.equal(((await listed.json()) as { jobs: Array<{ status: string }> }).jobs[0]!.status, "completed");
  });

  it("persists conversation-scoped approval grants and rejects non-scoped approvals", async () => {
    const tenantId = store.getUser(ownerId)!.tenantId;
    const approval = store.createApproval({
      tenantId,
      userId: ownerId,
      conversationId: "conv-scope-test",
      toolName: "host_exec",
      actionHash: "hash-scope-1",
      risk: "high",
    });
    const decision = await authed(`/api/app/approvals/${approval.id}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: "approve", scope: "conversation" }),
    });
    assert.equal(decision.status, 200);
    const body = (await decision.json()) as { approval: { status: string; scope?: string } };
    assert.equal(body.approval.status, "approved");
    assert.equal(body.approval.scope, "once");
    assert.equal(store.hasApprovalGrant({ tenantId, userId: ownerId, scopeType: "conversation", scopeId: "conv-scope-test", toolName: "host_exec", actionHash: "hash-scope-1" }), true);
    const rejected = store.createApproval({ tenantId, userId: ownerId, conversationId: "conv-scope-test", toolName: "host_exec", actionHash: "hash-scope-2", risk: "high" });
    const reject = await authed(`/api/app/approvals/${rejected.id}/decide`, { method: "POST", body: JSON.stringify({ decision: "reject", scope: "conversation" }) });
    assert.equal(reject.status, 200);
    assert.equal(store.hasApprovalGrant({ tenantId, userId: ownerId, scopeType: "conversation", scopeId: "conv-scope-test", toolName: "host_exec", actionHash: "hash-scope-2" }), false);
  });
});
