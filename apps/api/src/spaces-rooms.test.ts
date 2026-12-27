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

    const member = await claim("member", "Обычный пользователь");
    const deniedSpace = await request("/api/app/spaces", member.cookie, { method: "POST", body: JSON.stringify({ name: "Нельзя", kind: "business" }) });
    assert.equal(deniedSpace.status, 403);
    const deniedRoom = await request(`/api/app/spaces/${defaultSpace}/rooms`, member.cookie, { method: "POST", body: JSON.stringify({ title: "Нельзя" }) });
    assert.equal(deniedRoom.status, 403);
    assert.equal(((await deniedRoom.json()) as { error: string }).error, "room_manage_forbidden");
    const deniedMembers = await request(`/api/app/spaces/${defaultSpace}/members`, member.cookie);
    assert.equal(deniedMembers.status, 403);
    const deniedAddMember = await request(`/api/app/spaces/${defaultSpace}/members`, member.cookie, { method: "POST", body: JSON.stringify({ userId: member.id, role: "member" }) });
    assert.equal(deniedAddMember.status, 403);

    const admin = await claim("admin", "Администратор");
    const allowed = await createRoom(admin.cookie, { title: "Админ может" });
    assert.ok(allowed.id);
    const sharedRoom = await createRoom(admin.cookie, { title: "Комната с участником", memberIds: [member.id] });
    const deniedInvite = await request(`/api/app/rooms/${sharedRoom.id}/invites`, member.cookie, { method: "POST", body: JSON.stringify({ role: "editor" }) });
    assert.equal(deniedInvite.status, 403);
    const deniedAddRoomMember = await request(`/api/app/rooms/${sharedRoom.id}/members`, member.cookie, { method: "POST", body: JSON.stringify({ userId: member.id, role: "editor" }) });
    assert.equal(deniedAddRoomMember.status, 403);

    const legacyRoom = store.createRoom({
      tenantId: store.getUser(member.id)!.tenantId,
      spaceId: defaultSpace,
      creatorId: member.id,
      title: "Старая комната",
      visibility: "members",
    });
    const legacyInvite = await request(`/api/app/rooms/${legacyRoom.id}/invites`, member.cookie, { method: "POST", body: JSON.stringify({ role: "editor" }) });
    assert.equal(legacyInvite.status, 403);
    const legacyAdd = await request(`/api/app/rooms/${legacyRoom.id}/members`, member.cookie, { method: "POST", body: JSON.stringify({ userId: admin.id, role: "editor" }) });
    assert.equal(legacyAdd.status, 403);
  });

  it("isolates private rooms and grants space visibility to non-guest members only", async () => {
    const employee = await claim("admin", "Private member");
    const outsider = await claim("admin", "Outsider");
    const privateRoom = await createRoom(employee.cookie, { title: "Приватная", visibility: "members" });
    const denied = await request(`/api/app/rooms/${privateRoom.id}/messages`, outsider.cookie);
    assert.equal(denied.status, 404);

    const spaceRoom = await createRoom(employee.cookie, { title: "Для пространства", visibility: "space" });
    const allowed = await request(`/api/app/rooms/${spaceRoom.id}/messages`, outsider.cookie);
    assert.equal(allowed.status, 200);

    const invRes = await request(`/api/app/rooms/${privateRoom.id}/invites`, employee.cookie, { method: "POST", body: JSON.stringify({ role: "viewer" }) });
    assert.equal(invRes.status, 201);
    const inv = (await invRes.json()) as { token: string; url: string };
    const guest = await claim("admin", "Guest");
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

    const second = await claim("admin", "Second guest");
    const reused = await request(`/api/app/room-invites/${inv.token}/accept`, second.cookie, { method: "POST", body: "{}" });
    assert.equal(reused.status, 410);
    assert.equal(((await reused.json()) as { error: string }).error, "room_invite_invalid");
  });

  it("creates one direct room per pair and rejects third members", async () => {
    const a = await claim("admin", "Direct A");
    const b = await claim("admin", "Direct B");
    const c = await claim("admin", "Direct C");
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
    const owner = await claim("admin", "Owner room");
    const member = await claim("admin", "Member room");
    const room = await createRoom(owner.cookie, { title: "Владелец", memberIds: [member.id] });
    const selfLeave = await request(`/api/app/rooms/${room.id}/leave`, owner.cookie, { method: "POST", body: "{}" });
    assert.equal(selfLeave.status, 409);
    const removeSelf = await request(`/api/app/rooms/${room.id}/members/${owner.id}`, owner.cookie, { method: "DELETE" });
    assert.equal(removeSelf.status, 409);
    const addSecond = await request(`/api/app/rooms/${room.id}/members/${member.id}`, owner.cookie, { method: "PATCH", body: JSON.stringify({ role: "owner" }) });
    assert.equal(addSecond.status, 200);
    const leaveNow = await request(`/api/app/rooms/${room.id}/leave`, owner.cookie, { method: "POST", body: "{}" });
    assert.equal(leaveNow.status, 200);

    const d1 = await claim("admin", "Direct owner");
    const d2 = await claim("admin", "Direct other");
    const direct = await request(`/api/app/spaces/${defaultSpace}/direct`, d1.cookie, { method: "POST", body: JSON.stringify({ userId: d2.id }) });
    const directId = ((await direct.json()) as { room: { id: string } }).room.id;
    const left = await request(`/api/app/rooms/${directId}/leave`, d1.cookie, { method: "POST", body: "{}" });
    assert.equal(left.status, 200);
    assert.equal(((await left.json()) as { archived?: boolean }).archived, true);
    const afterLeave = await request(`/api/app/rooms/${directId}/messages`, d1.cookie);
    assert.equal(afterLeave.status, 404);
  });

  it("removes room access when a member leaves the space", async () => {
    const owner = await claim("admin", "Space owner");
    const member = await claim("admin", "Space member");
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
    const a = await claim("admin", "Attach A");
    const b = await claim("admin", "Attach B");
    const c = await claim("admin", "Attach C");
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
    const a = await claim("admin", "AI A");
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
    const owner = await claim("admin", "Guest space owner");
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

  it("applies the user's global room notification preference unless a room overrides it", async () => {
    const a = await claim("admin", "Prefs A");
    const b = await claim("member", "Prefs B");
    const room = await createRoom(a.cookie, { title: "Глобальные уведомления", memberIds: [b.id] });
    const muted = await request("/api/app/push/preferences", b.cookie, {
      method: "PUT",
      body: JSON.stringify({ roomMessages: "muted" }),
    });
    assert.equal(muted.status, 200);
    const first = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Без push" }) });
    const firstId = ((await first.json()) as { message: { id: string } }).message.id;
    assert.equal(store.listNotifications(store.getUser(b.id)!.tenantId, b.id).some((n) => n.idempotencyKey.startsWith(`chat:${firstId}:`)), false);

    const all = await request("/api/app/push/preferences", b.cookie, {
      method: "PUT",
      body: JSON.stringify({ roomMessages: "all" }),
    });
    assert.equal(all.status, 200);
    const second = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Все сообщения" }) });
    const secondId = ((await second.json()) as { message: { id: string } }).message.id;
    assert.equal(store.listNotifications(store.getUser(b.id)!.tenantId, b.id).some((n) => n.idempotencyKey.startsWith(`chat:${secondId}:`)), true);

    await request(`/api/app/rooms/${room.id}/notification-settings`, b.cookie, { method: "PATCH", body: JSON.stringify({ mode: "muted" }) });
    const third = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Комната замьючена" }) });
    const thirdId = ((await third.json()) as { message: { id: string } }).message.id;
    assert.equal(store.listNotifications(store.getUser(b.id)!.tenantId, b.id).some((n) => n.idempotencyKey.startsWith(`chat:${thirdId}:`)), false);
  });

  it("sends mention-only notifications and rejects revoked invites", async () => {
    const a = await claim("admin", "Mention A");
    const b = await claim("admin", "Mention B");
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
    const c = await claim("admin", "Revoked invitee");
    const accept = await request(`/api/app/room-invites/${inv.token}/accept`, c.cookie, { method: "POST", body: "{}" });
    assert.equal(accept.status, 410);
  });

  it("includes Telegram channel for room notifications when the user is linked", async () => {
    const author = await claim("admin", "Telegram author");
    const owner = store.getUser(ownerId)!;
    const linked = store.createUser({ tenantId: owner.tenantId, telegramId: "888000111", displayName: "Linked member", role: "employee" });
    const cookie = `griha_app_session=${store.createSession(linked.id).token}`;
    const room = await createRoom(author.cookie, { title: "Telegram alerts", memberIds: [linked.id] });
    await request(`/api/app/rooms/${room.id}/notification-settings`, cookie, { method: "PATCH", body: JSON.stringify({ mode: "mentions" }) });
    const posted = await request(`/api/app/rooms/${room.id}/messages`, author.cookie, {
      method: "POST",
      body: JSON.stringify({ text: "Позови в Telegram", mentionedUserIds: [linked.id] }),
    });
    assert.equal(posted.status, 202);
    const messageId = ((await posted.json()) as { message: { id: string } }).message.id;
    const notification = store
      .listNotifications(owner.tenantId, linked.id)
      .find((item) => item.idempotencyKey === `chat:${messageId}:${linked.id}`);
    assert.ok(notification);
    assert.deepEqual(notification.channels, ["webpush", "telegram"]);
  });

  it("does not let chat grants open room access and closes access after space archive", async () => {
    const a = await claim("admin", "Grant A");
    const outsider = await claim("admin", "Grant outsider");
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
    const a = await claim("admin", "Read A");
    const b = await claim("admin", "Read B");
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

  it("keeps a removed default-space member removed across subsequent list calls", async () => {
    const member = await claim("admin", "Default space removed");
    const before = await request("/api/app/spaces", member.cookie);
    assert.equal(((await before.json()) as { spaces: Array<{ id: string }> }).spaces.some((s) => s.id === defaultSpace), true);
    const remove = await request(`/api/app/spaces/${defaultSpace}/members/${member.id}`, ownerCookie, { method: "DELETE" });
    assert.equal(remove.status, 200);
    const after = await request("/api/app/spaces", member.cookie);
    assert.equal(((await after.json()) as { spaces: Array<{ id: string }> }).spaces.some((s) => s.id === defaultSpace), false);
  });

  it("filters conversations by access before applying the limit", async () => {
    const tenantOwner = store.registerTenantOwner(`999000${Date.now()}`, "Limit tenant");
    const a = store.createUser({ tenantId: tenantOwner.tenantId, displayName: "Limit A", role: "employee" });
    const b = store.createUser({ tenantId: tenantOwner.tenantId, displayName: "Limit B", role: "employee" });
    const tenant = a.tenantId;
    const aConv = store.createConversation({ tenantId: tenant, userId: a.id, channel: "pwa", title: "A personal" });
    const bConv = store.createConversation({ tenantId: tenant, userId: b.id, channel: "pwa", title: "B personal" });
    store.db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run("2000-01-01T00:00:00.000Z", aConv.id);
    store.db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run("2999-01-01T00:00:00.000Z", bConv.id);
    const result = store.listConversations(tenant, a.id, 1);
    assert.deepEqual(result.map((conversation) => conversation.id), [aConv.id]);
  });

  it("hides space members from regular users and exposes them to admins only", async () => {
    const member = await claim("member", "Telegram visibility");
    const denied = await request(`/api/app/spaces/${defaultSpace}/members`, member.cookie);
    assert.equal(denied.status, 403);
    assert.equal(((await denied.json()) as { error: string }).error, "space_manage_forbidden");

    const admin = await claim("admin", "Telegram admin");
    const res = await request(`/api/app/spaces/${defaultSpace}/members`, admin.cookie);
    assert.equal(res.status, 200);
    const members = ((await res.json()) as { members: Array<{ userId: string; telegramId?: string }> }).members;
    const ownerEntry = members.find((item) => item.userId === ownerId);
    assert.ok(ownerEntry);
    assert.equal(ownerEntry.telegramId, OWNER);
  });

  it("blocks access to attachments of deleted messages", async () => {
    const a = await claim("admin", "Delete attachment");
    const room = await createRoom(a.cookie, { title: "Удалённый файл" });
    const form = new FormData();
    form.append("file", new File(["private file"], "private.txt", { type: "text/plain" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: a.cookie }, body: form });
    const attId = ((await upload.json()) as { attachment: { id: string } }).attachment.id;
    const sent = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Файл", attachments: [{ id: attId }] }) });
    const messageId = ((await sent.json()) as { message: { id: string } }).message.id;
    const deleted = await request(`/api/app/rooms/${room.id}/messages/${messageId}`, a.cookie, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    const download = await request(`/api/app/attachments/${attId}`, a.cookie);
    assert.equal(download.status, 404);
  });

  it("finds messages in space-visible rooms through search", async () => {
    const author = await claim("admin", "Search author");
    const reader = await claim("admin", "Search reader");
    const room = await createRoom(author.cookie, { title: "Поиск по комнате", visibility: "space" });
    const token = `ПоисковыйТокен${Date.now()}`;
    const sent = await request(`/api/app/rooms/${room.id}/messages`, author.cookie, { method: "POST", body: JSON.stringify({ text: token }) });
    assert.equal(sent.status, 202);
    const found = await request(`/api/app/search?q=${encodeURIComponent(token)}`, reader.cookie);
    assert.equal(found.status, 200);
    const body = (await found.json()) as { groups: { messages: Array<{ conversationId: string }> } };
    assert.ok(body.groups.messages.some((message) => message.conversationId === room.id));
  });

  it("clamps read state to the latest room event", async () => {
    const a = await claim("admin", "Read clamp A");
    const b = await claim("admin", "Read clamp B");
    const room = await createRoom(a.cookie, { title: "Read clamp", memberIds: [b.id] });
    await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Первое" }) });
    const huge = await request(`/api/app/rooms/${room.id}/read`, b.cookie, { method: "POST", body: JSON.stringify({ seq: 1_000_000_000 }) });
    assert.equal(huge.status, 200);
    await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Второе" }) });
    const list = await request(`/api/app/spaces/${defaultSpace}/rooms`, b.cookie);
    const rooms = ((await list.json()) as { rooms: Array<{ id: string; unreadCount: number }> }).rooms;
    assert.equal(rooms.find((item) => item.id === room.id)?.unreadCount, 1);
  });

  it("rejects invites to archived rooms", async () => {
    const a = await claim("admin", "Archived invite owner");
    const invitee = await claim("admin", "Archived invite guest");
    const room = await createRoom(a.cookie, { title: "Будет удалена" });
    const invRes = await request(`/api/app/rooms/${room.id}/invites`, a.cookie, { method: "POST", body: JSON.stringify({ role: "viewer" }) });
    const inv = (await invRes.json()) as { token: string };
    const archived = await request(`/api/app/rooms/${room.id}`, a.cookie, { method: "DELETE" });
    assert.equal(archived.status, 200);
    const accepted = await request(`/api/app/room-invites/${inv.token}/accept`, invitee.cookie, { method: "POST", body: "{}" });
    assert.equal(accepted.status, 410);
    assert.equal(((await accepted.json()) as { error: string }).error, "room_invite_invalid");
  });

  it("rolls back turn and message when attachment binding fails", async () => {
    const a = await claim("admin", "Atomic attachment");
    const room = await createRoom(a.cookie, { title: "Атомарность", aiMode: "always" });
    const form = new FormData();
    form.append("file", new File(["atomic"], "atomic.txt", { type: "text/plain" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: a.cookie }, body: form });
    const attId = ((await upload.json()) as { attachment: { id: string } }).attachment.id;
    const first = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Первый", attachments: [{ id: attId }] }) });
    assert.equal(first.status, 202);
    const turnsBefore = store.listTurns(room.id, 50).length;
    const messagesBefore = store.listMessages(room.id, { limit: 100 }).length;
    const second = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Второй", attachments: [{ id: attId }] }) });
    assert.equal(second.status, 409);
    assert.equal(((await second.json()) as { error: string }).error, "attachment_already_bound");
    assert.equal(store.listTurns(room.id, 50).length, turnsBefore);
    assert.equal(store.listMessages(room.id, { limit: 100 }).length, messagesBefore);
  });

  it("notifies a space admin mentioned in a private room when adminSeesAll is enabled", async () => {
    const owner = await claim("admin", "Mention space owner");
    const admin = await claim("admin", "Mention space admin");
    const member = await claim("admin", "Mention room member");
    const spaceRes = await request("/api/app/spaces", owner.cookie, { method: "POST", body: JSON.stringify({ name: "Admin sees all", kind: "business" }) });
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    await request(`/api/app/spaces/${spaceId}/members`, owner.cookie, { method: "POST", body: JSON.stringify({ userId: admin.id, role: "space_admin" }) });
    await request(`/api/app/spaces/${spaceId}/members`, owner.cookie, { method: "POST", body: JSON.stringify({ userId: member.id, role: "member" }) });
    const patched = await request(`/api/app/spaces/${spaceId}`, owner.cookie, { method: "PATCH", body: JSON.stringify({ settings: { adminSeesAll: true } }) });
    assert.equal(patched.status, 200);
    const room = await createRoom(member.cookie, { title: "Приватная для админа", visibility: "members" }, spaceId);
    const sent = await request(`/api/app/rooms/${room.id}/messages`, member.cookie, { method: "POST", body: JSON.stringify({ text: "Админ, посмотри", mentionedUserIds: [admin.id] }) });
    assert.equal(sent.status, 202);
    const messageId = ((await sent.json()) as { message: { id: string } }).message.id;
    const tenant = store.getUser(admin.id)!.tenantId;
    assert.equal(store.listNotifications(tenant, admin.id).some((n) => n.idempotencyKey === `chat:${messageId}:${admin.id}`), true);

    const plain = await request(`/api/app/rooms/${room.id}/messages`, member.cookie, { method: "POST", body: JSON.stringify({ text: "Без упоминания" }) });
    assert.equal(plain.status, 202);
    const plainId = ((await plain.json()) as { message: { id: string } }).message.id;
    assert.equal(store.listNotifications(tenant, admin.id).some((n) => n.idempotencyKey === `chat:${plainId}:${admin.id}`), false);
  });

  it("keeps unread count clean after a message is deleted", async () => {
    const a = await claim("admin", "Deleted unread A");
    const b = await claim("admin", "Deleted unread B");
    const room = await createRoom(a.cookie, { title: "Удалённый unread", memberIds: [b.id] });
    const posted = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Удалить до чтения" }) });
    const messageId = ((await posted.json()) as { message: { id: string } }).message.id;
    const deleted = await request(`/api/app/rooms/${room.id}/messages/${messageId}`, a.cookie, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    const list = await request(`/api/app/spaces/${defaultSpace}/rooms`, b.cookie);
    const rooms = ((await list.json()) as { rooms: Array<{ id: string; unreadCount: number }> }).rooms;
    assert.equal(rooms.find((item) => item.id === room.id)?.unreadCount, 0);
  });

  it("allows removing a space member who owns a room when another owner remains", async () => {
    const spaceOwner = await claim("admin", "Ownership space owner");
    const member = await claim("admin", "Ownership member");
    const other = await claim("admin", "Ownership other");
    const spaceRes = await request("/api/app/spaces", spaceOwner.cookie, { method: "POST", body: JSON.stringify({ name: "Ownership", kind: "business" }) });
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    await request(`/api/app/spaces/${spaceId}/members`, spaceOwner.cookie, { method: "POST", body: JSON.stringify({ userId: member.id, role: "member" }) });
    await request(`/api/app/spaces/${spaceId}/members`, spaceOwner.cookie, { method: "POST", body: JSON.stringify({ userId: other.id, role: "member" }) });
    const room = await createRoom(member.cookie, { title: "Два владельца", memberIds: [other.id] }, spaceId);
    const blocked = await request(`/api/app/spaces/${spaceId}/members/${member.id}`, spaceOwner.cookie, { method: "DELETE" });
    assert.equal(blocked.status, 409);
    assert.equal(((await blocked.json()) as { error: string }).error, "space_member_owns_rooms");
    const promote = await request(`/api/app/rooms/${room.id}/members/${other.id}`, member.cookie, { method: "PATCH", body: JSON.stringify({ role: "owner" }) });
    assert.equal(promote.status, 200);
    const allowed = await request(`/api/app/spaces/${spaceId}/members/${member.id}`, spaceOwner.cookie, { method: "DELETE" });
    assert.equal(allowed.status, 200);
  });

  it("caps a space viewer invite at viewer even when the invite requests editor", async () => {
    const roomOwner = await claim("admin", "Viewer invite owner");
    const viewer = await claim("admin", "Viewer invite recipient");
    const spaceRes = await request("/api/app/spaces", roomOwner.cookie, { method: "POST", body: JSON.stringify({ name: "Viewer cap", kind: "business" }) });
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    await request(`/api/app/spaces/${spaceId}/members`, roomOwner.cookie, { method: "POST", body: JSON.stringify({ userId: viewer.id, role: "viewer" }) });
    const room = await createRoom(roomOwner.cookie, { title: "Ограничение роли", visibility: "members" }, spaceId);
    const invRes = await request(`/api/app/rooms/${room.id}/invites`, roomOwner.cookie, { method: "POST", body: JSON.stringify({ role: "editor" }) });
    const inv = (await invRes.json()) as { token: string };
    const accepted = await request(`/api/app/room-invites/${inv.token}/accept`, viewer.cookie, { method: "POST", body: "{}" });
    assert.equal(accepted.status, 200);
    assert.equal(store.getRoomMember(room.id, viewer.id)?.role, "viewer");
  });

  it("stores room agent rules with manage permissions and validation", async () => {
    const roomOwner = await claim("admin", "Agent room owner");
    const member = await claim("member", "Agent room member");
    const room = await createRoom(roomOwner.cookie, { title: "Правила Гриши", memberIds: [member.id] });

    const empty = await request(`/api/app/rooms/${room.id}/agent-profile`, member.cookie);
    assert.equal(empty.status, 200);
    const emptyBody = (await empty.json()) as { canEdit: boolean; profile: { instructions: string; examples: unknown[] } };
    assert.equal(emptyBody.canEdit, false);
    assert.equal(emptyBody.profile.instructions, "");
    assert.deepEqual(emptyBody.profile.examples, []);

    const forbidden = await request(`/api/app/rooms/${room.id}/agent-profile`, member.cookie, {
      method: "PUT",
      body: JSON.stringify({ instructions: "Нельзя", examples: [] }),
    });
    assert.equal(forbidden.status, 403);
    assert.equal(((await forbidden.json()) as { error: string }).error, "room_manage_forbidden");

    const badExample = await request(`/api/app/rooms/${room.id}/agent-profile`, roomOwner.cookie, {
      method: "PUT",
      body: JSON.stringify({ instructions: "Проверяй фото", examples: [{ when: "Фото чека" }] }),
    });
    assert.equal(badExample.status, 400);
    const tooMany = await request(`/api/app/rooms/${room.id}/agent-profile`, roomOwner.cookie, {
      method: "PUT",
      body: JSON.stringify({
        instructions: "Проверяй фото",
        examples: Array.from({ length: 6 }, (_, i) => ({ when: `Фото ${i}`, answer: `Отчёт ${i}` })),
      }),
    });
    assert.equal(tooMany.status, 400);

    const saved = await request(`/api/app/rooms/${room.id}/agent-profile`, roomOwner.cookie, {
      method: "PUT",
      body: JSON.stringify({
        instructions: "Проверяй все фото чеков и отвечай кратким отчётом.",
        examples: [{ when: "Пришло фото чека", answer: "Напиши дату, сумму и магазин." }],
      }),
    });
    assert.equal(saved.status, 200);
    const savedBody = (await saved.json()) as { canEdit: boolean; profile: { instructions: string; examples: Array<{ when: string; answer: string }> } };
    assert.equal(savedBody.canEdit, true);
    assert.equal(savedBody.profile.instructions, "Проверяй все фото чеков и отвечай кратким отчётом.");
    assert.deepEqual(savedBody.profile.examples, [{ when: "Пришло фото чека", answer: "Напиши дату, сумму и магазин." }]);

    const readByMember = await request(`/api/app/rooms/${room.id}/agent-profile`, member.cookie);
    const readBody = (await readByMember.json()) as { canEdit: boolean; profile: { instructions: string } };
    assert.equal(readBody.canEdit, false);
    assert.equal(readBody.profile.instructions, "Проверяй все фото чеков и отвечай кратким отчётом.");

    const roomInfo = await request(`/api/app/rooms/${room.id}`, roomOwner.cookie);
    const roomInfoBody = (await roomInfo.json()) as { access: { canManageAgent: boolean } };
    assert.equal(roomInfoBody.access.canManageAgent, true);

    const spaceRoom = await createRoom(roomOwner.cookie, { title: "Правила пространства", visibility: "space" });
    const spaceAdminSave = await request(`/api/app/rooms/${spaceRoom.id}/agent-profile`, ownerCookie, {
      method: "PUT",
      body: JSON.stringify({ instructions: "Правило от супер-админа", examples: [] }),
    });
    assert.equal(spaceAdminSave.status, 200);
  });

  it("does not emit conversation events for a rolled-back room message transaction", async () => {
    const a = await claim("admin", "Rollback listener");
    const room = await createRoom(a.cookie, { title: "Откат событий", aiMode: "always" });
    const form = new FormData();
    form.append("file", new File(["rollback"], "rollback.txt", { type: "text/plain" }));
    const upload = await app.request("/api/app/attachments", { method: "POST", headers: { Cookie: a.cookie }, body: form });
    const attId = ((await upload.json()) as { attachment: { id: string } }).attachment.id;
    const first = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Первый", attachments: [{ id: attId }] }) });
    assert.equal(first.status, 202);
    let events = 0;
    const unsubscribe = store.onConversationEvent(room.id, () => { events++; });
    try {
      const failed = await request(`/api/app/rooms/${room.id}/messages`, a.cookie, { method: "POST", body: JSON.stringify({ text: "Второй", attachments: [{ id: attId }] }) });
      assert.equal(failed.status, 409);
      assert.equal(events, 0);
    } finally {
      unsubscribe();
    }
  });

  it("keeps SQL room access consistent with effective role for adminSeesAll", async () => {
    const spaceOwner = await claim("admin", "Matrix space owner");
    const admin = await claim("admin", "Matrix admin");
    const member = await claim("admin", "Matrix member");
    const spaceRes = await request("/api/app/spaces", spaceOwner.cookie, { method: "POST", body: JSON.stringify({ name: "Matrix", kind: "business" }) });
    const spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    await request(`/api/app/spaces/${spaceId}/members`, spaceOwner.cookie, { method: "POST", body: JSON.stringify({ userId: admin.id, role: "space_admin" }) });
    await request(`/api/app/spaces/${spaceId}/members`, spaceOwner.cookie, { method: "POST", body: JSON.stringify({ userId: member.id, role: "member" }) });
    await request(`/api/app/spaces/${spaceId}`, spaceOwner.cookie, { method: "PATCH", body: JSON.stringify({ settings: { adminSeesAll: true } }) });
    const room = await createRoom(member.cookie, { title: "Matrix room", visibility: "members" }, spaceId);
    const tenant = store.getUser(admin.id)!.tenantId;
    await store.appendMessage({ conversationId: room.id, role: "user", authorId: member.id, content: "МатрицаДоступаТокен" });
    assert.equal(store.getEffectiveRoomRole(room.id, admin.id), "owner");
    assert.ok(store.listSpacesForUser(tenant, admin.id).find((space) => space.id === spaceId)?.roomCount !== 0);
    assert.ok(store.listConversations(tenant, admin.id, 500).some((conversation) => conversation.id === room.id));
    assert.ok(store.searchMessages(tenant, admin.id, "МатрицаДоступаТокен").some((message) => message.conversationId === room.id));
    assert.equal(store.getEffectiveRoomRole(room.id, member.id), "owner");
  });
});
