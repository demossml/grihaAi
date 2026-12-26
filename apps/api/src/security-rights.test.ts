import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 14);

describe("role rights: /me self-escalation, viewer read-only, invite grants", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let ownerId = "";

  async function request(pathname: string, cookie: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: { Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  }

  async function inviteAndClaim(role?: string, displayName = "Invited"): Promise<{ cookie: string; user: { id: string; role: string; tenantId: string } }> {
    const inviteRes = await request("/api/app/invites", ownerCookie, {
      method: "POST",
      body: JSON.stringify({ ...(role ? { role } : {}), ttlHours: 24 }),
    });
    assert.equal(inviteRes.status, 201);
    const inviteBody = (await inviteRes.json()) as { invite: { code: string } };
    const claimRes = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: inviteBody.invite.code, displayName }),
    });
    assert.equal(claimRes.status, 200);
    const cookie = claimRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    const claimBody = (await claimRes.json()) as { user: { id: string; role: string; tenantId: string } };
    return { cookie, user: claimBody.user };
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-rights-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const loginBody = (await login.json()) as { user: { id: string } };
    ownerId = loginBody.user.id;
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("R-02: employee/member/viewer cannot change their own dailyTokenBudget or permissionMode", async () => {
    for (const role of ["employee", "member", "viewer"] as const) {
      const { cookie } = await inviteAndClaim(role, `User ${role}`);
      const budget = await request("/api/app/me", cookie, { method: "PATCH", body: JSON.stringify({ dailyTokenBudget: 0 }) });
      assert.equal(budget.status, 403, `${role} budget patch must be forbidden`);
      const budgetBody = (await budget.json()) as { error: string };
      assert.equal(budgetBody.error, "capability_denied");
      const mode = await request("/api/app/me", cookie, { method: "PATCH", body: JSON.stringify({ permissionMode: "auto_safe" }) });
      assert.equal(mode.status, 403, `${role} permissionMode patch must be forbidden`);
      assert.equal(((await mode.json()) as { error: string }).error, "capability_denied");
      const profile = await request("/api/app/me", cookie, { method: "PATCH", body: JSON.stringify({ displayName: `${role} renamed` }) });
      assert.equal(profile.status, 200, "safe profile fields stay editable");
      const profileBody = (await profile.json()) as { user: { displayName: string } };
      assert.equal(profileBody.user.displayName, `${role} renamed`);
      const before = await request("/api/app/me", cookie);
      const beforeBody = (await before.json()) as { permissionMode: string; dailyTokenBudget: number };
      assert.notEqual(beforeBody.permissionMode, "auto_safe");
      assert.equal(beforeBody.dailyTokenBudget, role === "employee" ? 20_000 : 0, "denied budget change must not be persisted; employees get the R-09 default budget");
    }
    const deniedAudit = store.listAudit({ tenantId: store.getUser(ownerId)!.tenantId, limit: 200, action: "capability.denied" });
    assert.ok(deniedAudit.length >= 6);
    assert.ok(deniedAudit.some((entry) => entry.meta?.field === "permissionMode"));
    assert.ok(deniedAudit.some((entry) => entry.meta?.field === "dailyTokenBudget"));

    // Owner keeps self-service control.
    const ownerMode = await request("/api/app/me", ownerCookie, { method: "PATCH", body: JSON.stringify({ permissionMode: "strict", dailyTokenBudget: 5000 }) });
    assert.equal(ownerMode.status, 200);
    const ownerBody = (await ownerMode.json()) as { permissionMode: string; dailyTokenBudget: number };
    assert.equal(ownerBody.permissionMode, "strict");
    assert.equal(ownerBody.dailyTokenBudget, 5000);
  });

  it("R-03: tenant viewer is read-only in every conversation, including ones they own", async () => {
    const { cookie: viewerCookie, user: viewer } = await inviteAndClaim("viewer", "Viewer");
    // viewer cannot create a conversation
    const create = await request("/api/app/chat", viewerCookie, { method: "POST", body: JSON.stringify({ title: "nope" }) });
    assert.equal(create.status, 403);
    assert.equal(((await create.json()) as { error: string }).error, "conversation_read_only");

    // group conversation shared by owner with the viewer as editor
    const ownerConv = store.createConversation({ tenantId: viewer.tenantId, userId: ownerId, channel: "pwa", title: "Group", kind: "group" });
    store.addConversationMember({ conversationId: ownerConv.id, tenantId: viewer.tenantId, userId: viewer.id, role: "editor" });
    const read = await request(`/api/app/chat/${ownerConv.id}/messages`, viewerCookie);
    assert.equal(read.status, 200);
    const write = await request(`/api/app/chat/${ownerConv.id}/messages`, viewerCookie, { method: "POST", body: JSON.stringify({ text: "Гриша, привет" }) });
    assert.equal(write.status, 403);
    assert.equal(((await write.json()) as { error: string }).error, "conversation_read_only");
    const reminder = await request(`/api/app/chat/${ownerConv.id}/reminders`, viewerCookie, { method: "POST", body: JSON.stringify({ text: "x", at: new Date(Date.now() + 60_000).toISOString() }) });
    assert.equal(reminder.status, 403);
    const settings = await request(`/api/app/chat/${ownerConv.id}/settings`, viewerCookie, { method: "PATCH", body: JSON.stringify({ title: "hijack" }) });
    assert.equal(settings.status, 403);

    // conversation the viewer owns directly (legacy / bypass attempt) is still read-only
    const ownConv = store.createConversation({ tenantId: viewer.tenantId, userId: viewer.id, channel: "pwa", title: "Own" });
    const ownWrite = await request(`/api/app/chat/${ownConv.id}/messages`, viewerCookie, { method: "POST", body: JSON.stringify({ text: "Гриша, сделай что-нибудь" }) });
    assert.equal(ownWrite.status, 403);
    const ownRead = await request(`/api/app/chat/${ownConv.id}/messages`, viewerCookie);
    assert.equal(ownRead.status, 200);
    assert.equal(store.listTurns(ownConv.id, 10).length, 0);

    // attachments upload is rejected for viewers
    const form = new FormData();
    form.set("file", new File([Buffer.from("hello")], "note.txt", { type: "text/plain" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: viewerCookie }, body: form });
    assert.equal(upload.status, 403);

    // owner still writes normally
    const ownerWrite = await request(`/api/app/chat/${ownerConv.id}/messages`, ownerCookie, { method: "POST", body: JSON.stringify({ text: "Гриша, привет" }) });
    assert.equal(ownerWrite.status, 202);
  });

  it("R-04: only owner creates invite codes; invites default to member/24h; name is required; claim is single-use", async () => {
    const { cookie: adminCookie } = await inviteAndClaim("admin", "Admin");

    for (const role of ["admin", "employee", "member"] as const) {
      const adminCreate = await request("/api/app/invites", adminCookie, { method: "POST", body: JSON.stringify({ role, ttlHours: 24 }) });
      assert.equal(adminCreate.status, 403, `admin must not create ${role} invites`);
      const adminBody = (await adminCreate.json()) as { error: string; details?: { capability?: string } };
      assert.equal(adminBody.error, "capability_denied");
      assert.equal(adminBody.details?.capability, "invites.manage");
    }
    const adminList = await request("/api/app/invites", adminCookie);
    assert.equal(adminList.status, 200, "admin may still view invites");

    const ownerGrantsAdmin = await request("/api/app/invites", ownerCookie, { method: "POST", body: JSON.stringify({ role: "admin", ttlHours: 24 }) });
    assert.equal(ownerGrantsAdmin.status, 201);

    // Defaults: role member, TTL 24h when omitted.
    const defaultInvite = await request("/api/app/invites", ownerCookie, { method: "POST", body: JSON.stringify({}) });
    assert.equal(defaultInvite.status, 201);
    const defaultBody = (await defaultInvite.json()) as { invite: { code: string; role?: string; expiresAt?: string } };
    const ttlMs = Date.parse(defaultBody.invite.expiresAt ?? "") - Date.now();
    assert.ok(ttlMs > 23 * 3_600_000 && ttlMs <= 24 * 3_600_000 + 5_000, `default TTL must be 24h, got ${ttlMs}`);

    const missingName = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: defaultBody.invite.code }),
    });
    assert.equal(missingName.status, 400);
    const blankName = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: defaultBody.invite.code, displayName: "   " }),
    });
    assert.equal(blankName.status, 400);

    const claim = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: defaultBody.invite.code, displayName: "Default Role" }),
    });
    assert.equal(claim.status, 200);
    const claimed = (await claim.json()) as { user: { role: string; displayName?: string } };
    assert.equal(claimed.user.role, "member");
    assert.equal(claimed.user.displayName, "Default Role");
    assert.equal((await request("/api/app/invites", ownerCookie)).status, 200);
    const listed = (await (await request("/api/app/invites", ownerCookie)).json()) as { invites: Array<{ id: string; role: string }> };
    assert.ok(listed.invites.some((invite) => invite.role === "member"));
    assert.equal(listed.invites.some((invite) => invite.role === "owner"), false);

    // Second claim of the same code fails.
    const second = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: defaultBody.invite.code, displayName: "Second" }),
    });
    assert.equal(second.status, 400);
    assert.equal(((await second.json()) as { error: string }).error, "invite_invalid");

    // Store-level single-use claim with distinct telegram ids.
    const owner = store.getUser(ownerId)!;
    const invite = store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "employee" });
    const first = store.redeemInvite(invite.code, "777000901", "First");
    assert.ok(first);
    const duplicate = store.redeemInvite(invite.code, "777000902", "Duplicate");
    assert.equal(duplicate, null);
    const users = store.listUsers(owner.tenantId).filter((u) => u.telegramId === "777000902");
    assert.equal(users.length, 0);
    // conversation-scoped invite still attaches membership exactly once
    const conv = store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", title: "Shared", kind: "group" });
    const scoped = store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "employee", conversationId: conv.id, conversationRole: "editor" });
    const joined = store.redeemInvite(scoped.code, "777000903", "Joined");
    assert.ok(joined);
    assert.equal(store.getConversationRole(conv.id, joined.id), "editor");
  });

  it("filters and paginates audit server-side", async () => {
    const owner = store.getUser(ownerId)!;
    for (let i = 0; i < 3; i += 1) {
      store.appendAudit({
        tenantId: owner.tenantId,
        userId: owner.id,
        action: "wave1.audit",
        targetType: "test",
        targetId: String(i),
        meta: { index: i },
      });
    }
    const first = await request("/api/app/audit?action=wave1.audit&limit=2", ownerCookie);
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as { entries: Array<{ id: number; action: string }>; hasMore: boolean; nextBeforeId?: number };
    assert.equal(firstBody.entries.length, 2);
    assert.equal(firstBody.hasMore, true);
    assert.ok(firstBody.nextBeforeId);

    const second = await request(`/api/app/audit?action=wave1.audit&limit=2&before=${firstBody.nextBeforeId}`, ownerCookie);
    assert.equal(second.status, 200);
    const secondBody = (await second.json()) as { entries: Array<{ id: number; action: string }>; hasMore: boolean };
    assert.equal(secondBody.entries.length, 1);
    assert.equal(secondBody.hasMore, false);
    assert.ok(secondBody.entries[0]!.id < firstBody.entries[1]!.id);

    const filtered = await request(
      `/api/app/audit?action=wave1.audit&userId=${owner.id}&from=2000-01-01T00:00:00.000Z&to=2999-01-01T00:00:00.000Z`,
      ownerCookie,
    );
    assert.equal(filtered.status, 200);
    const filteredBody = (await filtered.json()) as { entries: Array<{ action: string }> };
    assert.equal(filteredBody.entries.length, 3);
    assert.ok(filteredBody.entries.every((entry) => entry.action === "wave1.audit"));

    const invalid = await request("/api/app/audit?from=not-a-date", ownerCookie);
    assert.equal(invalid.status, 400);
    const invalidBody = (await invalid.json()) as { error: string };
    assert.equal(invalidBody.error, "validation_error");
  });
});
