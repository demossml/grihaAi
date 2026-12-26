import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 13);

describe("shared workspace chats and permissions", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";

  async function loginDev(): Promise<string> {
    const res = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    return res.headers.get("set-cookie")?.split(";")[0] ?? "";
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-shared-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    ownerCookie = await loginDev();
  });

  after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("shares a conversation via invite, preserves private chats and enforces view-only", async () => {
    const create = await app.request("/api/app/chat", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Общий проект", visibility: "shared" }),
    });
    assert.equal(create.status, 200);
    const createBody: unknown = await create.json();
    assert.ok(createBody && typeof createBody === "object" && "conversation" in createBody && createBody.conversation && typeof createBody.conversation === "object" && "id" in createBody.conversation && typeof createBody.conversation.id === "string");
    const conversationId = createBody.conversation.id;

    const editorInviteRes = await app.request("/api/app/invites", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, role: "employee", conversationRole: "editor", ttlHours: 24 }),
    });
    assert.equal(editorInviteRes.status, 201);
    const editorInviteBody: unknown = await editorInviteRes.json();
    assert.ok(editorInviteBody && typeof editorInviteBody === "object" && "invite" in editorInviteBody && editorInviteBody.invite && typeof editorInviteBody.invite === "object" && "code" in editorInviteBody.invite && typeof editorInviteBody.invite.code === "string");
    const editorCookieRes = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: editorInviteBody.invite.code, displayName: "Alice" }),
    });
    assert.equal(editorCookieRes.status, 200);
    const editorCookie = editorCookieRes.headers.get("set-cookie")?.split(";")[0] ?? "";

    const viewerInviteRes = await app.request("/api/app/invites", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, role: "employee", conversationRole: "viewer", ttlHours: 24 }),
    });
    const viewerInviteBody: unknown = await viewerInviteRes.json();
    assert.ok(viewerInviteBody && typeof viewerInviteBody === "object" && "invite" in viewerInviteBody && viewerInviteBody.invite && typeof viewerInviteBody.invite === "object" && "code" in viewerInviteBody.invite && typeof viewerInviteBody.invite.code === "string");
    const viewerCookieRes = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: viewerInviteBody.invite.code, displayName: "Bob" }),
    });
    assert.equal(viewerCookieRes.status, 200);
    const viewerCookie = viewerCookieRes.headers.get("set-cookie")?.split(";")[0] ?? "";

    const list = await app.request("/api/app/chat", { headers: { Cookie: editorCookie } });
    const listBody: unknown = await list.json();
    assert.ok(listBody && typeof listBody === "object" && "conversations" in listBody && Array.isArray(listBody.conversations));
    assert.ok(listBody.conversations.some((c: unknown) => c && typeof c === "object" && "id" in c && c.id === conversationId));

    const sent = await app.request(`/api/app/chat/${conversationId}/messages`, {
      method: "POST",
      headers: { Cookie: editorCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Привет всем" }),
    });
    assert.equal(sent.status, 202);
    const messages = await app.request(`/api/app/chat/${conversationId}/messages`, { headers: { Cookie: ownerCookie } });
    const messagesBody: unknown = await messages.json();
    assert.ok(messagesBody && typeof messagesBody === "object" && "messages" in messagesBody && Array.isArray(messagesBody.messages));
    const userMessage: unknown = messagesBody.messages.find((m: unknown) => m && typeof m === "object" && "authorName" in m && m.authorName === "Alice");
    assert.ok(userMessage);

    const blocked = await app.request(`/api/app/chat/${conversationId}/messages`, {
      method: "POST",
      headers: { Cookie: viewerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Попытка записи" }),
    });
    assert.equal(blocked.status, 403);
    const read = await app.request(`/api/app/chat/${conversationId}/messages`, { headers: { Cookie: viewerCookie } });
    assert.equal(read.status, 200);

    const privateConv = await app.request("/api/app/chat", {
      method: "POST",
      headers: { Cookie: editorCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Личное Alice" }),
    });
    const privateBody: unknown = await privateConv.json();
    assert.ok(privateBody && typeof privateBody === "object" && "conversation" in privateBody && privateBody.conversation && typeof privateBody.conversation === "object" && "id" in privateBody.conversation && typeof privateBody.conversation.id === "string");
    const hidden = await app.request(`/api/app/chat/${privateBody.conversation.id}/messages`, { headers: { Cookie: ownerCookie } });
    assert.equal(hidden.status, 404);

    const sharedTaskRes = await app.request("/api/app/tasks", {
      method: "POST",
      headers: { Cookie: editorCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Общая задача", conversationId }),
    });
    assert.equal(sharedTaskRes.status, 200);
    const sharedTaskBody: unknown = await sharedTaskRes.json();
    assert.ok(sharedTaskBody && typeof sharedTaskBody === "object" && "task" in sharedTaskBody && sharedTaskBody.task && typeof sharedTaskBody.task === "object" && "id" in sharedTaskBody.task && typeof sharedTaskBody.task.id === "string");
    const sharedTaskId = sharedTaskBody.task.id;
    const ownerTasks = await app.request("/api/app/tasks", { headers: { Cookie: ownerCookie } });
    const ownerTasksBody: unknown = await ownerTasks.json();
    assert.ok(ownerTasksBody && typeof ownerTasksBody === "object" && "tasks" in ownerTasksBody && Array.isArray(ownerTasksBody.tasks));
    assert.ok(ownerTasksBody.tasks.some((task: unknown) => task && typeof task === "object" && "id" in task && task.id === sharedTaskId));
    const viewerPatch = await app.request(`/api/app/tasks/${sharedTaskId}`, {
      method: "PATCH",
      headers: { Cookie: viewerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    assert.equal(viewerPatch.status, 404);
    const ownerPatch = await app.request(`/api/app/tasks/${sharedTaskId}`, {
      method: "PATCH",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "done" }),
    });
    assert.equal(ownerPatch.status, 200);

    const members = await app.request("/api/app/members", { headers: { Cookie: ownerCookie } });
    assert.equal(members.status, 200);
    const membersBody: unknown = await members.json();
    assert.ok(membersBody && typeof membersBody === "object" && "members" in membersBody && Array.isArray(membersBody.members));
    assert.ok(membersBody.members.length >= 3);
  });
});
