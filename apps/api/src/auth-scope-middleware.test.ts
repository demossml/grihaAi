import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000778";
const MASTER = Buffer.alloc(32, 32);

function cookieFrom(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("auth scope middleware (V4-06)", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let readOnlyCookie = "";
  let readOnlySessionId = "";

  async function jsonRequest(pathname: string, cookie: string, body: unknown): Promise<Response> {
    return app.request(pathname, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-auth-scope-"));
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

    const deviceRes = await app.request("/api/app/devices", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Kiosk read only", platform: "web", scopes: ["read"] }),
    });
    assert.equal(deviceRes.status, 201);
    const device = (await deviceRes.json()) as { device: { id: string } };
    const pairRes = await jsonRequest("/api/app/auth/pair/create", ownerCookie, { deviceId: device.device.id });
    assert.equal(pairRes.status, 200);
    const pair = (await pairRes.json()) as { code: string };
    const claim = await app.request("/api/app/auth/pair/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pair.code }),
    });
    assert.equal(claim.status, 200);
    readOnlyCookie = cookieFrom(claim);
    const token = readOnlyCookie.split("=").slice(1).join("=");
    readOnlySessionId = runtime.store.getSession(token)?.session.id ?? "";
    assert.ok(readOnlySessionId);
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("read-only device session cannot revoke the owner's session", async () => {
    const ownerSession = runtime.store.listSessions(runtime.store.getUserByTelegramId(OWNER)!.id).find((s) => s.id !== readOnlySessionId);
    assert.ok(ownerSession, "owner has another active session");
    const res = await jsonRequest(`/api/app/auth/sessions/${ownerSession.id}/revoke`, readOnlyCookie, {});
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "scope_denied");
    const me = await app.request("/api/app/me", { headers: { Cookie: ownerCookie } });
    assert.equal(me.status, 200, "owner session is still valid");
  });

  it("read-only device session cannot log out the account", async () => {
    const res = await jsonRequest("/api/app/auth/logout", readOnlyCookie, {});
    assert.equal(res.status, 403);
    const me = await app.request("/api/app/me", { headers: { Cookie: ownerCookie } });
    assert.equal(me.status, 200, "owner session survived the logout attempt");
  });

  it("pair/create does not persist a device when scopes are denied", async () => {
    const beforeDevices = ((await (await app.request("/api/app/devices", { headers: { Cookie: ownerCookie } })).json()) as { devices: Array<{ id: string; name: string }> }).devices;
    const res = await jsonRequest("/api/app/auth/pair/create", readOnlyCookie, { deviceName: "escalated", scopes: ["write", "host:exec"] });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error?: string }).error, "scope_denied");
    const afterDevices = ((await (await app.request("/api/app/devices", { headers: { Cookie: ownerCookie } })).json()) as { devices: Array<{ id: string; name: string }> }).devices;
    assert.equal(afterDevices.some((d) => d.name === "escalated"), false, "no device row was created");
    assert.equal(afterDevices.length, beforeDevices.length);
  });

  it("owner session still revokes and logs out", async () => {
    const ownerUser = runtime.store.getUserByTelegramId(OWNER)!;
    const victim = runtime.store.createSession(ownerUser.id);
    const revoke = await jsonRequest(`/api/app/auth/sessions/${victim.session.id}/revoke`, ownerCookie, {});
    assert.equal(revoke.status, 200);
    assert.equal(runtime.store.getSession(victim.token), null, "revoked session is gone");

    const logout = await jsonRequest("/api/app/auth/logout", ownerCookie, {});
    assert.equal(logout.status, 200);
    const me = await app.request("/api/app/me", { headers: { Cookie: ownerCookie } });
    assert.equal(me.status, 401);
  });
});
