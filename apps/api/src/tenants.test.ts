import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime } from "./app/index.js";

const OWNER_TG = "777000111";

async function setup(): Promise<{
  home: string;
  store: ReturnType<typeof openSecretaryStore>;
  app: Hono;
  ownerCookie: string;
  ownerId: string;
  cleanup: () => void;
}> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-tenants-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 121), voiceDir: path.join(home, "voice") } });
  const app = new Hono().route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const ownerCookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return {
    home,
    store,
    app,
    ownerCookie,
    ownerId: store.getUserByTelegramId(OWNER_TG)!.id,
    cleanup: () => {
      delete process.env.GRIHA_TENANT_MAX_USERS;
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

async function makeTenantOwner(ctx: Awaited<ReturnType<typeof setup>>, tenantId: string, telegramId: string): Promise<{ cookie: string; userId: string }> {
  const user = ctx.store.createUser({ tenantId, telegramId, displayName: `Owner ${tenantId}`, role: "owner" });
  const session = ctx.store.createSession(user.id);
  return { cookie: `griha_app_session=${session.token}`, userId: user.id };
}

describe("multi-tenant isolation and quotas (R-45)", () => {
  it("tenant A cannot read tenant B conversations, messages, attachments, memory, members or usage", async () => {
    const ctx = await setup();
    try {
      const ownerA = ctx.store.getUser(ctx.ownerId)!;
      const convA = ctx.store.createConversation({ tenantId: ownerA.tenantId, userId: ownerA.id, channel: "pwa", kind: "group", title: "A private" });
      ctx.store.appendMessage({ conversationId: convA.id, role: "user", authorId: ownerA.id, content: "секрет A" });
      ctx.store.addMemory({ tenantId: ownerA.tenantId, userId: ownerA.id, kind: "fact", text: "Память A" });
      ctx.store.recordUsage({ tenantId: ownerA.tenantId, userId: ownerA.id, inputTokens: 77, outputTokens: 3, costUsd: 0.01 });
      const filePath = path.join(ctx.home, "a.txt");
      fs.writeFileSync(filePath, "файл A");
      const attachmentA = ctx.store.createAttachment({ tenantId: ownerA.tenantId, userId: ownerA.id, name: "a.txt", mime: "text/plain", kind: "text", sizeBytes: 6, path: filePath });

      const tenantB = await makeTenantOwner(ctx, "tenant_b", "777000999");

      const chat = await ctx.app.request(`/api/app/chat/${convA.id}/messages`, { headers: { Cookie: tenantB.cookie } });
      assert.equal(chat.status, 404, "foreign conversation is invisible");
      const write = await ctx.app.request(`/api/app/chat/${convA.id}/messages`, { method: "POST", headers: { Cookie: tenantB.cookie, "Content-Type": "application/json" }, body: JSON.stringify({ text: "взлом" }) });
      assert.equal(write.status, 404);
      const attachment = await ctx.app.request(`/api/app/attachments/${attachmentA.id}`, { headers: { Cookie: tenantB.cookie } });
      assert.equal(attachment.status, 404, "foreign attachment is invisible");
      const memory = await ctx.app.request("/api/app/memory", { headers: { Cookie: tenantB.cookie } });
      const memoryItems = ((await memory.json()) as { items: Array<{ text: string }> }).items;
      assert.equal(memoryItems.some((item) => item.text.includes("Память A")), false, "foreign memory is invisible");
      const members = await ctx.app.request("/api/app/members", { headers: { Cookie: tenantB.cookie } });
      const memberRows = ((await members.json()) as { members: Array<{ id: string }> }).members;
      assert.equal(memberRows.some((member) => member.id === ownerA.id), false, "tenant member list is scoped");
      const usage = await ctx.app.request("/api/app/usage", { headers: { Cookie: tenantB.cookie } });
      const usageBody = (await usage.json()) as { usage: { today: { totalTokens: number } } };
      assert.equal(usageBody.usage.today.totalTokens, 0, "usage is per tenant/user");

      // Grants cannot cross tenants either: owner B cannot grant access to tenant A's conversation.
      const subjectB = ctx.store.createUser({ tenantId: "tenant_b", telegramId: "777000998", displayName: "Emp B", role: "employee" });
      const grant = await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: tenantB.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "chat", resourceId: convA.id, subjectUserId: subjectB.id, permission: "read" }),
      });
      assert.equal(grant.status, 404, "foreign conversation cannot be granted");
      const memoryGrant = await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: tenantB.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "memory", resourceId: ownerA.id, subjectUserId: subjectB.id, permission: "read" }),
      });
      assert.equal(memoryGrant.status, 404, "foreign memory owner cannot be granted");
      // Owner A still sees everything.
      const own = await ctx.app.request(`/api/app/chat/${convA.id}/messages`, { headers: { Cookie: ctx.ownerCookie } });
      assert.equal(own.status, 200);
    } finally {
      ctx.cleanup();
    }
  });

  it("enforces the per-tenant user quota on invite claims (invite-only stays default)", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUser(ctx.ownerId)!;
      assert.equal(ctx.store.tenantUserCount(owner.tenantId), 1);
      process.env.GRIHA_TENANT_MAX_USERS = "2";

      const invite1 = ctx.store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "employee" });
      const claim1 = await ctx.app.request("/api/app/auth/invite/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: invite1.code, displayName: "One" }) });
      assert.equal(claim1.status, 200, "second user fits the quota");
      assert.equal(ctx.store.tenantUserCount(owner.tenantId), 2);

      const invite2 = ctx.store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "employee" });
      const claim2 = await ctx.app.request("/api/app/auth/invite/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: invite2.code, displayName: "Two" }) });
      assert.equal(claim2.status, 429);
      const quotaBody = (await claim2.json()) as { error: string; limit: number };
      assert.equal(quotaBody.error, "tenant_user_quota_exceeded");
      assert.equal(quotaBody.limit, 2);
      assert.equal(ctx.store.tenantUserCount(owner.tenantId), 2, "no user is created over the quota");
      // The invite is still usable after the quota is raised / another tenant is not affected.
      const peek = ctx.store.peekInvite(invite2.code);
      assert.equal(peek?.valid, true, "rejected claim must not consume the invite");
      process.env.GRIHA_TENANT_MAX_USERS = "0";
      const claim3 = await ctx.app.request("/api/app/auth/invite/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: invite2.code, displayName: "Two" }) });
      assert.equal(claim3.status, 200, "quota 0 = unlimited");
    } finally {
      ctx.cleanup();
    }
  });

  it("redeemInvite enforces the tenant quota inside the transaction", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUser(ctx.ownerId)!;
      ctx.store.createUser({ tenantId: owner.tenantId, telegramId: "777000222", displayName: "Second", role: "employee" });
      assert.equal(ctx.store.tenantUserCount(owner.tenantId), 2);
      process.env.GRIHA_TENANT_MAX_USERS = "2";
      const inv = ctx.store.createInvite({ tenantId: owner.tenantId, createdBy: owner.id, role: "employee" });
      const result = ctx.store.redeemInvite(inv.code, null, "Overflow", { maxUsers: 2 });
      assert.equal(result, null);
      assert.equal(ctx.store.tenantUserCount(owner.tenantId), 2);
      assert.equal(ctx.store.peekInvite(inv.code)?.valid, true);
    } finally {
      ctx.cleanup();
    }
  });
});
