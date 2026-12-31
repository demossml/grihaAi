import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore, type SecretaryStore } from "@griha/secretary-data";
import { PERSONAL_CHAT_CAPABILITY, ROLE_CAPABILITIES, type User } from "@griha/secretary-core";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";
import { APP_SESSION_COOKIE } from "./app/auth/middleware.js";

const OWNER = "777000901";
const MASTER = Buffer.alloc(32, 21);

let home = "";
let store: SecretaryStore;
let runtime: SecretaryRuntime;
let app: Hono;
let owner: User;
let member: User;
let viewer: User;
let admin: User;
let memberCookie = "";
let ownerCookie = "";

async function req(pathname: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: {
      ...(init.cookie ? { Cookie: init.cookie } : {}),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-personal-chat-"));
  process.env.GRISH_AI_HOME = home;
  store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  runtime = createSecretaryRuntime({ store, config: { devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
  app = new Hono();
  app.route("/api/app", runtime.routes);
  owner = store.ensureOwner(OWNER, "Owner");
  member = store.createUser({ tenantId: owner.tenantId, telegramId: "777000902", displayName: "Member", role: "member" });
  viewer = store.createUser({ tenantId: owner.tenantId, telegramId: "777000903", displayName: "Viewer", role: "viewer" });
  admin = store.createUser({ tenantId: owner.tenantId, telegramId: "777000904", displayName: "Admin", role: "admin" });
  memberCookie = `${APP_SESSION_COOKIE}=${store.createSession(member.id).token}`;
  ownerCookie = `${APP_SESSION_COOKIE}=${store.createSession(owner.id).token}`;
});

after(() => {
  store.close();
  delete process.env.GRISH_AI_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("personal chat access (personal_chat capability)", () => {
  it("does not grant chat to the member role by default", () => {
    assert.equal(ROLE_CAPABILITIES.member.includes("chat"), false);
    assert.equal(ROLE_CAPABILITIES.member.includes(PERSONAL_CHAT_CAPABILITY), false);
  });

  it("blocks member chat until the owner enables the personal-chat toggle", async () => {
    const denied = await req("/api/app/chat", { cookie: memberCookie });
    assert.equal(denied.status, 403);
    const body = (await denied.json()) as { error: string; details?: { capability?: string; anyOf?: string[] } };
    assert.equal(body.error, "capability_denied");
    assert.equal(body.details?.capability, "chat");
    assert.deepEqual(body.details?.anyOf, ["chat", PERSONAL_CHAT_CAPABILITY]);

    const grant = await req(`/api/app/members/${member.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(grant.status, 200);
    const grantBody = (await grant.json()) as { ok: boolean; chatAccess: boolean; capabilities: Array<{ capability: string; effect: string }> };
    assert.equal(grantBody.chatAccess, true);
    assert.ok(grantBody.capabilities.some((c) => c.capability === PERSONAL_CHAT_CAPABILITY && c.effect === "allow"));

    const me = await req("/api/app/me", { cookie: memberCookie });
    const meBody = (await me.json()) as { capabilities: string[] };
    assert.ok(meBody.capabilities.includes(PERSONAL_CHAT_CAPABILITY));
    assert.equal(meBody.capabilities.includes("chat"), false);

    const list = await req("/api/app/chat", { cookie: memberCookie });
    assert.equal(list.status, 200);

    const created = await req("/api/app/chat", {
      method: "POST",
      cookie: memberCookie,
      body: JSON.stringify({ title: "Личный чат" }),
    });
    assert.equal(created.status, 200);
    const createdBody = (await created.json()) as { conversation?: { id: string; userId: string } };
    assert.ok(createdBody.conversation?.id);
    assert.equal(createdBody.conversation?.userId, member.id);
  });

  it("keeps search, secrets, skills and admin routes closed for personal_chat", async () => {
    for (const pathname of ["/api/app/search", "/api/app/secrets", "/api/app/skills", "/api/app/members", "/api/app/audit", "/api/app/inbox"]) {
      const res = await req(pathname, { cookie: memberCookie });
      assert.equal(res.status, 403, `${pathname} must be denied`);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, "capability_denied", `${pathname} should fail with capability_denied`);
    }
  });

  it("does not let a personal_chat member read someone else's conversation", async () => {
    const ownerCreated = await req("/api/app/chat", {
      method: "POST",
      cookie: ownerCookie,
      body: JSON.stringify({ title: "Owner private" }),
    });
    assert.equal(ownerCreated.status, 200);
    const ownerConv = ((await ownerCreated.json()) as { conversation: { id: string } }).conversation;
    const peek = await req(`/api/app/chat/${ownerConv.id}/messages`, { cookie: memberCookie });
    assert.notEqual(peek.status, 200);
  });

  it("revokes the personal chat access and blocks chat again", async () => {
    const revoke = await req(`/api/app/members/${member.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(revoke.status, 200);
    const denied = await req("/api/app/chat", { cookie: memberCookie });
    assert.equal(denied.status, 403);
    const me = await req("/api/app/me", { cookie: memberCookie });
    const meBody = (await me.json()) as { capabilities: string[] };
    assert.equal(meBody.capabilities.includes(PERSONAL_CHAT_CAPABILITY), false);
  });

  it("clears an explicit full-chat allow override when the toggle is switched off", async () => {
    store.setCapabilityOverride(member.id, "chat", "allow");
    assert.equal(store.hasUserCapability(member, "chat"), true);
    const revoke = await req(`/api/app/members/${member.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(revoke.status, 200);
    assert.equal(store.hasUserCapability(member, "chat"), false);
    assert.equal(store.hasUserCapability(member, PERSONAL_CHAT_CAPABILITY), false);
    const denied = await req("/api/app/chat", { cookie: memberCookie });
    assert.equal(denied.status, 403);
  });

  it("rejects the toggle for viewers/admins/owner and non-managers", async () => {
    const viewerTarget = await req(`/api/app/members/${viewer.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(viewerTarget.status, 400);
    assert.equal(((await viewerTarget.json()) as { error: string }).error, "viewer_has_no_chat");

    const adminTarget = await req(`/api/app/members/${admin.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(adminTarget.status, 400);
    assert.equal(((await adminTarget.json()) as { error: string }).error, "member_already_has_chat");

    const ownerTarget = await req(`/api/app/members/${owner.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(ownerTarget.status, 403);
    assert.equal(((await ownerTarget.json()) as { error: string }).error, "owner_role_immutable");

    const byMember = await req(`/api/app/members/${member.id}/chat-access`, {
      method: "PATCH",
      cookie: memberCookie,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(byMember.status, 403);

    const badBody = await req(`/api/app/members/${member.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: "yes" }),
    });
    assert.equal(badBody.status, 400);
  });

  it("exposes chatAccess flags in /members and audits the change", async () => {
    await req(`/api/app/members/${member.id}/chat-access`, {
      method: "PATCH",
      cookie: ownerCookie,
      body: JSON.stringify({ enabled: true }),
    });
    const members = await req("/api/app/members", { cookie: ownerCookie });
    assert.equal(members.status, 200);
    const body = (await members.json()) as {
      members: Array<{ id: string; role: string; chatAccess: boolean; chatAccessEditable: boolean }>;
    };
    const byId = new Map(body.members.map((m) => [m.id, m]));
    assert.equal(byId.get(member.id)?.chatAccess, true);
    assert.equal(byId.get(member.id)?.chatAccessEditable, true);
    assert.equal(byId.get(viewer.id)?.chatAccess, true); // viewer has full "chat" (read-only)
    assert.equal(byId.get(viewer.id)?.chatAccessEditable, false);
    assert.equal(byId.get(admin.id)?.chatAccess, true);
    assert.equal(byId.get(admin.id)?.chatAccessEditable, false);

    const audits = store.listAudit({ tenantId: owner.tenantId, action: "member.chat_access_changed", limit: 20 });
    assert.ok(audits.length > 0);
  });
});
