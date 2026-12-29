import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000777";
const MASTER = Buffer.alloc(32, 31);

function cookieFrom(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("client device scopes", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-device-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, voiceDir: path.join(home, "voice") },
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = cookieFrom(login);
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("blocks scope escalation through pair/create from a read-only device session", async () => {
    const deviceRes = await app.request("/api/app/devices", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Kiosk read only", platform: "web", scopes: ["read"] }),
    });
    assert.equal(deviceRes.status, 201);
    const device = (await deviceRes.json()) as { device: { id: string } };

    const pairRes = await app.request("/api/app/auth/pair/create", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: device.device.id }),
    });
    assert.equal(pairRes.status, 200);
    const pair = (await pairRes.json()) as { code: string };

    const claim = await app.request("/api/app/auth/pair/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pair.code }),
    });
    assert.equal(claim.status, 200);
    const readOnlyCookie = cookieFrom(claim);

    const unscoped = await app.request("/api/app/auth/pair/create", {
      method: "POST",
      headers: { Cookie: readOnlyCookie, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(unscoped.status, 403);
    assert.equal(((await unscoped.json()) as { error?: string }).error, "scope_denied");

    const wider = await app.request("/api/app/auth/pair/create", {
      method: "POST",
      headers: { Cookie: readOnlyCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ scopes: ["write"] }),
    });
    assert.equal(wider.status, 403);
    assert.equal(((await wider.json()) as { error?: string }).error, "scope_denied");

    const ownerPair = await app.request("/api/app/auth/pair/create", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(ownerPair.status, 200);
  });

  it("enforces pairing scopes and revokes device sessions immediately", async () => {
    const deviceRes = await app.request("/api/app/devices", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Read only phone", platform: "ios", scopes: ["read"] }),
    });
    assert.equal(deviceRes.status, 201);
    const device = (await deviceRes.json()) as { device: { id: string } };

    const pairRes = await app.request("/api/app/auth/pair/create", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: device.device.id }),
    });
    assert.equal(pairRes.status, 200);
    const pair = (await pairRes.json()) as { code: string };

    const claim = await app.request("/api/app/auth/pair/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pair.code }),
    });
    assert.equal(claim.status, 200);
    const deviceCookie = cookieFrom(claim);

    const readKnowledge = await app.request("/api/app/knowledge", { headers: { Cookie: deviceCookie } });
    assert.equal(readKnowledge.status, 200);
    const writeKnowledge = await app.request("/api/app/knowledge", {
      method: "POST",
      headers: { Cookie: deviceCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "blocked", content: "should not be written" }),
    });
    assert.equal(writeKnowledge.status, 403);
    const blockedBody = (await writeKnowledge.json()) as { error?: string };
    assert.equal(blockedBody.error, "scope_denied");

    const hostRead = await app.request("/api/app/host/operations", { headers: { Cookie: deviceCookie } });
    assert.equal(hostRead.status, 403);

    const revoke = await app.request(`/api/app/devices/${encodeURIComponent(device.device.id)}`, {
      method: "DELETE",
      headers: { Cookie: ownerCookie },
    });
    assert.equal(revoke.status, 200);
    const afterRevoke = await app.request("/api/app/me", { headers: { Cookie: deviceCookie } });
    assert.equal(afterRevoke.status, 401);
  });
});
