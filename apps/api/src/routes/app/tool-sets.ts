import { Hono } from "hono";
import { z } from "zod";
import { hasCapability, resolveToolSwitches, type ToolSetDefinition, type ToolSwitch } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const SetSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  workspaceId: z.string().min(1).max(120).nullable().optional(),
  name: z.string().trim().min(1).max(120),
  tools: z.array(z.string().min(1).max(120)).max(500),
});

const SwitchSchema = z.object({
  workspaceId: z.string().min(1).max(120).nullable().optional(),
  userId: z.string().min(1).max(120).nullable().optional(),
  tool: z.string().min(1).max(120),
  enabled: z.boolean(),
  reason: z.string().max(300).optional(),
});

export function createToolSetRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    try {
      const user = appUser(c);
      const workspaceId = c.req.query("workspaceId");
      const sets = store.listToolSets(user.tenantId, workspaceId);
      const switches = store.listToolSwitches(user.tenantId, workspaceId);
      const chain = workspaceId ? [workspaceId] : [];
      const resolved = resolveToolSwitches({
        toolSets: sets.map((row) => ({ id: String(row.id), workspaceId: row.workspace_id ? String(row.workspace_id) : null, tools: Array.isArray(row.tools) ? row.tools.map(String) : [] })) as ToolSetDefinition[],
        switches: switches.map((row) => ({ workspaceId: row.workspace_id ? String(row.workspace_id) : null, userId: row.user_id ? String(row.user_id) : null, tool: String(row.tool), enabled: Number(row.enabled) === 1, ...(row.reason ? { reason: String(row.reason) } : {}) })) as ToolSwitch[],
        workspaceChain: chain,
        userId: user.id,
      });
      return c.json({ ok: true, sets, switches, effective: resolved });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/sets", async (c) => {
    try {
      const user = appUser(c);
      if (!hasCapability(user.role, "workspace.manage")) throw new AppError(403, "capability_denied");
      const parsed = SetSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const set = store.upsertToolSet({
        tenantId: user.tenantId,
        ...(parsed.data.id ? { id: parsed.data.id } : {}),
        workspaceId: parsed.data.workspaceId ?? null,
        name: parsed.data.name,
        tools: parsed.data.tools,
      });
      return c.json({ ok: true, set }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.delete("/sets/:id", (c) => {
    try {
      const user = appUser(c);
      if (!hasCapability(user.role, "workspace.manage")) throw new AppError(403, "capability_denied");
      if (!store.deleteToolSet(c.req.param("id"), user.tenantId)) throw new AppError(404, "tool_set_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/switches", async (c) => {
    try {
      const user = appUser(c);
      if (!hasCapability(user.role, "workspace.manage")) throw new AppError(403, "capability_denied");
      const parsed = SwitchSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const row = store.setToolSwitch({
        tenantId: user.tenantId,
        workspaceId: parsed.data.workspaceId ?? null,
        userId: parsed.data.userId ?? null,
        tool: parsed.data.tool,
        enabled: parsed.data.enabled,
        ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
      });
      return c.json({ ok: true, switch: row }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
