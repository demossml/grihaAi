import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./index.js";
import { AuthStore } from "./auth-store.js";
import { loadEnvironment, initializeEnvironment } from "./environment.js";
import type { ControlPlaneProvider } from "./types.js";

const KEY = "test-admin-key";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-api-"));
  dirs.push(dir);
  return dir;
}

function provider(): ControlPlaneProvider {
  return {
    getControlStatus: async () => ({ environment: "test" }),
    listTurns: async () => [
      { id: "t1", sessionKey: "tg:1", status: "completed", createdAt: "a", updatedAt: "b" },
    ],
    listLearningProposals: async () => [
      { id: "p1", title: "proposal", status: "pending", createdAt: "a" },
    ],
    decideLearningProposal: async () => ({ ok: true }),
    listApprovals: async () => [],
    listBackups: async () => [],
    listEvents: async (since) => [
      {
        seq: since + 1,
        id: "e1",
        type: "turn.enqueued",
        aggregateType: "turn",
        aggregateId: "t1",
        payload: {},
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
  };
}

function headers(key = KEY): Record<string, string> {
  return { "Content-Type": "application/json", "X-API-Key": key };
}

describe("owner panel", () => {
  it("serves the static owner panel", async () => {
    const app = createApp({ apiKey: KEY });
    const res = await app.request("/panel");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Griha Control Panel/);
    assert.match(html, /\/api\/learning\/proposals/);
  });
});

describe("environment identity", () => {
  it("initializes once and stays stable across reloads", () => {
    const dir = tempDir();
    const first = loadEnvironment(dir);
    const second = loadEnvironment(dir);
    assert.equal(first.environmentId, second.environmentId);
    assert.ok(first.environmentId.startsWith("env_"));
    // Concurrent initialization must converge on one winner.
    const third = initializeEnvironment(dir, "renamed");
    assert.equal(third.environmentId, first.environmentId);
  });
});

describe("pairing, scoped tokens and remote streams", () => {
  it("pairs, scopes reads, denies approve without scope, revokes", async () => {
    const dir = tempDir();
    const authStore = new AuthStore({ filePath: path.join(dir, "auth.json") });
    const app = createApp({ apiKey: KEY, authStore, controlProvider: provider() });

    // Admin creates a read-only pairing code.
    const created = await app.request("/api/auth/pairing-code", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ scopes: ["read"], mode: "standard" }),
    });
    assert.equal(created.status, 200);
    const pairing = (await created.json()) as { code: string };
    assert.ok(pairing.code.length > 0);

    // Claim produces a bearer token (one-time).
    const claimed = await app.request("/api/auth/pairing/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pairing.code, device: "test-phone" }),
    });
    assert.equal(claimed.status, 200);
    const claimJson = (await claimed.json()) as { token: string; sessionId: string; scopes: string[] };
    assert.deepEqual(claimJson.scopes, ["read"]);
    const bearer = { Authorization: `Bearer ${claimJson.token}` };

    const replay = await app.request("/api/auth/pairing/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pairing.code }),
    });
    assert.equal(replay.status, 401);

    const status = await app.request("/api/status", { headers: bearer });
    assert.equal(status.status, 200);
    const denied = await app.request("/api/learning/proposals/p1/approve", {
      method: "POST",
      headers: bearer,
    });
    assert.equal(denied.status, 403);

    // Learning scope can approve.
    const approvedPairing = await app.request("/api/auth/pairing-code", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ scopes: ["learning:approve"], mode: "supervised" }),
    });
    assert.equal(approvedPairing.status, 200);
    const approvedCode = (await approvedPairing.json()) as { code: string };
    const approvedClaim = await app.request("/api/auth/pairing/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: approvedCode.code }),
    });
    assert.equal(approvedClaim.status, 200, await approvedClaim.clone().text());
    const approvedToken = ((await approvedClaim.json()) as { token: string }).token;
    const allowed = await app.request("/api/learning/proposals/p1/approve", {
      method: "POST",
      headers: { Authorization: `Bearer ${approvedToken}` },
    });
    assert.equal(allowed.status, 200);

    // Sessions list hides token hashes; revoke invalidates the token.
    const sessionsRes = await app.request("/api/auth/sessions", { headers: headers() });
    const sessions = (await sessionsRes.json()) as { sessions: Array<Record<string, unknown>> };
    assert.equal(sessions.sessions.length, 2);
    assert.equal(sessions.sessions.some((s) => "tokenHash" in s), false);

    const revoke = await app.request(`/api/auth/revoke/${claimJson.sessionId}`, {
      method: "POST",
      headers: headers(),
    });
    assert.equal(revoke.status, 200);
    const afterRevoke = await app.request("/api/status", { headers: bearer });
    assert.equal(afterRevoke.status, 401);
  });

  it("serves environment and event cursor with scoped token", async () => {
    const dir = tempDir();
    const authStore = new AuthStore({ filePath: path.join(dir, "auth.json") });
    const environment = {
      environmentId: "env_test",
      version: "3.0.0",
      capabilities: ["remote"],
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const app = createApp({ apiKey: KEY, authStore, controlProvider: provider(), environment });
    const pairing = await authStore.createPairingCode({ scopes: ["read"] });
    const claim = authStore.claimPairingCode(pairing.code);
    assert.equal(claim.ok, true);
    const bearer = { Authorization: `Bearer ${claim.token}` };

    const envRes = await app.request("/api/environment", { headers: bearer });
    assert.equal(envRes.status, 200);
    assert.equal(((await envRes.json()) as { environmentId: string }).environmentId, "env_test");

    const eventsRes = await app.request("/api/events?since=4", { headers: bearer });
    assert.equal(eventsRes.status, 200);
    const events = (await eventsRes.json()) as { cursor: number; events: Array<{ seq: number }> };
    assert.equal(events.cursor, 5);
    assert.equal(events.events[0].seq, 5);
  });

  it("publishes OAuth metadata and exchanges a pairing code at /oauth/token", async () => {
    const dir = tempDir();
    const authStore = new AuthStore({ filePath: path.join(dir, "auth.json") });
    const app = createApp({ apiKey: KEY, authStore, controlProvider: provider() });

    const metadata = await app.request("/.well-known/oauth-authorization-server");
    assert.equal(metadata.status, 200);
    const meta = (await metadata.json()) as {
      token_endpoint: string;
      grant_types_supported: string[];
    };
    assert.match(meta.token_endpoint, /\/api\/auth\/oauth\/token$/);
    assert.ok(meta.grant_types_supported.includes("pairing_code"));

    const protectedRes = await app.request("/.well-known/oauth-protected-resource");
    const protectedMeta = (await protectedRes.json()) as { resource: string };
    assert.match(protectedMeta.resource, /\/mcp$/);

    const pairing = await authStore.createPairingCode({ scopes: ["read"] });
    const form = new URLSearchParams({ grant_type: "pairing_code", code: pairing.code });
    const tokenRes = await app.request("/api/auth/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    assert.equal(tokenRes.status, 200);
    const token = (await tokenRes.json()) as { access_token: string; token_type: string };
    assert.equal(token.token_type, "Bearer");
    const status = await app.request("/api/status", {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    assert.equal(status.status, 200);
  });

  it("exposes MCP JSON-RPC tools with scope checks", async () => {
    const dir = tempDir();
    const authStore = new AuthStore({ filePath: path.join(dir, "auth.json") });
    const app = createApp({ apiKey: KEY, authStore, controlProvider: provider() });
    const pairing = await authStore.createPairingCode({ scopes: ["read"] });
    const claim = authStore.claimPairingCode(pairing.code);
    const bearer = { "Content-Type": "application/json", Authorization: `Bearer ${claim.token}` };

    const init = await app.request("/mcp", {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(init.status, 200);
    const initJson = (await init.json()) as { result: { serverInfo: { name: string } } };
    assert.equal(initJson.result.serverInfo.name, "griha");

    const list = await app.request("/mcp", {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listJson = (await list.json()) as { result: { tools: Array<{ name: string }> } };
    assert.ok(listJson.result.tools.some((t) => t.name === "griha_turns"));

    const call = await app.request("/mcp", {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "griha_turns", arguments: {} },
      }),
    });
    const callJson = (await call.json()) as { result: { content: Array<{ text: string }> } };
    assert.match(callJson.result.content[0].text, /t1/);

    const forbidden = await app.request("/mcp", {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "griha_approve_proposal", arguments: { id: "p1", action: "approve" } },
      }),
    });
    const forbiddenJson = (await forbidden.json()) as { error?: { code: number } };
    assert.equal(forbiddenJson.error?.code, -32003);
  });

  it("griha_approve_proposal rejects an unknown action", async () => {
    const dir = tempDir();
    const authStore = new AuthStore({ filePath: path.join(dir, "auth.json") });
    const decided: Array<{ id: string; action: string }> = [];
    const base = provider();
    const custom: ControlPlaneProvider = {
      ...base,
      decideLearningProposal: async (id, action) => {
        decided.push({ id, action });
        return { ok: true };
      },
    };
    const app = createApp({ apiKey: KEY, authStore, controlProvider: custom });
    const pairing = await authStore.createPairingCode({ scopes: ["read", "supervised"] });
    const claim = authStore.claimPairingCode(pairing.code);
    const bearer = { "Content-Type": "application/json", Authorization: `Bearer ${claim.token}` };
    const invalid = await app.request("/mcp", {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "griha_approve_proposal", arguments: { id: "p1", action: "deny" } },
      }),
    });
    const invalidJson = (await invalid.json()) as { error?: { code: number } };
    assert.equal(invalidJson.error?.code, -32602);
    assert.equal(decided.length, 0, "unknown action must not decide the proposal");

    const valid = await app.request("/mcp", {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "griha_approve_proposal", arguments: { id: "p1", action: "approve" } },
      }),
    });
    const validJson = (await valid.json()) as { result?: { isError: boolean } };
    assert.equal(validJson.result?.isError, false);
    assert.deepEqual(decided, [{ id: "p1", action: "approve" }]);
  });
});
