import { Hono } from "hono";
import { z } from "zod";
import { hasCapability } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { TOOL_CATALOG } from "@griha/tool-catalog";
import { AppError, appErrorResponse } from "../../app/errors.js";
import { appUser } from "../../app/auth/middleware.js";

const MAX_DEPTH = 2;
const MAX_CHILDREN = 8;
const MAX_TURNS = 10;
const MAX_TIMEOUT_MS = 300_000;
const MAX_BUDGET_USD = 5;

const SubagentSchema = z.object({
  role: z.string().max(80).optional(),
  prompt: z.string().min(1).max(20_000).optional(),
  parentTurnId: z.string().max(120).optional(),
  conversationId: z.string().max(120).optional(),
  depth: z.number().int().min(0).max(5).default(0),
  allowedTools: z.array(z.string().max(80)).max(30).default([]),
  maxTurns: z.number().int().min(1).max(50).optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional(),
  maxBudgetUsd: z.number().min(0).max(100).optional(),
});
const TeamSchema = z.object({ name: z.string().min(1).max(120), conversationId: z.string().max(120).optional() });
const TeamTaskSchema = z.object({ title: z.string().min(1).max(500) });
const MailSchema = z.object({ fromAgent: z.string().min(1).max(80), toAgent: z.string().min(1).max(80), body: z.string().min(1).max(5000) });

function requireManage(user: { role: string }): void {
  if (!hasCapability(user.role as Parameters<typeof hasCapability>[0], "goal.manage")) throw new AppError(403, "capability_denied");
}

const KNOWN_TOOLS = new Set(TOOL_CATALOG.map((entry) => entry.name));

export function resolveSubagentLimits(input: { depth: number; requestedTools: string[]; maxTurns?: number; timeoutMs?: number; maxBudgetUsd?: number }): { allowedTools: string[]; maxTurns: number; timeoutMs: number; maxBudgetUsd: number } {
  if (input.depth > MAX_DEPTH) throw new AppError(400, "subagent_depth_exceeded");
  const unknown = input.requestedTools.filter((tool) => !KNOWN_TOOLS.has(tool) || tool === "enable_tools");
  if (unknown.length > 0) throw new AppError(400, "subagent_tool_not_allowed", { tools: unknown });
  return {
    allowedTools: [...new Set(input.requestedTools)].slice(0, 20),
    maxTurns: Math.min(MAX_TURNS, input.maxTurns ?? MAX_TURNS),
    timeoutMs: Math.min(MAX_TIMEOUT_MS, input.timeoutMs ?? 120_000),
    maxBudgetUsd: Math.min(MAX_BUDGET_USD, input.maxBudgetUsd ?? 1),
  };
}

export function createSubagentRoutes(store: SecretaryStore): Hono {
  const app = new Hono();

  app.post("/", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = SubagentSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const active = store.db.prepare(`SELECT COUNT(*) AS count FROM subagent_runs WHERE tenant_id = ? AND user_id = ? AND parent_turn_id = ? AND status IN ('queued','running')`).get(user.tenantId, user.id, parsed.data.parentTurnId ?? "") as { count?: number } | undefined;
      if (Number(active?.count ?? 0) >= MAX_CHILDREN) throw new AppError(409, "subagent_children_limit");
      if (parsed.data.parentTurnId) {
        const parent = store.getTurn(parsed.data.parentTurnId);
        if (!parent || parent.tenantId !== user.tenantId || parent.userId !== user.id) throw new AppError(404, "parent_turn_not_found");
      }
      if (parsed.data.conversationId && !store.canAccessConversation(parsed.data.conversationId, user.tenantId, user.id)) {
        throw new AppError(404, "conversation_not_found");
      }
      const limits = resolveSubagentLimits({ depth: parsed.data.depth, requestedTools: parsed.data.allowedTools, ...(parsed.data.maxTurns !== undefined ? { maxTurns: parsed.data.maxTurns } : {}), ...(parsed.data.timeoutMs !== undefined ? { timeoutMs: parsed.data.timeoutMs } : {}), ...(parsed.data.maxBudgetUsd !== undefined ? { maxBudgetUsd: parsed.data.maxBudgetUsd } : {}) });
      const run = store.createSubagentRun({
        tenantId: user.tenantId,
        userId: user.id,
        ...(parsed.data.parentTurnId ? { parentTurnId: parsed.data.parentTurnId } : {}),
        ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
        ...(parsed.data.role ? { role: parsed.data.role } : {}),
        ...(parsed.data.prompt ? { prompt: parsed.data.prompt } : {}),
        depth: parsed.data.depth,
        maxTurns: limits.maxTurns,
        timeoutMs: limits.timeoutMs,
        maxBudgetUsd: limits.maxBudgetUsd,
        allowedTools: limits.allowedTools,
      });
      store.appendAudit({ tenantId: user.tenantId, userId: user.id, action: "subagent.created", targetType: "subagent", targetId: String(run.id), meta: { depth: parsed.data.depth, tools: limits.allowedTools.length } });
      return c.json({ ok: true, run }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/:id/complete", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const run = store.getSubagentRun(c.req.param("id"), user.tenantId);
      if (!run) throw new AppError(404, "subagent_not_found");
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const summary = typeof body?.resultSummary === "string" ? body.resultSummary.slice(0, 4000) : "";
      store.updateSubagentRun(String(run.id), user.tenantId, { status: "completed", resultSummary: summary });
      return c.json({ ok: true, run: store.getSubagentRun(String(run.id), user.tenantId) });
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/teams", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = TeamSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const team = store.createAgentTeam({ tenantId: user.tenantId, name: parsed.data.name, coordinator: user.id, ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}) });
      return c.json({ ok: true, team }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/teams/:teamId/tasks", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = TeamTaskSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const team = store.db.prepare(`SELECT id FROM agent_teams WHERE id = ? AND tenant_id = ?`).get(c.req.param("teamId"), user.tenantId);
      if (!team) throw new AppError(404, "team_not_found");
      return c.json({ ok: true, task: store.addTeamTask(c.req.param("teamId"), parsed.data.title) }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  app.post("/teams/:teamId/mail", async (c) => {
    try {
      const user = appUser(c);
      requireManage(user);
      const parsed = MailSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new AppError(400, "validation_error");
      const team = store.db.prepare(`SELECT id FROM agent_teams WHERE id = ? AND tenant_id = ?`).get(c.req.param("teamId"), user.tenantId);
      if (!team) throw new AppError(404, "team_not_found");
      return c.json({ ok: true, message: store.sendTeamMail({ teamId: c.req.param("teamId"), ...parsed.data }) }, 201);
    } catch (error) {
      return appErrorResponse(error);
    }
  });

  return app;
}
