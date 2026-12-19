import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 11);

describe("SaaS registration foundation", () => {
  let home = "";
  let store: SecretaryStore;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let cookie = "";

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-register-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({
      store,
      config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER },
    });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("creates and redeems tenant invites with expiry and single use", () => {
    const owner = store.ensureOwner(OWNER, "Owner");
    const invite = store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "member", ttlMs: 60_000 });
    const member = store.redeemInvite(invite.code.toLowerCase(), "777000222", "Ivan");
    assert.equal(member?.tenantId, owner.tenantId);
    assert.equal(member?.role, "member");
    assert.equal(store.redeemInvite(invite.code, "777000333", "Petr"), null);
    const expired = store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, ttlMs: -1 });
    assert.equal(store.redeemInvite(expired.code, "777000444", "Expired"), null);
  });

  it("creates separate tenants for open registration", () => {
    const first = store.registerTenantOwner("777000555", "First");
    const second = store.registerTenantOwner("777000666", "Second");
    assert.notEqual(first.tenantId, second.tenantId);
    assert.equal(first.role, "owner");
    assert.equal(store.registerTenantOwner("777000555", "First").id, first.id);
  });

  it("exposes owner-only invite API", async () => {
    const list = await app.request("/api/app/invites", { headers: { Cookie: cookie } });
    assert.equal(list.status, 200);
    const created = await app.request("/api/app/invites", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "member", ttlHours: 24 }),
    });
    assert.equal(created.status, 201);
    const body: unknown = await created.json();
    assert.ok(body && typeof body === "object" && "invite" in body && typeof body.invite === "object" && body.invite !== null && "code" in body.invite && typeof body.invite.code === "string");
    const afterList = await app.request("/api/app/invites", { headers: { Cookie: cookie } });
    assert.equal(afterList.status, 200);
    const listBody: unknown = await afterList.json();
    assert.ok(listBody && typeof listBody === "object" && "invites" in listBody && Array.isArray(listBody.invites));
    assert.ok(listBody.invites.length >= 1);
  });
});
