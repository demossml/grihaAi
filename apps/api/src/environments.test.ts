import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { PeerLinkStore } from "./peer-links.js";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { ProviderService } from "./app/providers/service.js";
import { resolveSecretaryConfig } from "./app/config.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 19);
let home = "";
let runtime: SecretaryRuntime;
let app: Hono;
let cookie = "";

function firstCookie(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function authed(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: { Cookie: cookie, ...(init.headers ?? {}) },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-env-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const peerStore = new PeerLinkStore({ filePath: path.join(home, "peer-links.json") });
  runtime = createSecretaryRuntime({
    store,
    peerStore,
    config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER },
  });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 200);
  cookie = firstCookie(login);
});

after(() => {
  runtime.store.close();
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.GRISH_AI_HOME;
});

describe("linked environments and MCP catalog", () => {
  it("adds, lists and revokes environments without exposing tokens", async () => {
    const empty = await authed("/api/app/environments");
    assert.equal(empty.status, 200);
    const created = await authed("/api/app/environments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "office-vps",
        baseUrl: "https://office.example.com",
        token: "scoped-secret-token",
        modeCeiling: "standard",
      }),
    });
    assert.equal(created.status, 200);
    const createdText = await created.text();
    assert.match(createdText, /office-vps/);
    assert.ok(!createdText.includes("scoped-secret-token"));
    const parsed = JSON.parse(createdText) as { environment: { id: string } };
    const listed = await authed("/api/app/environments");
    const listedText = await listed.text();
    assert.match(listedText, /office-vps/);
    assert.ok(!listedText.includes("scoped-secret-token"));
    const revoked = await authed(`/api/app/environments/${encodeURIComponent(parsed.environment.id)}`, { method: "DELETE" });
    assert.equal(revoked.status, 200);
    const after = await authed("/api/app/environments");
    assert.ok(!(await after.text()).includes("office-vps"));
  });

  it("exposes MCP tool catalog and rejects unsupported provider kinds", async () => {
    const mcp = await authed("/api/app/mcp");
    assert.equal(mcp.status, 200);
    const text = await mcp.text();
    assert.match(text, /griha_status/);
    assert.match(text, /griha_turns/);

    const catalog = await authed("/api/app/providers/catalog");
    assert.equal(catalog.status, 200);
    const catalogText = await catalog.text();
    assert.ok(!catalogText.includes('"kind":"anthropic"'));
    assert.ok(!catalogText.includes('"kind":"gemini"'));

    const owner = runtime.store.getUserByTelegramId(OWNER);
    assert.ok(owner);
    const config = resolveSecretaryConfig({ enabled: true, ownerTelegramId: OWNER, masterKey: MASTER });
    const service = new ProviderService(runtime.store, config, async () => new Response("{}", { status: 200 }));
    assert.throws(() => service.create(owner, { kind: "anthropic", apiKey: "test-key" }), /provider_not_supported/);

    const created = service.create(owner, { kind: "mock", limits: { dailyTokens: 1 } });
    const provider = runtime.store.getProvider(created.id);
    assert.ok(provider);
    assert.equal(service.checkLimits(owner, provider), null);
    runtime.store.recordUsage({ tenantId: owner.tenantId, userId: owner.id, providerConfigId: provider.id, inputTokens: 2, outputTokens: 1 });
    assert.equal(service.checkLimits(owner, provider), "provider_daily_limit_exceeded");
  });
});
