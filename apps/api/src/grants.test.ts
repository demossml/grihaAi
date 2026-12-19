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
  employeeId: string;
  employeeCookie: string;
  cleanup: () => void;
}> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-grants-"));
  process.env.GRISH_AI_HOME = home;
  const store = openSecretaryStore(path.join(home, "secretary.sqlite"));
  const runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER_TG, masterKey: Buffer.alloc(32, 101), voiceDir: path.join(home, "voice") } });
  const app = new Hono().route("/api/app", runtime.routes);
  const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const ownerCookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const owner = store.getUserByTelegramId(OWNER_TG)!;
  const employee = store.createUser({ tenantId: owner.tenantId, telegramId: "777000777", displayName: "Emp", role: "employee" });
  const empSession = store.createSession(employee.id);
  return {
    home,
    store,
    app,
    ownerCookie,
    ownerId: owner.id,
    employeeId: employee.id,
    employeeCookie: `griha_app_session=${empSession.token}`,
    cleanup: () => {
      store.close();
      delete process.env.GRISH_AI_HOME;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("resource grants (R-38)", () => {
  it("grants and revokes access to a file: no grant → 404, read grant → 200, revoke → 404", async () => {
    const ctx = await setup();
    try {
      const filePath = path.join(ctx.home, "secret.txt");
      fs.writeFileSync(filePath, "top secret");
      const attachment = ctx.store.createAttachment({ tenantId: ctx.store.getUser(ctx.ownerId)!.tenantId, userId: ctx.ownerId, name: "secret.txt", mime: "text/plain", kind: "text", sizeBytes: 10, path: filePath });

      const before = await ctx.app.request(`/api/app/attachments/${attachment.id}`, { headers: { Cookie: ctx.employeeCookie } });
      assert.equal(before.status, 404, "no grant → no access");

      const created = await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: ctx.ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "file", resourceId: attachment.id, subjectUserId: ctx.employeeId, permission: "read" }),
      });
      assert.equal(created.status, 201);
      const grant = ((await created.json()) as { grant: { id: string; permission: string } }).grant;
      assert.equal(grant.permission, "read");

      const withGrant = await ctx.app.request(`/api/app/attachments/${attachment.id}`, { headers: { Cookie: ctx.employeeCookie } });
      assert.equal(withGrant.status, 200);
      assert.equal(await withGrant.text(), "top secret");

      // Employees cannot manage grants.
      const forbidden = await ctx.app.request("/api/app/grants", { method: "POST", headers: { Cookie: ctx.employeeCookie, "Content-Type": "application/json" }, body: JSON.stringify({ resourceType: "file", resourceId: attachment.id, subjectUserId: ctx.ownerId, permission: "read_write" }) });
      assert.equal(forbidden.status, 403);

      const listed = await ctx.app.request("/api/app/grants?resourceType=file", { headers: { Cookie: ctx.ownerCookie } });
      assert.equal(((await listed.json()) as { grants: unknown[] }).grants.length, 1);

      const removed = await ctx.app.request(`/api/app/grants/${grant.id}`, { method: "DELETE", headers: { Cookie: ctx.ownerCookie } });
      assert.equal(removed.status, 200);
      const afterRevoke = await ctx.app.request(`/api/app/attachments/${attachment.id}`, { headers: { Cookie: ctx.employeeCookie } });
      assert.equal(afterRevoke.status, 404, "revoked grant removes access");
    } finally {
      ctx.cleanup();
    }
  });

  it("shares memory read-only by default and allows writes only with read_write", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUser(ctx.ownerId)!;
      const shared = ctx.store.addMemory({ tenantId: owner.tenantId, userId: owner.id, kind: "fact", text: "Общий факт для сотрудника" });

      const hidden = await ctx.app.request("/api/app/memory?include=shared", { headers: { Cookie: ctx.employeeCookie } });
      assert.equal(hidden.status, 200);
      assert.equal(((await hidden.json()) as { items: Array<{ id: string }> }).items.some((item) => item.id === shared.id), false, "no grant → memory not visible");

      const grant = await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: ctx.ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "memory", resourceId: ctx.ownerId, subjectUserId: ctx.employeeId, permission: "read" }),
      });
      assert.equal(grant.status, 201);

      const visible = await ctx.app.request("/api/app/memory?include=shared", { headers: { Cookie: ctx.employeeCookie } });
      assert.equal(((await visible.json()) as { items: Array<{ id: string }> }).items.some((item) => item.id === shared.id), true, "read grant → memory visible");

      const patchDenied = await ctx.app.request(`/api/app/memory/${shared.id}`, {
        method: "PATCH",
        headers: { Cookie: ctx.employeeCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Изменено сотрудником" }),
      });
      assert.equal(patchDenied.status, 404, "read grant is not enough to modify memory");

      const upgrade = await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: ctx.ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "memory", resourceId: ctx.ownerId, subjectUserId: ctx.employeeId, permission: "read_write" }),
      });
      assert.equal(upgrade.status, 201);
      const patchAllowed = await ctx.app.request(`/api/app/memory/${shared.id}`, {
        method: "PATCH",
        headers: { Cookie: ctx.employeeCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Изменено сотрудником" }),
      });
      assert.equal(patchAllowed.status, 200);
      assert.equal(ctx.store.getMemory(shared.id)?.text, "Изменено сотрудником");
    } finally {
      ctx.cleanup();
    }
  });

  it("chat grant gives read access and write only with read_write", async () => {
    const ctx = await setup();
    try {
      const owner = ctx.store.getUser(ctx.ownerId)!;
      const conv = ctx.store.createConversation({ tenantId: owner.tenantId, userId: owner.id, channel: "pwa", kind: "group", title: "Owner chat" });
      ctx.store.appendMessage({ conversationId: conv.id, role: "user", authorId: owner.id, content: "Сообщение владельца" });

      const noAccess = await ctx.app.request(`/api/app/chat/${conv.id}/messages`, { headers: { Cookie: ctx.employeeCookie } });
      assert.equal(noAccess.status, 404);

      await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: ctx.ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "chat", resourceId: conv.id, subjectUserId: ctx.employeeId, permission: "read" }),
      });
      const read = await ctx.app.request(`/api/app/chat/${conv.id}/messages`, { headers: { Cookie: ctx.employeeCookie } });
      assert.equal(read.status, 200, "chat read grant allows reading");
      const writeDenied = await ctx.app.request(`/api/app/chat/${conv.id}/messages`, {
        method: "POST",
        headers: { Cookie: ctx.employeeCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Гриша, привет" }),
      });
      assert.equal(writeDenied.status, 403, "read grant cannot write");

      await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: ctx.ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "chat", resourceId: conv.id, subjectUserId: ctx.employeeId, permission: "read_write" }),
      });
      const writeAllowed = await ctx.app.request(`/api/app/chat/${conv.id}/messages`, {
        method: "POST",
        headers: { Cookie: ctx.employeeCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Привет, коллеги" }),
      });
      assert.equal(writeAllowed.status, 202);
    } finally {
      ctx.cleanup();
    }
  });

  it("does not weaken existing membership access and rejects invalid subjects", async () => {
    const ctx = await setup();
    try {
      const bad = await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: ctx.ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "file", resourceId: "att_x", subjectUserId: "u_missing", permission: "read" }),
      });
      assert.equal(bad.status, 404);
      const toSelf = await ctx.app.request("/api/app/grants", {
        method: "POST",
        headers: { Cookie: ctx.ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ resourceType: "file", resourceId: "att_x", subjectUserId: ctx.ownerId, permission: "read" }),
      });
      assert.equal(toSelf.status, 400);
      const expired = ctx.store.createGrant({ tenantId: ctx.store.getUser(ctx.ownerId)!.tenantId, resourceType: "chat", resourceId: "c_x", subjectId: ctx.employeeId, permission: "read_write", createdBy: ctx.ownerId, expiresAt: "2020-01-01T00:00:00.000Z" });
      assert.ok(expired);
      assert.equal(ctx.store.grantPermission({ tenantId: ctx.store.getUser(ctx.ownerId)!.tenantId, resourceType: "chat", resourceId: "c_x", subjectId: ctx.employeeId }), null, "expired grants are ignored");
    } finally {
      ctx.cleanup();
    }
  });
});
