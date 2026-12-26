import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { openSecretaryStore } from "@griha/secretary-data";
import { createSecretaryRuntime, type SecretaryRuntime } from "./app/index.js";

const OWNER = "777000333";
const MASTER = Buffer.alloc(32, 33);

interface PeopleResponse {
  ok: boolean;
  space: { id: string; name: string };
  rooms: Array<{ id: string; title: string; visibility: string; canManageMembers: boolean }>;
  members: Array<{
    userId: string;
    displayName: string;
    role: string;
    tenantRole: string;
    hasTelegram: boolean;
    rooms: Array<{ id: string; title: string; visibility: string; explicitRole?: string }>;
  }>;
  pendingInvites: Array<{ id: string; role: string; roomIds: string[] }>;
  canInvite: boolean;
}

describe("space people directory", () => {
  let home = "";
  let store: ReturnType<typeof openSecretaryStore>;
  let runtime: SecretaryRuntime;
  let app: Hono;
  let ownerCookie = "";
  let ownerId = "";
  let tenantId = "";
  let spaceId = "";
  let privateRoomId = "";
  let publicRoomId = "";

  async function request(pathname: string, cookie = "", init: RequestInit = {}): Promise<Response> {
    return app.request(pathname, {
      ...init,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  }

  async function claim(role: string, displayName: string): Promise<{ cookie: string; id: string }> {
    const user = store.createUser({ tenantId, displayName, role: role as "owner" | "admin" | "employee" | "member" | "viewer" });
    const session = store.createSession(user.id);
    return { cookie: `griha_app_session=${session.token}`, id: user.id };
  }

  async function createRoom(cookie: string, body: Record<string, unknown>): Promise<string> {
    const res = await request(`/api/app/spaces/${spaceId}/rooms`, cookie, { method: "POST", body: JSON.stringify(body) });
    assert.equal(res.status, 201);
    const parsed = (await res.json()) as { room: { id: string } };
    return parsed.room.id;
  }

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "griha-people-"));
    process.env.GRISH_AI_HOME = home;
    store = openSecretaryStore(path.join(home, "secretary.sqlite"));
    runtime = createSecretaryRuntime({ store, config: { enabled: true, devMode: true, ownerTelegramId: OWNER, masterKey: MASTER } });
    app = new Hono();
    app.route("/api/app", runtime.routes);
    const login = await app.request("/api/app/auth/dev-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    ownerId = ((await login.json()) as { user: { id: string } }).user.id;
    tenantId = store.getUser(ownerId)!.tenantId;

    const spaceRes = await request("/api/app/spaces", ownerCookie, { method: "POST", body: JSON.stringify({ name: "Команда", kind: "business" }) });
    assert.equal(spaceRes.status, 201);
    spaceId = ((await spaceRes.json()) as { space: { id: string } }).space.id;
    privateRoomId = await createRoom(ownerCookie, { title: "Закрытая комната", visibility: "members" });
    publicRoomId = await createRoom(ownerCookie, { title: "Общая комната", visibility: "space" });
  });

  after(() => {
    store.close();
    delete process.env.GRISH_AI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("shows people to owner/admin, hides from regular users, and adds existing users with rooms", async () => {
    const admin = await claim("admin", "Админ");
    const ownerAddAdmin = await request(`/api/app/spaces/${spaceId}/members`, ownerCookie, {
      method: "POST",
      body: JSON.stringify({ userId: admin.id, role: "space_admin" }),
    });
    assert.equal(ownerAddAdmin.status, 201);
    const member = await claim("member", "Анна");
    const viewer = await claim("member", "Виктор");

    const ownerPeople = await request(`/api/app/spaces/${spaceId}/people`, ownerCookie);
    assert.equal(ownerPeople.status, 200);
    const ownerBody = (await ownerPeople.json()) as PeopleResponse;
    assert.equal(ownerBody.canInvite, true);
    assert.ok(ownerBody.rooms.some((room) => room.id === privateRoomId));
    assert.ok(ownerBody.members.some((person) => person.userId === ownerId));

    const adminPeople = await request(`/api/app/spaces/${spaceId}/people`, admin.cookie);
    assert.equal(adminPeople.status, 200);
    assert.equal(((await adminPeople.json()) as PeopleResponse).canInvite, false);

    const added = await request(`/api/app/spaces/${spaceId}/people`, ownerCookie, {
      method: "POST",
      body: JSON.stringify({ userIds: [member.id, viewer.id], role: "viewer", roomIds: [privateRoomId] }),
    });
    assert.equal(added.status, 201);
    assert.equal(store.getSpaceMembership(spaceId, member.id)?.role, "viewer");
    assert.equal(store.getRoomMember(privateRoomId, member.id)?.role, "viewer");

    const memberDenied = await request(`/api/app/spaces/${spaceId}/people`, member.cookie);
    assert.equal(memberDenied.status, 403);
    assert.equal(((await memberDenied.json()) as { error: string }).error, "space_manage_forbidden");

    const publicRoomAdd = await request(`/api/app/spaces/${spaceId}/people`, ownerCookie, {
      method: "POST",
      body: JSON.stringify({ userIds: [member.id], roomIds: [publicRoomId] }),
    });
    assert.equal(publicRoomAdd.status, 400);
    assert.equal(((await publicRoomAdd.json()) as { error: string }).error, "invalid_room");

    const deniedAdd = await request(`/api/app/spaces/${spaceId}/people`, member.cookie, {
      method: "POST",
      body: JSON.stringify({ userIds: [viewer.id] }),
    });
    assert.equal(deniedAdd.status, 403);

    const candidates = await request(`/api/app/spaces/${spaceId}/people/candidates`, admin.cookie);
    assert.equal(candidates.status, 200);
    const candidateList = ((await candidates.json()) as { candidates: Array<{ userId: string }> }).candidates;
    assert.equal(candidateList.some((candidate) => candidate.userId === member.id), false);
    const candidatesDenied = await request(`/api/app/spaces/${spaceId}/people/candidates`, member.cookie);
    assert.equal(candidatesDenied.status, 403);

    const afterAdd = await request(`/api/app/spaces/${spaceId}/people`, ownerCookie);
    const afterBody = (await afterAdd.json()) as PeopleResponse;
    const anna = afterBody.members.find((person) => person.userId === member.id);
    assert.ok(anna);
    assert.equal(anna.role, "viewer");
    assert.ok(anna.rooms.some((room) => room.id === privateRoomId && room.explicitRole === "viewer"));
  });

  it("toggles rooms, updates role and removes a person from the space", async () => {
    const person = await claim("member", "Борис");
    const added = await request(`/api/app/spaces/${spaceId}/people`, ownerCookie, {
      method: "POST",
      body: JSON.stringify({ userIds: [person.id], role: "member", roomIds: [privateRoomId] }),
    });
    assert.equal(added.status, 201);
    assert.equal((await request(`/api/app/rooms/${privateRoomId}/messages`, person.cookie)).status, 200);

    const removedRoom = await request(`/api/app/spaces/${spaceId}/people/${person.id}/rooms`, ownerCookie, {
      method: "PUT",
      body: JSON.stringify({ roomIds: [] }),
    });
    assert.equal(removedRoom.status, 200);
    assert.equal(store.getRoomMember(privateRoomId, person.id), null);
    assert.equal((await request(`/api/app/rooms/${privateRoomId}/messages`, person.cookie)).status, 404);

    const restoredRoom = await request(`/api/app/spaces/${spaceId}/people/${person.id}/rooms`, ownerCookie, {
      method: "PUT",
      body: JSON.stringify({ roomIds: [privateRoomId] }),
    });
    assert.equal(restoredRoom.status, 200);
    assert.equal(store.getRoomMember(privateRoomId, person.id)?.role, "editor");

    const deniedRooms = await request(`/api/app/spaces/${spaceId}/people/${person.id}/rooms`, person.cookie, {
      method: "PUT",
      body: JSON.stringify({ roomIds: [] }),
    });
    assert.equal(deniedRooms.status, 403);

    const roleUpdate = await request(`/api/app/spaces/${spaceId}/members/${person.id}`, ownerCookie, {
      method: "PATCH",
      body: JSON.stringify({ role: "viewer" }),
    });
    assert.equal(roleUpdate.status, 200);
    assert.equal(store.getSpaceMembership(spaceId, person.id)?.role, "viewer");

    const removed = await request(`/api/app/spaces/${spaceId}/members/${person.id}`, ownerCookie, { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(store.getSpaceMembership(spaceId, person.id), null);
    assert.equal((await request(`/api/app/rooms/${privateRoomId}/messages`, person.cookie)).status, 404);

    const peopleAfter = await request(`/api/app/spaces/${spaceId}/people`, ownerCookie);
    const body = (await peopleAfter.json()) as PeopleResponse;
    assert.equal(body.members.some((member) => member.userId === person.id), false);
  });

  it("creates targeted invites, lists/revokes them and joins the invited user to space rooms", async () => {
    const created = await request("/api/app/invites", ownerCookie, {
      method: "POST",
      body: JSON.stringify({ role: "member", spaceId, roomIds: [privateRoomId], ttlHours: 24 }),
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { invite: { id: string; code: string; expiresAt: string } };
    assert.match(createdBody.invite.code, /^[A-Z2-9]{8}$/);
    assert.equal(store.getRoomMember(privateRoomId, ownerId) !== null, true);

    const pending = await request(`/api/app/spaces/${spaceId}/invites`, ownerCookie);
    assert.equal(pending.status, 200);
    const pendingBody = (await pending.json()) as { invites: Array<{ id: string; roomIds?: string[]; revokedAt?: string }> };
    const listed = pendingBody.invites.find((invite) => invite.id === createdBody.invite.id);
    assert.ok(listed);
    assert.deepEqual(listed.roomIds, [privateRoomId]);
    assert.equal("code" in listed, false);

    const admin = await claim("admin", "Админ приглашений");
    const adminCreate = await request("/api/app/invites", admin.cookie, {
      method: "POST",
      body: JSON.stringify({ role: "member", spaceId }),
    });
    assert.equal(adminCreate.status, 403);

    const member = await claim("member", "Обычный");
    const addMemberToSpace = await request(`/api/app/spaces/${spaceId}/members`, ownerCookie, {
      method: "POST",
      body: JSON.stringify({ userId: member.id, role: "member" }),
    });
    assert.equal(addMemberToSpace.status, 201);
    const pendingDenied = await request(`/api/app/spaces/${spaceId}/invites`, member.cookie);
    assert.equal(pendingDenied.status, 403);

    const adminRevoke = await request(`/api/app/invites/${createdBody.invite.id}`, admin.cookie, { method: "DELETE" });
    assert.equal(adminRevoke.status, 403);
    const revoked = await request(`/api/app/invites/${createdBody.invite.id}`, ownerCookie, { method: "DELETE" });
    assert.equal(revoked.status, 200);

    const afterRevoke = await request(`/api/app/spaces/${spaceId}/invites`, ownerCookie);
    const afterRevokeBody = (await afterRevoke.json()) as { invites: Array<{ id: string; revokedAt?: string }> };
    assert.ok(afterRevokeBody.invites.find((invite) => invite.id === createdBody.invite.id)?.revokedAt);

    const claimRevoked = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: createdBody.invite.code, displayName: "Отозванный" }),
    });
    assert.equal(claimRevoked.status, 400);

    const second = await request("/api/app/invites", ownerCookie, {
      method: "POST",
      body: JSON.stringify({ role: "member", spaceId, roomIds: [privateRoomId], ttlHours: 1 }),
    });
    assert.equal(second.status, 201);
    const secondBody = (await second.json()) as { invite: { id: string; code: string } };
    const claimRes = await app.request("/api/app/auth/invite/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: secondBody.invite.code, displayName: "Новичок" }),
    });
    assert.equal(claimRes.status, 200);
    const claimBody = (await claimRes.json()) as { user: { id: string; tenantId: string; role: string } };
    assert.equal(claimBody.user.role, "member");
    assert.equal(store.getSpaceMembership(spaceId, claimBody.user.id)?.role, "member");
    assert.equal(store.getRoomMember(privateRoomId, claimBody.user.id)?.role, "editor");
    const ownerNotice = store.listNotifications(claimBody.user.tenantId, ownerId).find((item) => item.idempotencyKey === `invite-claim:${secondBody.invite.id}:${ownerId}`);
    assert.equal(ownerNotice?.kind, "system");
    assert.equal(ownerNotice?.payload.url, `/app/?tab=people&space=${spaceId}`);
    assert.equal(ownerNotice?.payload.data?.spaceId, spaceId);
    const newCookie = claimRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.equal((await request(`/api/app/rooms/${privateRoomId}/messages`, newCookie)).status, 200);

    const wrongRoom = await request("/api/app/invites", ownerCookie, {
      method: "POST",
      body: JSON.stringify({ role: "member", spaceId, roomIds: ["missing-room"] }),
    });
    assert.equal(wrongRoom.status, 400);
    assert.equal(((await wrongRoom.json()) as { error: string }).error, "invalid_room");
  });
});
