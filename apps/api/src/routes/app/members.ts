import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { canGrantRole, PERSONAL_CHAT_CAPABILITY } from "@griha/secretary-core";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const ReentryLinkSchema = z.object({
  ttlHours: z.number().int().positive().max(24 * 30).optional(),
  maxUses: z.number().int().min(1).max(10).optional(),
  revokeSessions: z.boolean().optional(),
});

export function createMemberRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  app.get("/", (c) => {
    try {
      const user = appUser(c);
      // R-32: owners/admins see each member's budget and aggregated usage (today/month).
      return c.json({
        ok: true,
        members: store.listUsers(user.tenantId).map((m) => {
          const usage = store.getUsageSummary(user.tenantId, m.id);
          return {
            id: m.id,
            displayName: m.displayName,
            telegramId: m.telegramId,
            role: m.role,
            timezone: m.timezone,
            chatAccess: store.hasUserCapability(m, "chat") || store.hasUserCapability(m, PERSONAL_CHAT_CAPABILITY),
            chatAccessEditable: m.role === "member",
            capabilities: store.listCapabilityOverrides(m.id),
            effectiveCapabilities: store.effectiveCapabilities(m),
            dailyTokenBudget: store.getDailyTokenBudget(m.id),
            usageToday: { totalTokens: usage.today.totalTokens, costUsd: usage.today.costUsd, calls: usage.today.calls },
            usageMonth: { totalTokens: usage.month.totalTokens, costUsd: usage.month.costUsd, calls: usage.month.calls },
            createdAt: m.createdAt,
          };
        }),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  // Галочка «Дать доступ к личному чату»: узкая capability personal_chat (только /chat и /sync).
  app.patch("/:id/chat-access", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "member_manage_forbidden");
      const parsed = z.object({ enabled: z.boolean() }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const target = store.getUser(c.req.param("id"));
      if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      if (target.role === "owner") throw new AppError(403, "owner_role_immutable");
      if (target.role === "viewer") throw new AppError(400, "viewer_has_no_chat");
      if (target.role === "admin" || target.role === "employee") throw new AppError(400, "member_already_has_chat");
      store.setCapabilityOverride(target.id, PERSONAL_CHAT_CAPABILITY, parsed.data.enabled ? "allow" : "deny");
      // Выключение галочки = «личного чата нет»: снимаем и явный оверрайд полного "chat",
      // иначе член с owner-выданным allow("chat") остался бы с чатом при снятой галочке.
      if (!parsed.data.enabled) {
        const overrides = store.listCapabilityOverrides(target.id);
        if (overrides.some((o) => o.capability === "chat" && o.effect === "allow")) store.setCapabilityOverride(target.id, "chat", null);
      }
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "member.chat_access_changed",
        targetType: "user",
        targetId: target.id,
        meta: { enabled: parsed.data.enabled },
      });
      return c.json({ ok: true, chatAccess: parsed.data.enabled, capabilities: store.listCapabilityOverrides(target.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "member_manage_forbidden");
      const parsed = z
        .object({
          role: z.enum(["admin", "employee", "member", "viewer"]).optional(),
          capabilities: z.array(z.object({ capability: z.string().min(1).max(80), effect: z.enum(["allow", "deny"]) })).max(100).optional(),
          dailyTokenBudget: z.number().int().nonnegative().optional(),
        })
        .safeParse(await c.req.json().catch(() => null));
      if (!parsed.success || (!parsed.data.role && !parsed.data.capabilities && parsed.data.dailyTokenBudget === undefined)) throw new AppError(400, "validation_error");
      const target = store.getUser(c.req.param("id"));
      if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      if (target.role === "owner") throw new AppError(403, "owner_role_immutable");
      if (parsed.data.role && parsed.data.role !== target.role && !canGrantRole(user.role, parsed.data.role)) {
        throw new AppError(403, parsed.data.role === "admin" ? "admin_role_requires_owner" : "role_grant_forbidden");
      }
      if (parsed.data.capabilities && user.role !== "owner") throw new AppError(403, "capabilities_require_owner");
      const updated = parsed.data.role ? store.updateUser(target.id, { role: parsed.data.role }) : target;
      if (parsed.data.capabilities) store.replaceCapabilityOverrides(target.id, parsed.data.capabilities);
      if (parsed.data.dailyTokenBudget !== undefined) store.setDailyTokenBudget(target.id, parsed.data.dailyTokenBudget);
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "member.role.update", targetType: "user", targetId: target.id, meta: { role: parsed.data.role ?? target.role, capabilities: parsed.data.capabilities?.length ?? 0 } });
      return c.json({ ok: true, member: updated, capabilities: store.listCapabilityOverrides(target.id), dailyTokenBudget: store.getDailyTokenBudget(target.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  app.post("/:id/reentry-link", async (c) => {
    try {
      const user = appUser(c);
      if (user.role !== "owner" && user.role !== "admin") throw new AppError(403, "reentry_forbidden");
      const target = store.getUser(c.req.param("id"));
      if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      if (!canGrantRole(user.role, target.role)) throw new AppError(403, "reentry_forbidden");
      const parsed = ReentryLinkSchema.safeParse((await c.req.json().catch(() => ({}))) ?? {});
      if (!parsed.success) throw new AppError(400, "validation_error");
      const ttlHours = parsed.data.ttlHours ?? 24;
      const maxUses = parsed.data.maxUses ?? 2;
      const link = store.createReentryLink({
        tenantId: user.tenantId,
        userId: target.id,
        createdBy: user.id,
        ttlMs: ttlHours * 3_600_000,
        maxUses,
      });
      if (!link) throw new AppError(404, "user_not_found");
      let sessionsRevoked = 0;
      if (parsed.data.revokeSessions === true) {
        store.revokeAllSessions(target.id);
        sessionsRevoked = 1;
      }
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "auth.reentry_link.create",
        targetType: "user",
        targetId: target.id,
        meta: { expiresAt: link.expiresAt, maxUses: link.maxUses, ttlHours, sessionsRevoked },
      });
      return c.json({ ok: true, link: { code: link.code, expiresAt: link.expiresAt, maxUses: link.maxUses } });
    } catch (error) {
      return appErrorResponse(error);
    }
  });
  return app;
}
