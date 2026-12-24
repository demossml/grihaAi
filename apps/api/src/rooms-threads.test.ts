import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000111";
const MASTER = Buffer.alloc(32, 17);

describe("spaces, rooms and threads", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let ownerId = "";
  let spaceId = "";

  async function request(pathname: string, cookie: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: { Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  }

  async function inviteAndClaim(role: string, displayName: string): Promise<{ cookie: string; user: { id: string; role: string; tenantId: string } }> {
    const inviteRes = await request("/api/app/invites", ownerCookie, { method: "POST", body: JSON.stringify({ role, ttlHours: 24 }) });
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

  async function defaultSpaceId(): Promise<string> {
    const res = await request("/api/app/spaces", ownerCookie);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { spaces: Array<{ id: string }> };
    assert.ok(body.spaces[0]);
    return body.spaces[0].id;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-rooms-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const loginBody = (await login.json()) as { user: { id: string } };
    ownerId = loginBody.user.id;
    spaceId = await defaultSpaceId();
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("seeds built-in rooms and lets every space member see them", async () => {
    const template = await request(`/api/app/spaces/${spaceId}/room-templates`, ownerCookie, {
      method: "POST",
      body: JSON.stringify({ template: "business" }),
    });
    assert.equal(template.status, 200);
    const roomsRes = await request(`/api/app/spaces/${spaceId}/rooms`, ownerCookie);
    assert.equal(roomsRes.status, 200);
    const body = (await roomsRes.json()) as { rooms: Array<{ id: string; title: string; icon?: string; postingMode: string }> };
    assert.equal(body.rooms.length, 5);
    assert.equal(body.rooms.find((r) => r.title === "Общая комната")?.postingMode, "owners_only");
    assert.equal(body.rooms.find((r) => r.title === "Бариста")?.icon, "☕");

    const employee = await inviteAndClaim("employee", "Alice");
    const employeeList = await request(`/api/app/spaces/${spaceId}/rooms`, employee.cookie);
    assert.equal(employeeList.status, 200);
    const employeeBody = (await employeeList.json()) as { rooms: Array<{ id: string }> };
    assert.equal(employeeBody.rooms.length, 5);
  });

  it("creates threads inside a room without polluting the root timeline", async () => {
    const employee = await inviteAndClaim("employee", "Bob");
    const list = await request(`/api/app/spaces/${spaceId}/rooms`, employee.cookie);
    const listBody = (await list.json()) as { rooms: Array<{ id: string; title: string }> };
    const barista = listBody.rooms.find((c) => c.title === "Бариста");
    assert.ok(barista);

    const rootRes = await request(`/api/app/rooms/${barista.id}/messages`, employee.cookie, {
      method: "POST",
      body: JSON.stringify({ text: "Кто-нибудь пробовал новый эспрессо-профиль?" }),
    });
    assert.equal(rootRes.status, 202);
    const rootBody = (await rootRes.json()) as { message: { id: string; threadRootId?: string }; aiTriggered: boolean };
    assert.equal(rootBody.aiTriggered, false);
    assert.equal(rootBody.message.threadRootId, undefined);

    const replyRes = await request(`/api/app/rooms/${barista.id}/messages`, employee.cookie, {
      method: "POST",
      body: JSON.stringify({ text: "Да, вчера на вечерней смене.", replyToMessageId: rootBody.message.id }),
    });
    assert.equal(replyRes.status, 202);
    const replyBody = (await replyRes.json()) as { message: { id: string; threadRootId?: string; replyToMessageId?: string } };
    assert.equal(replyBody.message.threadRootId, rootBody.message.id);
    assert.equal(replyBody.message.replyToMessageId, rootBody.message.id);

    const nestedReply = await request(`/api/app/rooms/${barista.id}/messages`, employee.cookie, {
      method: "POST",
      body: JSON.stringify({ text: "Он показался кислее.", replyToMessageId: replyBody.message.id }),
    });
    assert.equal(nestedReply.status, 202);
    const nestedBody = (await nestedReply.json()) as { message: { threadRootId?: string } };
    assert.equal(nestedBody.message.threadRootId, rootBody.message.id);

    const timeline = await request(`/api/app/rooms/${barista.id}/messages?rootOnly=1`, employee.cookie);
    const timelineBody = (await timeline.json()) as { messages: Array<{ id: string; content: string; replyCount?: number }> };
    assert.equal(timelineBody.messages.length, 1);
    assert.equal(timelineBody.messages[0]?.id, rootBody.message.id);
    assert.equal(timelineBody.messages[0]?.replyCount, 2);

    const thread = await request(`/api/app/rooms/${barista.id}/messages/${rootBody.message.id}/thread`, employee.cookie);
    assert.equal(thread.status, 200);
    const threadBody = (await thread.json()) as { root: { id: string }; replies: Array<{ id: string; content: string }> };
    assert.equal(threadBody.root.id, rootBody.message.id);
    assert.equal(threadBody.replies.length, 2);
    assert.equal(threadBody.replies[0]?.id, replyBody.message.id);
  });

  it("restricts owners-only rooms to owner roots while keeping replies available", async () => {
    const employee = await inviteAndClaim("employee", "Carol");
    const list = await request(`/api/app/spaces/${spaceId}/rooms`, employee.cookie);
    const listBody = (await list.json()) as { rooms: Array<{ id: string; title: string }> };
    const general = listBody.rooms.find((c) => c.title === "Общая комната");
    assert.ok(general);

    const denied = await request(`/api/app/rooms/${general.id}/messages`, employee.cookie, {
      method: "POST",
      body: JSON.stringify({ text: "Хочу объявить что-то" }),
    });
    assert.equal(denied.status, 403);
    assert.equal(((await denied.json()) as { error: string }).error, "room_owners_only");

    const ownerRoot = await request(`/api/app/rooms/${general.id}/messages`, ownerCookie, {
      method: "POST",
      body: JSON.stringify({ text: "Завтра общая планёрка в 10:00" }),
    });
    assert.equal(ownerRoot.status, 202);
    const rootBody = (await ownerRoot.json()) as { message: { id: string } };

    const reply = await request(`/api/app/rooms/${general.id}/messages`, employee.cookie, {
      method: "POST",
      body: JSON.stringify({ text: "Приду", replyToMessageId: rootBody.message.id }),
    });
    assert.equal(reply.status, 202);
    assert.equal(((await reply.json()) as { message: { threadRootId?: string } }).message.threadRootId, rootBody.message.id);
  });

  it("allows space members to create private rooms visible only to their members", async () => {
    const employee = await inviteAndClaim("employee", "Dana");
    const created = await request(`/api/app/spaces/${spaceId}/rooms`, employee.cookie, {
      method: "POST",
      body: JSON.stringify({ title: "Меню", icon: "🍰", description: "Рецепты и заготовки", visibility: "members" }),
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { room: { id: string; icon?: string; description?: string; visibility: string } };
    assert.equal(createdBody.room.icon, "🍰");
    assert.equal(createdBody.room.description, "Рецепты и заготовки");
    assert.equal(createdBody.room.visibility, "members");

    const ownerRooms = await request(`/api/app/spaces/${spaceId}/rooms`, ownerCookie);
    const ownerBody = (await ownerRooms.json()) as { rooms: Array<{ id: string }> };
    assert.equal(ownerBody.rooms.some((r) => r.id === createdBody.room.id), false);
    const ownerRead = await request(`/api/app/rooms/${createdBody.room.id}/messages`, ownerCookie);
    assert.equal(ownerRead.status, 404);
  });

  it("deduplicates room root messages by Idempotency-Key", async () => {
    const employee = await inviteAndClaim("employee", "Frank");
    const list = await request(`/api/app/spaces/${spaceId}/rooms`, employee.cookie);
    const listBody = (await list.json()) as { rooms: Array<{ id: string; title: string }> };
    const equipment = listBody.rooms.find((c) => c.title === "Оборудование");
    assert.ok(equipment);
    const send = () => request(`/api/app/rooms/${equipment.id}/messages`, employee.cookie, {
      method: "POST",
      headers: { "Idempotency-Key": "room-equipment-1" },
      body: JSON.stringify({ text: "Кофемашина шумит при проливе" }),
    });
    const first = await send();
    const second = await send();
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    const firstBody = (await first.json()) as { message: { id: string } };
    const secondBody = (await second.json()) as { message: { id: string } };
    assert.equal(secondBody.message.id, firstBody.message.id);
    const timeline = await request(`/api/app/rooms/${equipment.id}/messages?rootOnly=1`, employee.cookie);
    const timelineBody = (await timeline.json()) as { messages: Array<{ id: string }> };
    assert.equal(timelineBody.messages.filter((m) => m.id === firstBody.message.id).length, 1);
  });

  it("keeps rooms read-only for viewers and notifies other members about room posts", async () => {
    const viewer = await inviteAndClaim("viewer", "Viewer");
    const list = await request(`/api/app/spaces/${spaceId}/rooms`, viewer.cookie);
    const listBody = (await list.json()) as { rooms: Array<{ id: string; title: string }> };
    const ideas = listBody.rooms.find((c) => c.title === "Идеи и предложения");
    assert.ok(ideas);

    const read = await request(`/api/app/rooms/${ideas.id}/messages?rootOnly=1`, viewer.cookie);
    assert.equal(read.status, 200);

    const write = await request(`/api/app/rooms/${ideas.id}/messages`, viewer.cookie, { method: "POST", body: JSON.stringify({ text: "Идея" }) });
    assert.equal(write.status, 403);
    assert.equal(((await write.json()) as { error: string }).error, "conversation_read_only");

    const employee = await inviteAndClaim("employee", "Eve");
    const posted = await request(`/api/app/rooms/${ideas.id}/messages`, employee.cookie, {
      method: "POST",
      body: JSON.stringify({ text: "Предлагаю добавить сезонный напиток" }),
    });
    assert.equal(posted.status, 202);
    const postedBody = (await posted.json()) as { message: { id: string } };

    const notifications = store.listNotifications(store.getUser(ownerId)!.tenantId, ownerId);
    const roomNotice = notifications.find((n) => n.kind === "chat" && n.idempotencyKey.startsWith(`chat:${postedBody.message.id}:`));
    assert.ok(roomNotice);
    assert.match(roomNotice.payload.title, /Идеи и предложения/);
    assert.match(roomNotice.payload.body, /сезонный напиток/);
    assert.ok(roomNotice.payload.url?.includes(`room=${ideas.id}`));
  });
});
