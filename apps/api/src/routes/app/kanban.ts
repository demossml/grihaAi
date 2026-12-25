import { randomBytes } from "node:crypto";
import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { createGitWorktree, removeGitWorktree } from "@griha/workspace";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const TaskCreateSchema = z.object({
  workspaceId: z.string().min(1).max(120),
  title: z.string().min(1).max(300),
  description: z.string().max(5000).optional(),
  dependsOn: z.array(z.string().max(120)).max(20).optional(),
  createWorktree: z.boolean().optional(),
  agentProfileId: z.string().max(120).optional(),
});
const TaskUpdateSchema = z.object({
  status: z.enum(["todo", "in_progress", "review", "done", "blocked", "cancelled"]).optional(),
  commitSha: z.string().max(80).optional(),
  prUrl: z.string().max(500).optional(),
});

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "kanban.manage")) throw new AppError(403, "capability_denied");
}

export function createKanbanRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/tasks", (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const workspaceId = c.req.query("workspaceId");
      if (workspaceId) {
        const workspace = store.getHostWorkspace(workspaceId, user.tenantId);
        if (!workspace) throw new AppError(404, "workspace_not_found");
        return c.json({ ok: true, tasks: store.listWorkspaceTasks(user.tenantId, workspace.id) });
      }
      const tasks = store.listHostWorkspaces(user.tenantId, user.id).flatMap((workspace) => store.listWorkspaceTasks(user.tenantId, workspace.id));
      return c.json({ ok: true, tasks });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/tasks", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = TaskCreateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const workspace = store.getHostWorkspace(parsed.data.workspaceId, user.tenantId);
      if (!workspace) throw new AppError(404, "workspace_not_found");
      const slug = `task-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
      const branch = `griha/${slug}`;
      let worktreePath: string | undefined;
      if (parsed.data.createWorktree !== false) {
        worktreePath = path.join(workspace.path, ".griha-worktrees", slug);
        await createGitWorktree({ repoRoot: workspace.path, worktreePath, branch });
      }
      const task = store.createWorkspaceTask({
        tenantId: user.tenantId,
        userId: user.id,
        workspaceId: workspace.id,
        title: parsed.data.title,
        ...(parsed.data.description ? { description: parsed.data.description } : {}),
        ...(parsed.data.dependsOn ? { dependsOn: parsed.data.dependsOn } : {}),
        ...(worktreePath ? { worktreePath, branch } : {}),
        ...(parsed.data.agentProfileId ? { agentProfileId: parsed.data.agentProfileId } : {}),
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "kanban.task.created", targetType: "workspace_task", targetId: String(task.id), meta: { workspaceId: workspace.id, worktree: worktreePath ?? null } });
      return c.json({ ok: true, task }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.patch("/tasks/:id", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const task = store.getWorkspaceTask(c.req.param("id"), user.tenantId);
      if (!task) throw new AppError(404, "task_not_found");
      const parsed = TaskUpdateSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      if (parsed.data.status && ["in_progress", "review", "done"].includes(parsed.data.status)) {
        let dependencies: string[] = [];
        try {
          const parsedDeps: unknown = JSON.parse(String(task.depends_on_json ?? "[]"));
          if (Array.isArray(parsedDeps)) dependencies = parsedDeps.map(String);
        } catch {
          dependencies = [];
        }
        const blocked = dependencies.filter((dependencyId) => {
          const dependency = store.getWorkspaceTask(dependencyId, user.tenantId);
          return !dependency || String(dependency.status) !== "done";
        });
        if (blocked.length > 0) throw new AppError(409, "task_dependencies_blocked", { dependencies: blocked });
      }
      store.updateWorkspaceTask(String(task.id), user.tenantId, { ...(parsed.data.status ? { status: parsed.data.status } : {}), ...(parsed.data.commitSha ? { commitSha: parsed.data.commitSha } : {}), ...(parsed.data.prUrl ? { prUrl: parsed.data.prUrl } : {}) });
      return c.json({ ok: true, task: store.getWorkspaceTask(String(task.id), user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/tasks/:id", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const task = store.getWorkspaceTask(c.req.param("id"), user.tenantId);
      if (!task) throw new AppError(404, "task_not_found");
      if (task.worktree_path) {
        const workspace = store.getHostWorkspace(String(task.workspace_id), user.tenantId);
        if (workspace) await removeGitWorktree({ repoRoot: workspace.path, worktreePath: String(task.worktree_path) });
      }
      store.db.prepare(`DELETE FROM workspace_tasks WHERE id = ? AND tenant_id = ?`).run(String(task.id), user.tenantId);
      return c.json({ ok: true, deleted: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
