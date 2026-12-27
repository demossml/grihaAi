import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, AppSecretVault, type SecretaryStore } from "@griha/secretary-data";
import type { HttpRequestInput, HttpToolClient, HttpToolRequestOptions } from "@griha/http-client";
import { createSkillRoutes, skillRouteActionHash } from "./routes/app/skills.js";
import type { User } from "@griha/secretary-core";

let dir = "";
let store: SecretaryStore;
let owner: User;
let app: Hono;
const requests: HttpRequestInput[] = [];

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-api-skill-"));
  store = openSecretaryStore(path.join(dir, "secretary.sqlite"), () => new Date("2026-12-27T12:00:00.000Z"));
  owner = store.ensureOwner("777000120", "Owner");
  const vault = new AppSecretVault(store, Buffer.alloc(32, 8));
  vault.save({ tenantId: owner.tenantId, userId: owner.id, name: "API_EXAMPLE_TOKEN", value: "example-token", host: "api.example.com" });
  const fakeClient = {
    request: async (input: HttpRequestInput, opts?: HttpToolRequestOptions) => {
      requests.push(input);
      let resolved: string | null | undefined;
      if (input.auth) {
        resolved = await opts?.secretResolver?.(input.auth.secretRef, { targetHost: new URL(input.url).hostname });
      }
      const status = input.method === "POST" ? 201 : 200;
      return {
        ok: true,
        url: input.url,
        status,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [{ id: "p1" }], created: status === 201, authOk: resolved === "example-token" }),
        bodyEncoding: "text" as const,
        truncated: false,
        bytes: 80,
        durationMs: 7,
        redirects: [],
      };
    },
  } as unknown as HttpToolClient;
  app = new Hono();
  app.use("*", async (c, next) => {
    c.set("appUser", owner);
    await next();
  });
  app.route("/api/app/skills", createSkillRoutes(store, {
    secretVault: vault,
    httpClient: fakeClient,
    workspaceSkillsRoot: path.join(dir, "workspace-skills"),
    now: () => new Date("2026-12-27T12:00:00.000Z"),
  }));
});

after(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function jsonRequest(pathname: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request(pathname, {
    ...init,
    headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

describe("API skills routes", () => {
  it("captures a read-only API scenario, drafts, applies and runs it as one operation", async () => {
    store.saveApiSkillCapture({
      id: "cap-1",
      turnId: "turn-coffee",
      tenantId: owner.tenantId,
      userId: owner.id,
      call: { method: "GET", url: "https://api.example.com/v1/products?store=42", status: 200, responseBody: { items: [{ id: "p1" }] }, responseContentType: "application/json" },
    });
    const draft = await jsonRequest("/api/app/skills/api-skills/draft", {
      method: "POST",
      body: JSON.stringify({ turnId: "turn-coffee", name: "example-api", displayName: "Example API", secretRef: "secret:API_EXAMPLE_TOKEN" }),
    });
    assert.equal(draft.status, 201);
    const proposal = draft.body.proposal as Record<string, unknown>;
    assert.equal(proposal.skillName, "example-api");
    assert.equal(proposal.approvalRequired, false);
    const proposalId = String(proposal.proposalId);
    const manifest = proposal.manifest as { operations: Array<{ id: string; method: string; risk: string }> };
    const getOp = manifest.operations.find((op) => op.method === "GET")!;

    const applied = await jsonRequest(`/api/app/skills/example-api/proposals/${proposalId}/apply`, { method: "POST", body: JSON.stringify({}) });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.ok, true);
    assert.ok(fs.existsSync(path.join(dir, "workspace-skills", "example-api", "tool.yaml")));

    const before = requests.length;
    const run = await jsonRequest(`/api/app/skills/example-api/operations/${getOp.id}/run`, {
      method: "POST",
      body: JSON.stringify({ input: { store: "42" } }),
    });
    assert.equal(run.status, 200);
    assert.equal(run.body.ok, true);
    const result = run.body.result as { ok: boolean; status: number; body: { authOk: boolean } };
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(result.body.authOk, true);
    assert.equal(requests.length, before + 1);
    assert.match(String(requests[requests.length - 1]!.url), /\/v1\/products/);
    assert.equal(requests[requests.length - 1]!.query?.store, "42");

    const details = await jsonRequest("/api/app/skills/example-api/api");
    assert.equal(details.status, 200);
    assert.equal((details.body.active as { version: string }).version, "0.1.0");
    const runs = details.body.runs as Array<Record<string, unknown>>;
    assert.ok(runs.some((row) => row.status === "ok" && row.operation_id === getOp.id));

    store.saveApiSkillCapture({
      id: "cap-update",
      turnId: "turn-coffee-2",
      tenantId: owner.tenantId,
      userId: owner.id,
      call: { method: "GET", url: "https://api.example.com/v1/products/categories", status: 200, responseBody: { items: [] }, responseContentType: "application/json" },
    });
    const updated = await jsonRequest("/api/app/skills/example-api/proposals", { method: "POST", body: JSON.stringify({ turnId: "turn-coffee-2" }) });
    assert.equal(updated.status, 201);
    assert.equal(updated.body.changed, true);
    const updateProposal = updated.body.proposal as { proposalId: string; version: string };
    assert.equal(updateProposal.version, "0.1.1");
    const appliedUpdate = await jsonRequest(`/api/app/skills/example-api/proposals/${updateProposal.proposalId}/apply`, { method: "POST", body: JSON.stringify({}) });
    assert.equal(appliedUpdate.status, 200);
    const afterUpdate = await jsonRequest("/api/app/skills/example-api/api");
    assert.equal((afterUpdate.body.active as { version: string }).version, "0.1.1");
    const rolledBack = await jsonRequest("/api/app/skills/example-api/rollback", { method: "POST", body: JSON.stringify({ version: "0.1.0" }) });
    assert.equal(rolledBack.status, 200);
    const afterRollback = await jsonRequest("/api/app/skills/example-api/api");
    assert.equal((afterRollback.body.active as { version: string }).version, "0.1.0");
  });

  it("requires approval for write operations both on apply and run, and records runs", async () => {
    store.saveApiSkillCapture({
      id: "cap-2",
      turnId: "turn-order",
      tenantId: owner.tenantId,
      userId: owner.id,
      call: { method: "POST", url: "https://api.example.com/v1/orders", status: 201, requestBody: { productId: "p1" }, responseBody: { id: "order-1" }, responseContentType: "application/json" },
    });
    const draft = await jsonRequest("/api/app/skills/api-skills/draft", {
      method: "POST",
      body: JSON.stringify({ turnId: "turn-order", name: "orders-api", displayName: "Orders API", secretRef: "secret:API_EXAMPLE_TOKEN" }),
    });
    assert.equal(draft.status, 201);
    const proposal = draft.body.proposal as Record<string, unknown>;
    assert.equal(proposal.approvalRequired, true);
    const proposalId = String(proposal.proposalId);
    const manifest = proposal.manifest as { operations: Array<{ id: string; method: string; risk: string }> };
    const postOp = manifest.operations.find((op) => op.method === "POST")!;

    const noApproval = await jsonRequest(`/api/app/skills/orders-api/proposals/${proposalId}/apply`, { method: "POST", body: JSON.stringify({}) });
    assert.equal(noApproval.status, 403);
    const approvalReq = await jsonRequest("/api/app/skills/api-skills/approvals", {
      method: "POST",
      body: JSON.stringify({ action: "apply", proposalId }),
    });
    assert.equal(approvalReq.status, 201);
    const approvalId = String((approvalReq.body.approval as { id: string }).id);
    const approved = store.decideApproval(approvalId, owner.tenantId, owner.id, "approve");
    assert.equal(approved?.status, "approved");
    const apply = await jsonRequest(`/api/app/skills/orders-api/proposals/${proposalId}/apply`, { method: "POST", body: JSON.stringify({ approvalId }) });
    assert.equal(apply.status, 200);

    const runDenied = await jsonRequest(`/api/app/skills/orders-api/operations/${postOp.id}/run`, { method: "POST", body: JSON.stringify({ input: { productId: "p1" } }) });
    assert.equal(runDenied.status, 403);
    const runApprovalReq = await jsonRequest("/api/app/skills/api-skills/approvals", {
      method: "POST",
      body: JSON.stringify({ action: "run", skillName: "orders-api", operationId: postOp.id, input: { productId: "p1" } }),
    });
    assert.equal(runApprovalReq.status, 201);
    const runApprovalId = String((runApprovalReq.body.approval as { id: string; actionHash: string; toolName: string }).id);
    const runApprovalRow = runApprovalReq.body.approval as { id: string; actionHash: string; toolName: string };
    assert.equal(runApprovalRow.toolName, "api_skill_run");
    assert.equal(runApprovalRow.actionHash, skillRouteActionHash("api_skill_run", { skillName: "orders-api", version: "0.1.0", operationId: postOp.id, input: { productId: "p1" } }));
    store.decideApproval(runApprovalId, owner.tenantId, owner.id, "approve");
    const run = await jsonRequest(`/api/app/skills/orders-api/operations/${postOp.id}/run`, {
      method: "POST",
      body: JSON.stringify({ approvalId: runApprovalId, input: { productId: "p1" } }),
    });
    assert.equal(run.status, 200);
    assert.equal(run.body.ok, true);
    assert.equal(requests[requests.length - 1]!.method, "POST");
    assert.equal(requests[requests.length - 1]!.url, "https://api.example.com/v1/orders");
    const details = await jsonRequest("/api/app/skills/orders-api/api");
    assert.equal(details.body.active !== null, true);
    const runs = details.body.runs as Array<Record<string, unknown>>;
    assert.ok(runs.some((row) => row.status === "ok" && row.http_status === 201));
  });

  it("rejects unsafe manifest and private host drafts", async () => {
    store.saveApiSkillCapture({
      id: "cap-private",
      turnId: "turn-private",
      tenantId: owner.tenantId,
      userId: owner.id,
      call: { method: "GET", url: "http://127.0.0.1:8080/secret", status: 200, responseBody: {} },
    });
    const draft = await jsonRequest("/api/app/skills/api-skills/draft", {
      method: "POST",
      body: JSON.stringify({ turnId: "turn-private", name: "bad-api" }),
    });
    assert.equal(draft.status, 400);
  });
});
