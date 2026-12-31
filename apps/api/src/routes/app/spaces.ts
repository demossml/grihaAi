import { Hono } from "hono";
import { z } from "zod";
import type { SpaceKind, SpaceRole } from "@griha/secretary-core";
import { createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { assertSpaceAccess, getRoomAccess, getSpaceMembership, isTenantAdmin } from "../../app/room-access.js";

const CreateSpaceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["business", "family", "personal", "other"]).optional(),
  icon: z.string().trim().max(8).optional(),
  withDefaultRooms: z.boolean().optional(),
});

const UpdateSpaceSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  icon: z.string().trim().max(8).optional(),
  settings: z.object({ adminSeesAll: z.boolean().optional() }).optional(),
});

const MemberSchema = z.object({ userId: z.string().min(1), role: z.enum(["space_owner", "space_admin", "member", "viewer", "guest"]).optional() });
const UpdateMemberSchema = z.object({ role: z.enum(["space_owner", "space_admin", "member", "viewer", "guest"]) });
const AddPeopleSchema = z.object({
  userIds: z.array(z.string().min(1)).min(1).max(200),
  role: z.enum(["member", "viewer"]).optional(),
  roomIds: z.array(z.string().min(1)).max(200).optional(),
});
const PersonRoomsSchema = z.object({ roomIds: z.array(z.string().min(1)).max(200) });

export function createSpaceRoutes(
  store: SecretaryStore,
  _repositories: Repositories = createSqliteRepositories(store),
): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, spaces: store.listSpacesForUser(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const parsed = CreateSpaceSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const space = store.createSpace({
        tenantId: user.tenantId,
        ownerUserId: user.id,
        name: parsed.data.name,
        ...(parsed.data.kind ? { kind: parsed.data.kind as SpaceKind } : {}),
        ...(parsed.data.icon ? { icon: parsed.data.icon } : {}),
        withDefaultRooms: parsed.data.withDefaultRooms === true,
      });
      return c.json({ ok: true, space }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id", (c) => {
    try {
      const user = appUser(c);
      const membership = assertSpaceAccess(store, user, c.req.param("id"), "read");
      const space = store.getSpace(c.req.param("id"), user.tenantId)!;
      const rooms = store.listRoomsForUser({ tenantId: user.tenantId, spaceId: space.id, userId: user.id });
      return c.json({ ok: true, space, role: membership.role, rooms });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      const membership = assertSpaceAccess(store, user, c.req.param("id"), "manage");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const parsed = UpdateSpaceSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const space = store.updateSpace(c.req.param("id"), user.tenantId, {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.icon !== undefined ? { icon: parsed.data.icon } : {}),
        ...(parsed.data.settings ? { settings: parsed.data.settings } : {}),
      });
      if (!space) throw new AppError(404, "space_not_found");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "space.updated", targetType: "space", targetId: space.id, meta: { role: membership.role, changed: Object.keys(parsed.data) } });
      return c.json({ ok: true, space });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id", (c) => {
    try {
      const user = appUser(c);
      const membership = assertSpaceAccess(store, user, c.req.param("id"), "manage");
      if (membership.role !== "space_owner" || !isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const archived = store.archiveSpace(c.req.param("id"), user.tenantId, user.id);
      if (!archived) throw new AppError(404, "space_not_found");
      return c.json({ ok: true, archived: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/members", (c) => {
    try {
      const user = appUser(c);
      const membership = assertSpaceAccess(store, user, c.req.param("id"), "read");
      if (membership.role === "guest" || !isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const canSeeTelegramIds = membership.role === "space_owner" || membership.role === "space_admin";
      const members = store.listSpaceMembers(c.req.param("id")).map((member) => {
        if (canSeeTelegramIds || member.userId === user.id) return member;
        const { telegramId: _telegramId, ...rest } = member;
        return rest;
      });
      return c.json({ ok: true, members });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/people", (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.param("id");
      assertSpaceAccess(store, user, spaceId, "read");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const space = store.getSpace(spaceId, user.tenantId);
      if (!space || space.archivedAt) throw new AppError(404, "space_not_found");
      const rooms = store
        .listRoomsForUser({ tenantId: user.tenantId, spaceId, userId: user.id, includeArchived: false })
        .filter((room) => room.type === "group")
        .map((room) => ({
          id: room.id,
          title: room.title,
          ...(room.icon ? { icon: room.icon } : {}),
          visibility: room.visibility,
          canManageMembers: getRoomAccess(store, user, room.id)?.canManageMembers === true,
        }));
      const members = store.listSpaceMembers(spaceId).map((member) => {
        const tenantUser = store.getUser(member.userId);
        const memberRooms = rooms
          .map((room) => {
            const explicit = store.getRoomMember(room.id, member.userId);
            if (!explicit && !(room.visibility === "space" && member.role !== "guest")) return null;
            return {
              id: room.id,
              title: room.title,
              ...(room.icon ? { icon: room.icon } : {}),
              visibility: room.visibility,
              ...(explicit ? { explicitRole: explicit.role } : {}),
            };
          })
          .filter((room): room is NonNullable<typeof room> => room !== null);
        return {
          userId: member.userId,
          displayName: member.displayName ?? tenantUser?.displayName ?? "Пользователь",
          role: member.role,
          tenantRole: tenantUser?.role ?? "member",
          chatAccess: tenantUser
            ? store.hasUserCapability(tenantUser, "chat") || store.hasUserCapability(tenantUser, "personal_chat")
            : false,
          chatAccessEditable: tenantUser?.role === "member",
          joinedAt: member.createdAt,
          hasTelegram: Boolean(member.telegramId ?? tenantUser?.telegramId),
          rooms: memberRooms,
        };
      });
      const pendingInvites = store
        .listInvites(user.tenantId, spaceId)
        .filter((invite) => !invite.usedAt && !invite.revokedAt && invite.expiresAt > new Date().toISOString())
        .map((invite) => ({
          id: invite.id,
          role: invite.role,
          expiresAt: invite.expiresAt,
          createdAt: invite.createdAt,
          roomIds: invite.roomIds ?? [],
        }));
      return c.json({
        ok: true,
        space: { id: space.id, name: space.name, ...(space.icon ? { icon: space.icon } : {}) },
        rooms,
        members,
        pendingInvites,
        canInvite: user.role === "owner",
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/people/candidates", (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.param("id");
      assertSpaceAccess(store, user, spaceId, "read");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const memberIds = new Set(store.listSpaceMembers(spaceId).map((member) => member.userId));
      const candidates = store
        .listUsers(user.tenantId)
        .filter((candidate) => !memberIds.has(candidate.id))
        .map((candidate) => ({
          userId: candidate.id,
          displayName: candidate.displayName ?? "Пользователь",
          role: candidate.role,
          hasTelegram: Boolean(candidate.telegramId),
        }));
      return c.json({ ok: true, candidates });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/people", async (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.param("id");
      assertSpaceAccess(store, user, spaceId, "read");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const space = store.getSpace(spaceId, user.tenantId);
      if (!space || space.archivedAt) throw new AppError(404, "space_not_found");
      const parsed = AddPeopleSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const roomIds = parsed.data.roomIds ?? [];
      for (const roomId of roomIds) {
        const room = store.getRoom(roomId, user.tenantId);
        if (!room || room.archivedAt || room.spaceId !== spaceId || room.type !== "group" || room.visibility !== "members") {
          throw new AppError(400, "invalid_room");
        }
        if (getRoomAccess(store, user, room.id)?.canManageMembers !== true) throw new AppError(403, "room_manage_forbidden");
      }
      const targets = parsed.data.userIds.map((userId) => {
        const target = store.getUser(userId);
        if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
        return target;
      });
      store.runInTransaction(() => {
        for (const target of targets) {
          if (!store.getSpaceMembership(spaceId, target.id)) {
            store.addSpaceMember({ spaceId, tenantId: user.tenantId, userId: target.id, role: parsed.data.role ?? "member", addedBy: user.id });
          }
          for (const roomId of roomIds) {
            if (store.getRoomMember(roomId, target.id)) continue;
            store.addRoomMember({
              roomId,
              tenantId: user.tenantId,
              userId: target.id,
              role: (parsed.data.role ?? "member") === "viewer" ? "viewer" : "editor",
              addedBy: user.id,
            });
          }
        }
      });
      return c.json({ ok: true, added: targets.map((target) => target.id) }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.put("/:id/people/:userId/rooms", async (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.param("id");
      const targetId = c.req.param("userId");
      assertSpaceAccess(store, user, spaceId, "read");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const targetMembership = store.getSpaceMembership(spaceId, targetId);
      if (!targetMembership || targetMembership.tenantId !== user.tenantId) throw new AppError(404, "member_not_found");
      const parsed = PersonRoomsSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const desired = new Set(parsed.data.roomIds);
      const rooms = store
        .listRoomsForUser({ tenantId: user.tenantId, spaceId, userId: user.id, includeArchived: false })
        .filter((room) => room.type === "group" && room.visibility === "members" && getRoomAccess(store, user, room.id)?.canManageMembers === true);
      store.runInTransaction(() => {
        for (const room of rooms) {
          const existing = store.getRoomMember(room.id, targetId);
          const shouldHave = desired.has(room.id);
          if (shouldHave && !existing) {
            store.addRoomMember({
              roomId: room.id,
              tenantId: user.tenantId,
              userId: targetId,
              role: targetMembership.role === "viewer" ? "viewer" : "editor",
              addedBy: user.id,
            });
          } else if (!shouldHave && existing && existing.role !== "owner") {
            const removed = store.removeRoomMember({ roomId: room.id, tenantId: user.tenantId, actorId: user.id, userId: targetId });
            if (!removed.ok && removed.reason !== "not_found") throw new AppError(409, removed.reason === "last_owner" ? "last_room_owner" : "room_manage_forbidden");
          }
        }
      });
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/invites", (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.param("id");
      assertSpaceAccess(store, user, spaceId, "read");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      return c.json({ ok: true, invites: store.listInvites(user.tenantId, spaceId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/members", async (c) => {
    try {
      const user = appUser(c);
      const membership = assertSpaceAccess(store, user, c.req.param("id"), "manage");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const parsed = MemberSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const role = (parsed.data.role ?? "member") as SpaceRole;
      if (role === "guest") throw new AppError(400, "guest_invite_only");
      if (role === "space_owner" && membership.role !== "space_owner") throw new AppError(403, "space_manage_forbidden");
      if (membership.role === "space_admin" && role === "space_owner") throw new AppError(403, "space_manage_forbidden");
      const target = store.getUser(parsed.data.userId);
      if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      const member = store.addSpaceMember({ spaceId: c.req.param("id"), tenantId: user.tenantId, userId: target.id, role, addedBy: user.id });
      return c.json({ ok: true, member }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id/members/:userId", async (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.param("id");
      const membership = assertSpaceAccess(store, user, spaceId, "manage");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const parsed = UpdateMemberSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const targetId = c.req.param("userId");
      const current = getSpaceMembership(store, user, spaceId);
      const target = store.getSpaceMembership(spaceId, targetId);
      if (!current || !target) throw new AppError(404, "member_not_found");
      if ((target.role === "space_owner" || parsed.data.role === "space_owner") && membership.role !== "space_owner") {
        throw new AppError(403, "space_manage_forbidden");
      }
      if (parsed.data.role === "guest") throw new AppError(400, "guest_invite_only");
      const updated = store.updateSpaceMemberRole({ spaceId, tenantId: user.tenantId, userId: targetId, role: parsed.data.role });
      if (!updated) throw new AppError(409, "last_space_owner");
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "space.member.role", targetType: "space", targetId: spaceId, meta: { userId: targetId, role: parsed.data.role } });
      return c.json({ ok: true, member: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/:id/members/:userId", (c) => {
    try {
      const user = appUser(c);
      const spaceId = c.req.param("id");
      const membership = assertSpaceAccess(store, user, spaceId, "manage");
      if (!isTenantAdmin(user)) throw new AppError(403, "space_manage_forbidden");
      const targetId = c.req.param("userId");
      const target = store.getSpaceMembership(spaceId, targetId);
      if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "member_not_found");
      if (target.role === "space_owner" && membership.role !== "space_owner") throw new AppError(403, "space_manage_forbidden");
      const result = store.removeSpaceMember({ spaceId, tenantId: user.tenantId, actorId: user.id, userId: targetId });
      if (!result.ok) {
        if (result.reason === "last_owner") throw new AppError(409, "last_space_owner");
        if (result.reason === "owns_rooms") throw new AppError(409, "space_member_owns_rooms");
        throw new AppError(404, "member_not_found");
      }
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
