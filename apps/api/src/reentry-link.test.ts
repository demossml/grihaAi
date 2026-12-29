import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000112";
const MASTER = Buffer.alloc(32, 12);

function cookieFrom(res: Response): string {
  return res.headers.get("set-cookie")?.split(";")[0] ?? "";
}

describe("direct login links for existing users", () => {
  let home = "";
  let store: SecretaryStore;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-reentry-"));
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
    ownerCookie = cookieFrom(login);
    assert.ok(ownerCookie, "owner login cookie");
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function createLink(userId: string, cookie = ownerCookie, body: Record<string, unknown> = {}) {
    const res = await app.request(`/api/app/members/${encodeURIComponent(userId)}/reentry-link`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ ttlHours: 24, maxUses: 2, ...body }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  async function claim(code: string) {
    const res = await app.request("/api/app/auth/reentry/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, cookie: cookieFrom(res) };
  }

  it("logs an existing user into the same account via a direct link without creating a duplicate", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const target = store.createUser({ tenantId: owner.tenantId, displayName: "Анна", role: "member" });
    const usersBefore = store.listUsers(owner.tenantId).length;

    const created = await createLink(target.id);
    assert.equal(created.status, 200);
    const link = created.body.link as { code: string; expiresAt: string; maxUses: number };
    assert.ok(link.code.length >= 16, "direct-link token must be high entropy");
    assert.equal(link.maxUses, 2);
    assert.ok(Date.parse(link.expiresAt) > Date.now());

    const first = await claim(link.code);
    assert.equal(first.status, 200);
    assert.equal(first.body.ok, true);
    assert.equal((first.body.user as { id: string }).id, target.id);
    assert.ok(first.cookie, "claim must set session cookie");
    const me = await app.request("/api/app/me", { headers: { Cookie: first.cookie } });
    assert.equal(me.status, 200);
    assert.equal(((await me.json()) as { user: { id: string } }).user.id, target.id);

    // The link may be used twice (configured maxUses) and always lands in the same user.
    const second = await claim(link.code);
    assert.equal(second.status, 200);
    assert.equal((second.body.user as { id: string }).id, target.id);
    const third = await claim(link.code);
    assert.equal(third.status, 400);
    assert.equal(third.body.error, "reentry_invalid");

    assert.equal(store.listUsers(owner.tenantId).length, usersBefore, "no duplicate user may be created");
    const audits = store.listAudit({ tenantId: owner.tenantId, limit: 100 });
    assert.ok(audits.some((event) => event.action === "auth.reentry_link.create" && event.targetId === target.id));
    assert.equal(audits.filter((event) => event.action === "auth.reentry_claim" || event.action === "auth.reentry.claim").length, 2);
  });

  it("revokes the previous link, enforces permissions and handles expiry/session reset", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const target = store.createUser({ tenantId: owner.tenantId, displayName: "Борис", role: "member" });
    const member = store.createUser({ tenantId: owner.tenantId, displayName: "Виктор", role: "member" });
    const admin = store.createUser({ tenantId: owner.tenantId, displayName: "Админ", role: "admin" });

    const first = await createLink(target.id);
    const second = await createLink(target.id);
    const firstCode = (first.body.link as { code: string }).code;
    const secondCode = (second.body.link as { code: string }).code;
    assert.equal((await claim(firstCode)).status, 400, "older link must be revoked when a new one is issued");
    assert.equal((await claim(secondCode)).status, 200);

    // plain member cannot issue a link for another user
    const memberSession = store.createSession(member.id);
    const forbidden = await createLink(target.id, `griha_app_session=${memberSession.token}`);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error, "reentry_forbidden");

    // admin can issue for member, but not for owner
    const adminSession = store.createSession(admin.id);
    const adminCookie = `griha_app_session=${adminSession.token}`;
    const adminLink = await createLink(member.id, adminCookie);
    assert.equal(adminLink.status, 200);
    const adminForOwner = await createLink(owner.id, adminCookie);
    assert.equal(adminForOwner.status, 403);

    // expired links are rejected
    const expired = store.createReentryLink({ tenantId: owner.tenantId, userId: target.id, createdBy: owner.id, ttlMs: -1, maxUses: 1 });
    assert.ok(expired);
    assert.equal((await claim(expired!.code)).status, 400);

    // optional session reset revokes old sessions when sending a fresh link
    const oldSession = store.createSession(target.id);
    const resetLink = await createLink(target.id, ownerCookie, { revokeSessions: true, maxUses: 1 });
    assert.equal(resetLink.status, 200);
    const oldMe = await app.request("/api/app/me", { headers: { Cookie: `griha_app_session=${oldSession.token}` } });
    assert.equal(oldMe.status, 401);
    assert.equal((await claim((resetLink.body.link as { code: string }).code)).status, 200);
  });

  it("admin cannot issue a reentry link for another admin", async () => {
    const owner = store.getUserByTelegramId(OWNER)!;
    const admin1 = store.createUser({ tenantId: owner.tenantId, displayName: "Админ 1", role: "admin" });
    const admin2 = store.createUser({ tenantId: owner.tenantId, displayName: "Админ 2", role: "admin" });
    const member = store.createUser({ tenantId: owner.tenantId, displayName: "Участник", role: "member" });
    const adminCookie = `griha_app_session=${store.createSession(admin1.id).token}`;

    const adminForAdmin = await createLink(admin2.id, adminCookie);
    assert.equal(adminForAdmin.status, 403);
    assert.equal(adminForAdmin.body.error, "reentry_forbidden");

    const adminForMember = await createLink(member.id, adminCookie);
    assert.equal(adminForMember.status, 200);

    const ownerForAdmin = await createLink(admin2.id, ownerCookie);
    assert.equal(ownerForAdmin.status, 200);
  });
});
