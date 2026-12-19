import { Hono } from "hono";
import { z } from "zod";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const AssignmentCreate = z.object({
  assigneeUserId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  instructions: z.string().trim().min(1).max(20_000),
  allowedTools: z.array(z.string().min(1).max(80)).max(50).optional(),
  scope: z.record(z.string(), z.unknown()).optional(),
  dueAt: z.string().datetime().optional(),
});
const AssignmentPatch = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  instructions: z.string().trim().min(1).max(20_000).optional(),
  status: z.enum(["active", "paused", "done"]).optional(),
  allowedTools: z.array(z.string().min(1).max(80)).max(50).optional(),
  scope: z.record(z.string(), z.unknown()).optional(),
  dueAt: z.string().datetime().optional(),
  assigneeUserId: z.string().min(1).optional(),
});
const EventCreate = z.object({
  type: z.string().trim().min(1).max(80),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export function createAssignmentRoutes(store: SecretaryStore): Hono {
  const app = new Hono();
  const canManage = (user: { role: string }) => user.role === "owner" || user.role === "admin";
  const canView = (user: { id: string; role: string }, assigneeUserId: string) => canManage(user) || user.id === assigneeUserId;

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const list = canManage(user)
        ? store.listAssignments(user.tenantId)
        : store.listAssignmentsForUser(user.tenantId, user.id);
      return c.json({
        ok: true,
        assignments: list.map((assignment) => ({
          ...assignment,
          assigneeName: store.getUser(assignment.assigneeUserId)?.displayName,
          eventsCount: store.listAssignmentEvents(assignment.id).length,
        })),
      });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/mine", (c) => {
    try {
      const user = appUser(c);
      return c.json({ ok: true, assignments: store.listAssignmentsForUser(user.tenantId, user.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      if (!canManage(user)) throw new AppError(403, "assignment_manage_forbidden");
      const parsed = AssignmentCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const assignee = store.getUser(parsed.data.assigneeUserId);
      if (!assignee || assignee.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      const assignment = store.createAssignment({
        tenantId: user.tenantId,
        createdBy: user.id,
        assigneeUserId: assignee.id,
        title: parsed.data.title,
        instructions: parsed.data.instructions,
        ...(parsed.data.allowedTools ? { allowedTools: parsed.data.allowedTools } : {}),
        ...(parsed.data.scope ? { scope: parsed.data.scope } : {}),
        ...(parsed.data.dueAt ? { dueAt: parsed.data.dueAt } : {}),
      });
      store.appendAssignmentEvent(assignment.id, user.id, "created", { title: assignment.title, assigneeUserId: assignment.assigneeUserId });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "assignment.create", targetType: "assignment", targetId: assignment.id, meta: { assigneeUserId: assignee.id, allowedTools: assignment.allowedTools.length } });
      return c.json({ ok: true, assignment }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/:id", async (c) => {
    try {
      const user = appUser(c);
      if (!canManage(user)) throw new AppError(403, "assignment_manage_forbidden");
      const current = store.getAssignment(c.req.param("id"));
      if (!current || current.tenantId !== user.tenantId) throw new AppError(404, "assignment_not_found");
      const parsed = AssignmentPatch.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.assigneeUserId) {
        const target = store.getUser(parsed.data.assigneeUserId);
        if (!target || target.tenantId !== user.tenantId) throw new AppError(404, "user_not_found");
      }
      const updated = store.updateAssignment(current.id, user.tenantId, parsed.data);
      if (!updated) throw new AppError(404, "assignment_not_found");
      store.appendAssignmentEvent(updated.id, user.id, "updated", { status: updated.status });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "assignment.update", targetType: "assignment", targetId: updated.id, meta: { status: updated.status } });
      return c.json({ ok: true, assignment: updated });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.get("/:id/events", (c) => {
    try {
      const user = appUser(c);
      const assignment = store.getAssignment(c.req.param("id"));
      if (!assignment || assignment.tenantId !== user.tenantId || !canView(user, assignment.assigneeUserId)) throw new AppError(404, "assignment_not_found");
      return c.json({ ok: true, assignment, events: store.listAssignmentEvents(assignment.id) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/events", async (c) => {
    try {
      const user = appUser(c);
      const assignment = store.getAssignment(c.req.param("id"));
      if (!assignment || assignment.tenantId !== user.tenantId || !canView(user, assignment.assigneeUserId)) throw new AppError(404, "assignment_not_found");
      const parsed = EventCreate.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const event = store.appendAssignmentEvent(assignment.id, user.id, parsed.data.type, parsed.data.payload ?? {});
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "assignment.event", targetType: "assignment", targetId: assignment.id, meta: { type: event.type } });
      return c.json({ ok: true, event }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
