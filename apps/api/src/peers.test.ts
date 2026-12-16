import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createApp } from "./index.js";
import { AuthStore } from "./auth-store.js";
import { PeerLinkStore, PeerRelay } from "./peer-links.js";
import type { ControlPlaneProvider } from "./types.js";

const KEY = "test-admin-key";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-peer-"));
  dirs.push(dir);
  return dir;
}

function provider(): ControlPlaneProvider {
  return {
    getControlStatus: async () => ({ environment: "test" }),
    listTurns: async () => [],
    listLearningProposals: async () => [],
    decideLearningProposal: async () => ({ ok: true }),
    listApprovals: async () => [],
    listBackups: async () => [],
    listEvents: async () => [],
  };
}

describe("OAuth PKCE", () => {
  it("authorizes with S256 challenge, exchanges verifier, rejects mismatch and replay", async () => {
    const dir = tempDir();
    const authStore = new AuthStore({ filePath: path.join(dir, "auth.json") });
    const app = createApp({ apiKey: KEY, authStore, controlProvider: provider() });
    const verifier = "a".repeat(64);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const admin = { "Content-Type": "application/json", "X-API-Key": KEY };

    const authorize = await app.request("/api/auth/oauth/authorize", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ code_challenge: challenge, scopes: ["read"] }),
    });
    assert.equal(authorize.status, 200);
    const code = ((await authorize.json()) as { code: string }).code;

    const bad = await app.request("/api/auth/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        code_verifier: "b".repeat(64),
      }),
    });
    assert.equal(bad.status, 400);

    const tokenRes = await app.request("/api/auth/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const token = ((await tokenRes.json()) as { access_token: string }).access_token;
    const status = await app.request("/api/status", {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(status.status, 200);

    const replay = await app.request("/api/auth/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
      }),
    });
    assert.equal(replay.status, 400);
  });

  it("clamps session scopes with X-Griha-Mode-Limit", async () => {
    const dir = tempDir();
    const authStore = new AuthStore({ filePath: path.join(dir, "auth.json") });
    const app = createApp({ apiKey: KEY, authStore, controlProvider: provider() });
    const pairing = authStore.createPairingCode({ scopes: ["full", "learning:approve"] });
    const claim = authStore.claimPairingCode(pairing.code);
    const token = claim.token!;
    const allowed = await app.request("/api/status", {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Griha-Mode-Limit": "untrusted",
      },
    });
    assert.equal(allowed.status, 200);
    const denied = await app.request("/api/learning/proposals/p1/approve", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Griha-Mode-Limit": "untrusted",
      },
    });
    assert.equal(denied.status, 403);
  });
});

describe("peer links API", () => {
  it("creates, lists, relays and revokes through the API", async () => {
    const dir = tempDir();
    const store = new PeerLinkStore({ filePath: path.join(dir, "peers.json") });
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ events: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
    const relay = new PeerRelay(store, fakeFetch);
    const app = createApp({ apiKey: KEY, peerStore: store, peerRelay: relay, controlProvider: provider() });
    const admin = { "Content-Type": "application/json", "X-API-Key": KEY };

    const created = await app.request("/api/peers", {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "office", baseUrl: "https://office.example", token: "t" }),
    });
    assert.equal(created.status, 200);
    const link = ((await created.json()) as { link: { id: string; hasToken: boolean } }).link;
    assert.equal(link.hasToken, true);

    const listed = await app.request("/api/peers", { headers: admin });
    assert.equal(listed.status, 200);
    const listJson = (await listed.json()) as { links: Array<{ id: string }> };
    assert.equal(listJson.links.length, 1);

    const events = await app.request(`/api/peers/${link.id}/events?since=0`, { headers: admin });
    assert.equal(events.status, 200);

    const revoked = await app.request(`/api/peers/${link.id}`, { method: "DELETE", headers: admin });
    assert.equal(revoked.status, 200);
  });
});

describe("peer links", () => {
  it("stores redacted links and relays events/MCP with mode ceiling header", async () => {
    const dir = tempDir();
    const store = new PeerLinkStore({ filePath: path.join(dir, "peers.json") });
    const link = store.add({
      name: "office",
      baseUrl: "https://office.example",
      token: "secret-token",
      modeCeiling: "supervised",
    });
    assert.equal(link.hasToken, true);
    assert.equal("token" in link, false);

    let seenHeaders: Record<string, string> | undefined;
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      seenHeaders = init?.headers as Record<string, string>;
      if (String(_url).includes("/api/events")) {
        return new Response(
          JSON.stringify({
            events: [
              { seq: 2, id: "e2", type: "turn.enqueued", aggregateType: "turn", aggregateId: "t", payload: {}, createdAt: "x" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const relay = new PeerRelay(store, fakeFetch);
    const events = await relay.fetchEvents(link.id, 1);
    assert.equal(events.length, 1);
    assert.equal(seenHeaders?.["X-Griha-Mode-Limit"], "supervised");
    assert.equal(seenHeaders?.Authorization, "Bearer secret-token");
    await relay.callMcp(link.id, { jsonrpc: "2.0", id: 1, method: "initialize" });
    assert.equal(store.revoke(link.id), true);
    assert.equal(store.get(link.id), undefined);
  });
});
