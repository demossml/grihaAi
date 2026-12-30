import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777500024";
const MASTER = Buffer.alloc(32, 74);

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("G5-16 device pairing codes", () => {
  let home = "";
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";
  let ownerId = "";
  let tenantId = "";

  async function api(pathname: string, init: RequestInit = {}, cookieValue = cookie): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: {
        Cookie: cookieValue,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  async function startPair(cookieValue = cookie): Promise<{ code: string; expiresAt: string }> {
    const res = await api("/api/app/devices/pair/start", { method: "POST", body: "{}" }, cookieValue);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; code: string; expiresAt: string };
    assert.equal(body.ok, true);
    return body;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-v5-pairing-"));
    process.env.GRISH_AI_HOME = home;
    const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    const owner = store.ensureOwner(OWNER, "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(login.status, 200);
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  after(() => {
    runtime.store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("starts a pairing code", async () => {
    const pair = await startPair();
    assert.match(pair.code, /^\d{6}$/);
    assert.ok(Date.parse(pair.expiresAt) > Date.now());
    const row = runtime.store.findDevicePairCodeByHash(sha256(pair.code), tenantId);
    assert.ok(row);
    assert.notEqual(row?.code_hash, pair.code);
    assert.equal(String(row?.code_hash).length, 64);
    const pending = await api("/api/app/devices/pair/pending");
    assert.equal(pending.status, 200);
    const body = (await pending.json()) as { codes: Array<{ id: string }> };
    assert.ok(body.codes.some((code) => code.id === row?.id));
  });

  it("confirms and creates a device", async () => {
    const pair = await startPair();
    const res = await api("/api/app/devices/pair/confirm", {
      method: "POST",
      body: JSON.stringify({ code: pair.code, deviceName: "My Phone", platform: "ios", decision: "approve" }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; status: string; device: { id: string; name: string } };
    assert.equal(body.status, "approved");
    assert.equal(body.device.name, "My Phone");
    assert.ok(runtime.store.listClientDevices(tenantId, ownerId).some((device) => device.id === body.device.id));
    const audits = runtime.store.listAudit({ tenantId, action: "device.paired", limit: 20 });
    assert.ok(audits.some((event) => event.targetId === body.device.id));
  });

  it("rejects expired code", async () => {
    const pair = await startPair();
    runtime.store.db
      .prepare(`UPDATE device_pair_codes SET expires_at = ? WHERE code_hash = ? AND tenant_id = ?`)
      .run("2020-01-01T00:00:00.000Z", sha256(pair.code), tenantId);
    const res = await api("/api/app/devices/pair/confirm", { method: "POST", body: JSON.stringify({ code: pair.code, decision: "approve" }) });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error?: string }).error, "pair_code_invalid");
  });

  it("rejects already used code", async () => {
    const pair = await startPair();
    const first = await api("/api/app/devices/pair/confirm", { method: "POST", body: JSON.stringify({ code: pair.code, deviceName: "Used", decision: "approve" }) });
    assert.equal(first.status, 200);
    const second = await api("/api/app/devices/pair/confirm", { method: "POST", body: JSON.stringify({ code: pair.code, deviceName: "Used again", decision: "approve" }) });
    assert.equal(second.status, 400);
    assert.equal(((await second.json()) as { error?: string }).error, "pair_code_invalid");
  });

  it("rate-limits repeated failures", async () => {
    const admin = runtime.store.createUser({ tenantId, telegramId: "777500086", displayName: "Pair Admin", role: "admin" });
    const adminCookie = `griha_app_session=${runtime.store.createSession(admin.id).token}`;
    await startPair(adminCookie);
    let lastStatus = 0;
    for (let i = 0; i < 6; i += 1) {
      const res = await api("/api/app/devices/pair/confirm", { method: "POST", body: JSON.stringify({ code: "000000", decision: "approve" }) }, adminCookie);
      lastStatus = res.status;
      if (res.status === 429) {
        assert.equal(((await res.json()) as { error?: string }).error, "pair_rate_limited");
        break;
      }
    }
    assert.equal(lastStatus, 429);
  });

  it("denies pairing and records audit", async () => {
    const pair = await startPair();
    const before = runtime.store.listClientDevices(tenantId, ownerId).length;
    const res = await api("/api/app/devices/pair/confirm", { method: "POST", body: JSON.stringify({ code: pair.code, decision: "deny" }) });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status?: string }).status, "denied");
    assert.equal(runtime.store.listClientDevices(tenantId, ownerId).length, before);
    const audits = runtime.store.listAudit({ tenantId, action: "device.pair.denied", limit: 20 });
    assert.ok(audits.some((event) => event.targetId === String(runtime.store.findDevicePairCodeByHash(sha256(pair.code), tenantId)?.id)));
  });

  it("is tenant-scoped", async () => {
    const other = runtime.store.createUser({ tenantId: "tenant-other-pair", telegramId: "777500085", displayName: "Other", role: "owner" });
    const otherCookie = `griha_app_session=${runtime.store.createSession(other.id).token}`;
    const foreign = await startPair(otherCookie);
    const res = await api("/api/app/devices/pair/confirm", { method: "POST", body: JSON.stringify({ code: foreign.code, decision: "approve" }) });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { error?: string }).error, "pair_code_invalid");
  });
});
