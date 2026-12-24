import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000222";
const MASTER = Buffer.alloc(32, 31);

describe("spaces and rooms business logic", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let ownerId = "";
  let defaultSpace = "";

  async function request(pathname: string, cookie: string, init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: { Cookie: cookie, ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  }

  async function claim(role: string, displayName: string): Promise<{ cookie: string; id: string }> {
    const owner = store.getUser(ownerId)!;
    const user = store.createUser({ tenantId: owner.tenantId, displayName, role: role as "owner" | "admin" | "employee" | "member" | "viewer" });
    const session = store.createSession(user.id);
    return { cookie: `griha_app_session=${session.token}`, id: user.id };
  }

  async function createRoom(cookie: string, body: Record<string, unknown>, space = defaultSpace): Promise<{ id: string; spaceId: string }> {
    const res = await request(`/api/app/spaces/${space}/rooms`, cookie, { method: "POST", body: JSON.stringify(body) });
    assert.equal(res.status, 201);
    const parsed = (await res.json()) as { room: { id: string; spaceId: string } };
    return parsed.room;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-spaces-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER, attachmentsDir: path.join(home, "attachments") } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    ownerId = ((await login.json()) as { user: { id: string } }).user.id;
    const spaces = await request("/api/app/spaces", ownerCookie);
    defaultSpace = ((await spaces.json()) as { spaces: Array<{ id: string }> }).spaces[0]!.id;
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("creates spaces, rooms and enforces space roles", async () => {
    const created = await request("/api/app/spaces", ownerCookie, { method: "POST", body: JSON.stringify({ name: "Семья", kind: "family", icon: "🏠", withDefaultRooms: true }) });
    assert.equal(created.status, 201);
    const space = ((await created.json()) as { space: { id: string; name: string; kind: string } }).space;
    assert.equal(space.kind, "family");
    const roomsRes = await request(`/api/app/spaces/${space.id}/rooms`, ownerCookie);
    const rooms = ((await roomsRes.json()) as { rooms: Array<{ title: string }> }).rooms;
    assert.ok(rooms.some((r) => r.title === "Семейная комната"));

    const viewer = await claim("viewer", "Viewer");
    const denied = await request(`/api/app/spaces/${space.id}/rooms`, viewer.cookie, { method: "POST", body: JSON.stringify({ title: "Нельзя" }) });
    assert.equal(denied.status, 403);
    assert.equal(((await denied.json()) as { error: string }).error, "conversation_read_only");

    const employee = await claim("employee", "Editor");
    const allowed = await createRoom(employee.cookie, { title: "Сотрудник может" });
    assert.ok(allowed.id);
  });

  it("isolates private rooms and grants space visibility to non-guest members only", async () => {
    const employee = await claim("employee", "Private member");
    const outsider = await claim("employee", "Outsider");
    const privateRoom = await createRoom(employee.cookie, { title: "Приватная", visibility: "members" });
    const denied = await request(`/api/app/rooms/${privateRoom.id}/messages`, outsider.cookie);
    assert.equal(denied.status, 404);

    const spaceRoom = await createRoom(employee.cookie, { title: "Для пространства", visibility: "space" });
    const allowed = await request(`/api/app/rooms/${spaceRoom.id}/messages`, outsider.cookie);
    assert.equal(allowed.status, 200);

    const invRes = await request(`/api/app/rooms/${privateRoom.id}/invites`, employee.cookie, { method: "POST", body: JSON.stringify({ role: "viewer" }) });
    assert.equal(invRes.status, 201);
    const inv = (await invRes.json()) as { token: string; url: string };
    const guest = await claim("employee", "Guest");
    const accepted = await request(`/api/app/room-invites/${inv.token}/accept`, guest.cookie, { method: "POST", body: "{}" });
    assert.equal(accepted.status, 200);
    const acceptedBody = (await accepted.json()) as { room: { id: string }; spaceMembershipCreated: boolean; alreadyMember: boolean };
    assert.equal(acceptedBody.spaceMembershipCreated, false);
    assert.equal(acceptedBody.alreadyMember, false);
    const read = await request(`/api/app/rooms/${privateRoom.id}/messages`, guest.cookie);
    assert.equal(read.status, 200);
    const write = await request(`/api/app/rooms/${privateRoom.id}/messages`, guest.cookie, { method: "POST", body: JSON.stringify({ text: "Нельзя" }) });
    assert.equal(write.status, 403);
    const again = await request(`/api/app/room-invites/${inv.token}/accept`, guest.cookie, { method: "POST", body: "{}" });
    assert.equal(again.status, 410);
    assert.equal(((await again.json()) as { error: string }).error, "room_invite_invalid");

    const second = await claim("employee", "Second guest");
    const reused = await request(`/api/app/room-invites/${inv.token}/accept`, second.cookie, { method: "POST", body: "{}" });
    assert.equal(reused.status, 410);
    assert.equal(((await reused.json()) as { error: string }).error, "room_invite_invalid");
  });

  it("creates one direct room per pair and rejects third members", async () => {
    const a = await claim("employee", "Direct A");
    const b = await claim("employee", "Direct B");
    const c = await claim("employee", "Direct C");
    const first = await request(`/api/app/spaces/${defaultSpace}/direct`, a.cookie, { method: "POST", body: JSON.stringify({ userId: b.id }) });
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as { room: { id: string; type: string }; created: boolean };
    assert.equal(firstBody.created, true);
    assert.equal(firstBody.room.type, "direct");
    const second = await request(`/api/app/spaces/${defaultSpace}/direct`, b.cookie, { method: "POST", body: JSON.stringify({ userId: a.id }) });
    assert.equal(second.status, 200);
    const secondBody = (await second.json()) as { room: { id: string }; created: boolean };
    assert.equal(secondBody.created, false);
    assert.equal(secondBody.room.id, firstBody.room.id);
    const third = await request(`/api/app/rooms/${firstBody.room.id}/members`, a.cookie, { method: "POST", body: JSON.stringify({ userId: c.id, role: "editor" }) });
    assert.equal(third.status, 409);
    assert.equal(((await third.json()) as { error: string }).error, "direct_member_limit");
  });

  it("protects the last room owner and archives direct rooms on leave", async () => {
    const owner = await claim("employee", "Owner room");
    const member = await claim("employee", "Member room");
    const room = await createRoom(owner.cookie, { title: "Владелец", memberIds: [member.id] });
    const selfLeave = await request(`/api/app/rooms/${room.id}/leave`, owner.cookie, { method: "POST", body: "{}" });
    assert.equal(selfLeave.status, 409);
    const removeSelf = await request(`/api/app/rooms/${room.id}/members/${owner.id}`, owner.cookie, { method: "DELETE" });
    assert.equal(removeSelf.status, 409);
    const addSecond = await request(`/api/app/rooms/${room.id}/members/${member.id}`, owner.cookie, { method: "PATCH", body: JSON.stringify({ role: "owner" }) });
    assert.equal(addSecond.status, 200);
    const leaveNow = await request(`/api/app/rooms/${room.id}/leave`, owner.cookie, { method: "POST", body: "{}" });
    assert.equal(leaveNow.status, 200);

    const d1 = await claim("employee", "Direct owner");
    const d2 = await claim("employee", "Direct other");
    const direct = await request(`/api/app/spaces/${defaultSpace}/direct`, d1.cookie, { method: "POST", body: JSON.stringify({ userId: d2.id }) });
    const directId = ((await direct.json()) as { room: { id: string } }).room.id;
    const left = await request(`/api/app/rooms/${directId}/leave`, d1.cookie, { method: "POST", body: "{}" });
    assert.equal(left.status, 200);
    assert.equal(((await left.json()) as { archived?: boolean }).archived, true);
    const afterLeave = await request(`/api/app/rooms/${directId}/messages`, d1.cookie);
    assert.equal(afterLeave.status, 404);
  });

  it("removes room access when a member leaves the space", async () => {
    const owner = await claim("employee", "Space owner");
    const member = await claim("employee", "Space member");
    const spaceRes = await request("/api/app/spaces", owner.cookie, { method: "POST", body: JSON.stringify({ name: "Команда", kind: "business" }) });
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    const add = await request(`/api/app/spaces/${spaceId}/members`, owner.cookie, { method: "POST", body: JSON.stringify({ userId: member.id, role: "member" }) });
    assert.equal(add.status, 201);
    const room = await createRoom(owner.cookie, { title: "Общая", visibility: "space" }, spaceId);
    const read = await request(`/api/app/rooms/${room.id}/messages`, member.cookie);
    assert.equal(read.status, 200);
    const remove = await request(`/api/app/spaces/${spaceId}/members/${member.id}`, owner.cookie, { method: "DELETE" });
    assert.equal(remove.status, 200);
    const denied = await request(`/api/app/rooms/${room.id}/messages`, member.cookie);
    assert.equal(denied.status, 404);
  });

  it("gates room attachments by room membership and uploader", async () => {
    const a = await claim("employee", "Attach A");
    const b = await claim("employee", "Attach B");
    const c = await claim("employee", "Attach C");
    const room = await createRoom(a.cookie, { title: "Файлы", memberIds: [b.id], visibility: "members" });
    const form = new FormData();
    form.append("file", new File(["secret file"], "secret.txt", { type: "text/plain" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: a.cookie }, body: form });
    assert.equal(upload.status, 201);
    const attId = ((await upload.json()) as { attachment: { id: string } }).attachment.id;
    const pendingOther = await request(`/api/app/attachments/${attId}`, b.cookie);
    assert.equal(pendingOther.status, 404);
    const pendingUploader = await request(`/api/app/attachments/${attId}`, a.cookie);
    assert.equal(pendingUploader.status, 200);
    const sent = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Файл", attachments: [{ id: attId }] }) });
    assert.equal(sent.status, 202);
    const memberRead = await request(`/api/app/attachments/${attId}`, b.cookie);
    assert.equal(memberRead.status, 200);
    const outsiderRead = await request(`/api/app/attachments/${attId}`, c.cookie);
    assert.equal(outsiderRead.status, 404);
    const del = await request(`/api/app/attachments/${attId}`, a.cookie, { method: "DELETE" });
    assert.equal(del.status, 409);
  });

  it("respects AI modes and thread-scoped turns", async () => {
    const a = await claim("employee", "AI A");
    const room = await createRoom(a.cookie, { title: "Гриша", aiMode: "off" });
    const off = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Гриша, привет" }) });
    assert.equal(((await off.json()) as { aiTriggered: boolean }).aiTriggered, false);
    const patch = await request(`/api/app/rooms/${room.id}`, a.cookie, { method: "PATCH", body: JSON.stringify({ aiMode: "always" }) });
    assert.equal(patch.status, 200);
    const root = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Привет" }) });
    const rootBody = (await root.json()) as { aiTriggered: boolean; turnId: string; message: { id: string } };
    assert.equal(rootBody.aiTriggered, true);
    const reply = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Уточнение", replyToMessageId: rootBody.message.id }) });
    assert.equal(reply.status, 202);
    const turns = store.listTurns(room.id, 10);
    assert.ok(turns.length >= 2);
    assert.equal(turns[0]?.threadRootId, rootBody.message.id);
  });

  it("adds an external invitee as a guest of the space with access only to the invited room", async () => {
    const owner = await claim("employee", "Guest space owner");
    const spaceRes = await request("/api/app/spaces", owner.cookie, { method: "POST", body: JSON.stringify({ name: "Гости", kind: "business" }) });
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    const room = await createRoom(owner.cookie, { title: "Для гостя", visibility: "members" }, spaceId);
    const other = await createRoom(owner.cookie, { title: "Другая", visibility: "members" }, spaceId);
    const invRes = await request(`/api/app/rooms/${room.id}/invites`, owner.cookie, { method: "POST", body: JSON.stringify({ role: "editor" }) });
    const inv = (await invRes.json()) as { token: string };
    const outsider = store.createUser({ tenantId: store.getUser(ownerId)!.tenantId, displayName: "External", role: "employee" });
    const session = store.createSession(outsider.id);
    const cookie = `griha_app_session=${session.token}`;
    const accepted = await request(`/api/app/room-invites/${inv.token}/accept`, cookie, { method: "POST", body: "{}" });
    assert.equal(accepted.status, 200);
    const body = (await accepted.json()) as { spaceMembershipCreated: boolean };
    assert.equal(body.spaceMembershipCreated, true);
    assert.equal(store.getSpaceMembership(spaceId, outsider.id)?.role, "guest");
    assert.equal((await request(`/api/app/rooms/${room.id}/messages`, cookie)).status, 200);
    assert.equal((await request(`/api/app/rooms/${other.id}/messages`, cookie)).status, 404);
    const members = await request(`/api/app/spaces/${spaceId}/members`, cookie);
    assert.equal(members.status, 403);
  });

  it("sends mention-only notifications and rejects revoked invites", async () => {
    const a = await claim("employee", "Mention A");
    const b = await claim("employee", "Mention B");
    const room = await createRoom(a.cookie, { title: "Упоминания", memberIds: [b.id] });
    await request(`/api/app/rooms/${room.id}/notification-settings`, b.cookie, { method: "PATCH", body: JSON.stringify({ mode: "mentions" }) });
    const plain = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Без упоминания" }) });
    const plainId = ((await plain.json()) as { message: { id: string } }).message.id;
    assert.equal(store.listNotifications(store.getUser(b.id)!.tenantId, b.id).some((n) => n.idempotencyKey.startsWith(`chat:${plainId}:`)), false);
    const mentioned = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Привет", mentionedUserIds: [b.id] }) });
    assert.equal(mentioned.status, 202);
    const mentionedId = ((await mentioned.json()) as { message: { id: string } }).message.id;
    assert.equal(store.listNotifications(store.getUser(b.id)!.tenantId, b.id).some((n) => n.idempotencyKey.startsWith(`chat:${mentionedId}:`)), true);

    const invRes = await request(`/api/app/rooms/${room.id}/invites`, a.cookie, { method: "POST", body: JSON.stringify({ role: "viewer" }) });
    const inv = (await invRes.json()) as { token: string; invite: { id: string } };
    const revoked = await request(`/api/app/rooms/${room.id}/invites/${inv.invite.id}`, a.cookie, { method: "DELETE" });
    assert.equal(revoked.status, 200);
    const c = await claim("employee", "Revoked invitee");
    const accept = await request(`/api/app/room-invites/${inv.token}/accept`, c.cookie, { method: "POST", body: "{}" });
    assert.equal(accept.status, 410);
  });

  it("does not let chat grants open room access and closes access after space archive", async () => {
    const a = await claim("employee", "Grant A");
    const outsider = await claim("employee", "Grant outsider");
    const room = await createRoom(a.cookie, { title: "Закрытая", visibility: "members" });
    store.createGrant({ tenantId: store.getUser(a.id)!.tenantId, resourceType: "chat", resourceId: room.id, subjectId: outsider.id, permission: "read_write", createdBy: a.id });
    const denied = await request(`/api/app/chat/${room.id}/messages`, outsider.cookie);
    assert.equal(denied.status, 404);

    const spaceRes = await request("/api/app/spaces", a.cookie, { method: "POST", body: JSON.stringify({ name: "Архив", kind: "other" }) });
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    const archivedRoom = await createRoom(a.cookie, { title: "Будет архив", visibility: "space" }, spaceId);
    const archive = await request(`/api/app/spaces/${spaceId}`, a.cookie, { method: "DELETE" });
    assert.equal(archive.status, 200);
    assert.equal((await request(`/api/app/rooms/${archivedRoom.id}/messages`, a.cookie)).status, 404);
  });

  it("marks read state and respects muted notifications", async () => {
    const a = await claim("employee", "Read A");
    const b = await claim("employee", "Read B");
    const room = await createRoom(a.cookie, { title: "Чтение", memberIds: [b.id] });
    const mute = await request(`/api/app/rooms/${room.id}/notification-settings`, b.cookie, { method: "PATCH", body: JSON.stringify({ mode: "muted" }) });
    assert.equal(mute.status, 200);
    const posted = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Первое" }) });
    assert.equal(posted.status, 202);
    const messageId = ((await posted.json()) as { message: { id: string } }).message.id;
    const bNotifs = store.listNotifications(store.getUser(b.id)!.tenantId, b.id).filter((n) => n.idempotencyKey.startsWith(`chat:${messageId}:`));
    assert.equal(bNotifs.length, 0);
    const before = await request(`/api/app/spaces/${defaultSpace}/rooms`, b.cookie);
    const beforeRooms = ((await before.json()) as { rooms: Array<{ id: string; unreadCount: number }> }).rooms;
    assert.equal(beforeRooms.find((r) => r.id === room.id)?.unreadCount, 1);
    const read = await request(`/api/app/rooms/${room.id}/read`, b.cookie, { method: "POST", body: "{}" });
    assert.equal(read.status, 200);
    const afterRead = await request(`/api/app/spaces/${defaultSpace}/rooms`, b.cookie);
    const afterRooms = ((await afterRead.json()) as { rooms: Array<{ id: string; unreadCount: number }> }).rooms;
    assert.equal(afterRooms.find((r) => r.id === room.id)?.unreadCount, 0);
  });
});
