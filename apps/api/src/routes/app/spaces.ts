import { Hono } from "hono";
import { z } from "zod";
import type { SpaceKind, SpaceRole } from "@griha/secretary-core";
import { createSqliteRepositories, type Repositories, type SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";
import { assertSpaceAccess, getSpaceMembership, isTenantAdmin } from "../../app/room-access.js";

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
