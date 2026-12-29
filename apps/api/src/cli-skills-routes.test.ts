import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, AppSecretVault, type SecretaryStore } from "@griha/secretary-data";
import { createSkillRoutes } from "./routes/app/skills.js";
import { CliSkillManager } from "./app/cli-skills/manager.js";
import { actionHash, type User } from "@griha/secretary-core";

let dir = "";
let store: SecretaryStore;
let owner: User;
let manager: CliSkillManager;
let member: User;
let app: Hono;
let server: http.Server;
let mockBaseUrl = "";
const counters: Record<string, number> = {};
const orders = new Map<string, string>();

function jsonResponse(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

let prevSandboxMode: string | undefined;
let prevAllowHost: string | undefined;

before(async () => {
  // CLI-03: tests run skills without a real sandbox backend; opt in explicitly.
  prevSandboxMode = process.env.GRIHA_SKILL_SANDBOX;
  prevAllowHost = process.env.GRIHA_SANDBOX_ALLOW_HOST;
  process.env.GRIHA_SKILL_SANDBOX = "shadow";
  process.env.GRIHA_SANDBOX_ALLOW_HOST = "1"; // V4-05/D15: shadow→host только с явным opt-in
  const reqHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      if (req.headers.authorization !== "Bearer example-token") return jsonResponse(res, 401, { error: "unauthorized" });
      if (url.pathname === "/items") {
        counters.items = (counters.items ?? 0) + 1;
        return jsonResponse(res, 200, { items: [{ id: "p1" }] });
      }
      if (url.pathname === "/orders" && req.method === "POST") {
        counters.create_order = (counters.create_order ?? 0) + 1;
        const parsed = JSON.parse(bodyText || "{}") as { idempotency_key?: string };
        const key = String(parsed.idempotency_key ?? "");
        if (orders.has(key)) return jsonResponse(res, 200, { id: orders.get(key) });
        const id = `ord_${orders.size + 1}`;
        orders.set(key, id);
        return jsonResponse(res, 201, { id });
      }
      const cancel = /^\/orders\/([^/]+)\/cancel$/.exec(url.pathname);
      if (cancel && req.method === "POST") {
        counters.cancel_order = (counters.cancel_order ?? 0) + 1;
        return jsonResponse(res, 200, { ok: true, cancelled: cancel[1] });
      }
      return jsonResponse(res, 404, { error: "not_found" });
    });
  };
  server = http.createServer(reqHandler);
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock server address unavailable");
  mockBaseUrl = `http://127.0.0.1:${address.port}`;

  dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-cli-skill-routes-"));
  store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
  owner = store.ensureOwner("777001021", "Owner");
  member = store.createUser({ tenantId: owner.tenantId, telegramId: "777001022", displayName: "Member", role: "member" });
  const vault = new AppSecretVault(store, Buffer.alloc(32, 9));
  vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "API_EXAMPLE_TOKEN", value: "example-token", host: "api.example.com" });
  manager = new CliSkillManager(store, vault, {
    root: path.join(dir, "cli-skills"),
    artifactsRoot: path.join(dir, "artifacts", "skills"),
    testMode: true,
    testBaseUrl: mockBaseUrl,
  });
  app = new Hono();
  app.use("*", async (c, next) => {
    c.set("appUser", owner);
    await next();
  });
  app.route("/api/app/skills", createSkillRoutes(store, {
    secretVault: vault,
    cliSkillManager: manager,
    workspaceSkillsRoot: path.join(dir, "workspace-skills"),
    now: () => new Date("2026-12-28T12:00:00.000Z"),
  }));
});

after(async () => {
  if (prevSandboxMode === undefined) delete process.env.GRIHA_SKILL_SANDBOX;
  else process.env.GRIHA_SKILL_SANDBOX = prevSandboxMode;
  if (prevAllowHost === undefined) delete process.env.GRIHA_SANDBOX_ALLOW_HOST;
  else process.env.GRIHA_SANDBOX_ALLOW_HOST = prevAllowHost;
  store.close();
  const closed = Promise.withResolvers<void>();
  server.close((error) => (error ? closed.reject(error) : closed.resolve()));
  await closed.promise;
  fs.rmSync(dir, { recursive: true, force: true });
});

async function jsonRequest(pathname: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request(pathname, {
    ...init,
    headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

const operations = [
  { id: "get_items", method: "GET", path: "/items", input_schema: { type: "object" }, output_schema: { type: "object", properties: { items: { type: "array" } }, required: ["items"] } },
  {
    id: "create_order",
    method: "POST",
    path: "/orders",
    input_schema: { type: "object", properties: { idempotency_key: { type: "string" } }, required: ["idempotency_key"] },
    output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    revert_ref: "cancel_order",
  },
  { id: "cancel_order", method: "POST", path: "/orders/{id}/cancel", input_schema: { type: "object", properties: { id: { type: "string" }, idempotency_key: { type: "string" } }, required: ["id"] }, output_schema: {} },
];

describe("CLI skill HTTP routes", () => {
  it("supports draft/test/activate/list/show/run/code/approve/reject/rollback/prune/delete", async () => {
    const draft = await jsonRequest("/api/app/skills/cli-skills/draft", {
      method: "POST",
      body: JSON.stringify({ name: "route-api", displayName: "Route API", baseUrl: "https://api.example.com", secretRef: "secret:API_EXAMPLE_TOKEN", operations }),
    });
    assert.equal(draft.status, 201);
    assert.equal(draft.body.ok, true);
    assert.equal(draft.body.status, "draft");

    const beforeTest = await jsonRequest("/api/app/skills/cli-skills/route-api/run", { method: "POST", body: JSON.stringify({ operation: "get_items" }) });
    assert.equal(beforeTest.status, 404);
    const tested = await jsonRequest("/api/app/skills/cli-skills/route-api/test", { method: "POST", body: JSON.stringify({}) });
    assert.equal(tested.status, 200);
    assert.equal(tested.body.ok, true);
    const activated = await jsonRequest("/api/app/skills/cli-skills/route-api/activate", { method: "POST", body: JSON.stringify({}) });
    assert.equal(activated.status, 200);
    assert.equal(activated.body.ok, true);

    const list = await jsonRequest("/api/app/skills/cli-skills");
    assert.equal(list.status, 200);
    assert.equal((list.body.skills as unknown[]).length, 1);
    const show = await jsonRequest("/api/app/skills/cli-skills/route-api");
    assert.equal(show.status, 200);
    assert.ok(JSON.stringify(show.body).includes("input_schema"));
    const versions = await jsonRequest("/api/app/skills/cli-skills/route-api/versions");
    assert.equal(versions.status, 200);

    const run = await jsonRequest("/api/app/skills/cli-skills/route-api/run", { method: "POST", body: JSON.stringify({ operation: "get_items" }) });
    assert.equal(run.status, 200);
    assert.equal(run.body.ok, true);
    assert.equal(counters.items, 1);

    const code = await jsonRequest("/api/app/skills/cli-skills/code/run", {
      method: "POST",
      body: JSON.stringify({ code: `async () => { const a = await skills["route-api"].get_items({}); const b = await skills["route-api"].get_items({}); return a.body.items.length + b.body.items.length; }` }),
    });
    assert.equal(code.status, 200);
    assert.equal(code.body.ok, true);
    assert.equal(code.body.result, 2);
    assert.equal(counters.items, 3);

    const writeRun = await jsonRequest("/api/app/skills/cli-skills/route-api/run", {
      method: "POST",
      body: JSON.stringify({ operation: "create_order", params: { idempotency_key: "route-idem-1" } }),
    });
    assert.equal(writeRun.status, 200);
    assert.equal(writeRun.body.status, "paused");
    const executionId = String(writeRun.body.executionId);
    const detail = await jsonRequest(`/api/app/skills/cli-skills/executions/${executionId}`);
    assert.equal(detail.status, 200);
    assert.equal((detail.body.execution as { status: string }).status, "paused");
    const approved = await jsonRequest(`/api/app/skills/cli-skills/executions/${executionId}/approve`, { method: "POST", body: "{}" });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.ok, true);
    assert.equal(counters.create_order, 1);
    const rolledBack = await jsonRequest(`/api/app/skills/cli-skills/executions/${executionId}/rollback`, { method: "POST", body: "{}" });
    assert.equal(rolledBack.status, 200);
    assert.equal(rolledBack.body.ok, true);
    assert.equal(counters.cancel_order, 1);

    const writeRun2 = await jsonRequest("/api/app/skills/cli-skills/route-api/run", {
      method: "POST",
      body: JSON.stringify({ operation: "create_order", params: { idempotency_key: "route-idem-2" } }),
    });
    assert.equal(writeRun2.body.status, "paused");
    const rejected = await jsonRequest(`/api/app/skills/cli-skills/executions/${String(writeRun2.body.executionId)}/reject`, { method: "POST", body: JSON.stringify({ reason: "not now" }) });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.status, "rejected");
    assert.equal(counters.create_order, 1);

    const executions = await jsonRequest("/api/app/skills/cli-skills/executions?skillName=route-api");
    assert.equal(executions.status, 200);
    assert.ok((executions.body.executions as unknown[]).length >= 2);

    const snippets = await jsonRequest("/api/app/skills/cli-skills/snippets", {
      method: "POST",
      body: JSON.stringify({ name: "two-items", code: `async () => (await skills["route-api"].get_items({})).body.items.length` }),
    });
    assert.equal(snippets.status, 201);
    const snippetList = await jsonRequest("/api/app/skills/cli-skills/snippets");
    assert.equal(snippetList.status, 200);
    assert.equal((snippetList.body.snippets as unknown[]).length, 1);
    const snippetRun = await jsonRequest("/api/app/skills/cli-skills/snippets/two-items/run", { method: "POST", body: "{}" });
    assert.equal(snippetRun.status, 200);
    assert.equal(snippetRun.body.result, 1);

    const pruned = await jsonRequest("/api/app/skills/cli-skills/prune", { method: "POST", body: JSON.stringify({ keepSuperseded: 2 }) });
    assert.equal(pruned.status, 200);
    assert.equal(pruned.body.ok, true);

    const deleted = await jsonRequest("/api/app/skills/cli-skills/route-api", { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.deleted, true);
    const missing = await jsonRequest("/api/app/skills/cli-skills/route-api");
    assert.equal(missing.status, 404);
  });

  it("activate rejects an unknown approvalId", async () => {
    const draft = await jsonRequest("/api/app/skills/cli-skills/draft", {
      method: "POST",
      body: JSON.stringify({ name: "approval-gate", displayName: "Approval Gate", baseUrl: "https://api.example.com", secretRef: "secret:API_EXAMPLE_TOKEN", operations }),
    });
    assert.equal(draft.status, 201);
    assert.equal((await jsonRequest("/api/app/skills/cli-skills/approval-gate/test", { method: "POST", body: "{}" })).body.ok, true);
    const rejected = await jsonRequest("/api/app/skills/cli-skills/approval-gate/activate", { method: "POST", body: JSON.stringify({ approvalId: "apr_does_not_exist" }) });
    assert.equal(rejected.status, 404);
    assert.equal(rejected.body.ok, false);
    assert.equal(rejected.body.error, "approval-not-found");
    const plain = await jsonRequest("/api/app/skills/cli-skills/approval-gate/activate", { method: "POST", body: "{}" });
    assert.equal(plain.status, 200);
    assert.equal(plain.body.ok, true);
  });

  it("valid activation approval is verified and consumed once", async () => {
    const draft = await jsonRequest("/api/app/skills/cli-skills/draft", {
      method: "POST",
      body: JSON.stringify({ name: "approval-valid-gate", displayName: "Approval Valid Gate", baseUrl: "https://api.example.com", secretRef: "secret:API_EXAMPLE_TOKEN", operations }),
    });
    assert.equal(draft.status, 201);
    const version = String(draft.body.version);
    assert.equal((await jsonRequest("/api/app/skills/cli-skills/approval-valid-gate/test", { method: "POST", body: "{}" })).body.ok, true);
    const approval = store.createApproval({
      tenantId: owner.tenantId,
      userId: owner.id,
      toolName: "skill_activate",
      actionHash: actionHash({ scope: "skill_route", tool: "skill_activate", payload: { skillName: "approval-valid-gate", version } }),
      risk: "high",
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    store.decideApproval(approval.id, owner.tenantId, owner.id, "approve", undefined, owner.id);
    const activated = await jsonRequest("/api/app/skills/cli-skills/approval-valid-gate/activate", { method: "POST", body: JSON.stringify({ approvalId: approval.id }) });
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    assert.equal(activated.body.ok, true);
    assert.equal(store.getApproval(approval.id)?.status, "consumed");
    const reused = await jsonRequest("/api/app/skills/cli-skills/approval-valid-gate/activate", { method: "POST", body: JSON.stringify({ approvalId: approval.id }) });
    assert.equal(reused.status, 404);
    assert.equal(reused.body.ok, false);
    assert.equal(reused.body.error, "approval-not-found");
  });

  it("model-driven activate cannot approve a write skill", async () => {
    const draft = await jsonRequest("/api/app/skills/cli-skills/draft", {
      method: "POST",
      body: JSON.stringify({ name: "approval-model-gate", displayName: "Approval Model Gate", baseUrl: "https://api.example.com", secretRef: "secret:API_EXAMPLE_TOKEN", operations }),
    });
    assert.equal(draft.status, 201);
    assert.equal((await jsonRequest("/api/app/skills/cli-skills/approval-model-gate/test", { method: "POST", body: "{}" })).body.ok, true);
    const denied = manager.activate(owner.tenantId, member.id, "approval-model-gate", undefined, { userRole: "member" });
    assert.equal(denied.ok, false);
    assert.equal(denied.error, "approval-required");
    const bogus = manager.activate(owner.tenantId, member.id, "approval-model-gate", undefined, { userRole: "member", approvalId: "apr_does_not_exist" });
    assert.equal(bogus.ok, false);
    assert.equal(bogus.error, "approval-not-found");
  });

  it("accepts OpenAPI/MCP draft sources and cancels paused executions on delete", async () => {
    const openApiDraft = await jsonRequest("/api/app/skills/cli-skills/draft", {
      method: "POST",
      body: JSON.stringify({
        source: "openapi",
        secretRef: "secret:API_EXAMPLE_TOKEN",
        spec: {
          openapi: "3.0.0",
          info: { title: "OpenAPI Route", version: "1" },
          servers: [{ url: "https://api.example.com" }],
          paths: {
            "/items": { get: { operationId: "list_items", responses: { "200": { description: "ok" } } } },
            "/orders": { post: { operationId: "create_order", responses: { "201": { description: "created" } } } },
          },
        },
      }),
    });
    assert.equal(openApiDraft.status, 201);
    assert.equal(openApiDraft.body.ok, true);
    const openApiName = String((openApiDraft.body.skill as { skill_name: string }).skill_name);
    assert.equal((await jsonRequest(`/api/app/skills/cli-skills/${openApiName}/test`, { method: "POST", body: "{}" })).body.ok, true);
    assert.equal((await jsonRequest(`/api/app/skills/cli-skills/${openApiName}/activate`, { method: "POST", body: "{}" })).body.ok, true);
    const openApiRun = await jsonRequest(`/api/app/skills/cli-skills/${openApiName}/run`, { method: "POST", body: JSON.stringify({ operation: "list_items" }) });
    assert.equal(openApiRun.body.ok, true);

    const mcpDraft = await jsonRequest("/api/app/skills/cli-skills/draft", {
      method: "POST",
      body: JSON.stringify({
        source: "mcp",
        baseUrl: "https://api.example.com",
        secretRef: "secret:API_EXAMPLE_TOKEN",
        tools: [{ name: "list_items", description: "List items", inputSchema: { type: "object", properties: {} } }],
      }),
    });
    assert.equal(mcpDraft.status, 201);
    assert.equal(mcpDraft.body.ok, true);

    const writeDraft = await jsonRequest("/api/app/skills/cli-skills/draft", {
      method: "POST",
      body: JSON.stringify({ source: "openapi", secretRef: "secret:API_EXAMPLE_TOKEN", spec: {
        openapi: "3.0.0",
        info: { title: "Pending Delete API", version: "1" },
        servers: [{ url: "https://api.example.com" }],
        paths: { "/orders": { post: { operationId: "create_order", requestBody: { content: { "application/json": { schema: { type: "object", properties: { idempotency_key: { type: "string" } }, required: ["idempotency_key"] } } } }, responses: { "201": { description: "created" } } } } },
      } }),
    });
    assert.equal(writeDraft.body.ok, true);
    const writeName = String((writeDraft.body.skill as { skill_name: string }).skill_name);
    assert.equal((await jsonRequest(`/api/app/skills/cli-skills/${writeName}/test`, { method: "POST", body: "{}" })).body.ok, true);
    assert.equal((await jsonRequest(`/api/app/skills/cli-skills/${writeName}/activate`, { method: "POST", body: "{}" })).body.ok, true);
    const paused = await jsonRequest(`/api/app/skills/cli-skills/${writeName}/run`, { method: "POST", body: JSON.stringify({ operation: "create_order", params: { idempotency_key: "delete-me-1" } }) });
    assert.equal(paused.body.status, "paused");
    const deleted = await jsonRequest(`/api/app/skills/cli-skills/${writeName}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.ok(Array.isArray(deleted.body.cancelled_executions) && (deleted.body.cancelled_executions as string[]).length === 1);
    const details = await jsonRequest(`/api/app/skills/cli-skills/executions/${String(paused.body.executionId)}`);
    assert.equal((details.body.execution as { errorCode?: string }).errorCode, "skill_deleted");
  });
});
