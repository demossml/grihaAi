/**
 * Mini App API routes: /api/mini/*. Owner-only Telegram Mini App auth.
 * Static frontend is served separately from /mini (see mini-static.ts).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import {
  MiniAuthError,
  isOwnerUser,
  issueSessionToken,
  resolveMiniAuthConfig,
  validateTelegramInitData,
  verifySessionToken,
  type MiniAuthConfig,
  type MiniAuthUser,
} from "../mini-app/auth.js";
import { MiniAppError, type MiniAppProvider } from "../mini-app/provider.js";
import type { SecretaryStore } from "@griha/secretary-data";
import type { ApiKernel } from "../app/kernel.js";
import type { SimulationInput } from "../mini-app/catalog.js";
import {
  buildWidgetFromTemplate,
  buildWidgetRoute,
  createWidgetRepository,
  escapeHtml,
  formatWidgetAnnouncement,
  isValidTemplateId,
  validateWidgetDocument,
  type WidgetDocument,
  type WidgetRecord,
  type WidgetRepository,
  type WidgetTemplateId,
} from "@griha/widgets";

declare module "hono" {
  interface ContextVariableMap {
    miniMe?: MiniAuthUser & { role: "owner" };
  }
}

export interface MiniWidgetSendResult {
  ok: boolean;
  messageId?: number;
  url: string;
  buttonKind?: "web_app" | "url";
  error?: string;
}

export type MiniWidgetTelegramSender = (input: {
  chatId: string;
  chatType: string;
  text: string;
  buttonText: string;
  url: string;
  buttonKind: "web_app" | "url";
  threadId?: string;
}) => Promise<MiniWidgetSendResult>;

export interface MiniRoutesOptions {
  provider: MiniAppProvider;
  auth?: MiniAuthConfig;
  now?: () => Date;
  widgetRepo?: WidgetRepository;
  widgetSender?: MiniWidgetTelegramSender;
  /** PR-09: compact Action Center view over canonical kernel runs/approvals. */
  kernelAccess?: () => { readonly store: SecretaryStore; readonly kernel: ApiKernel } | null;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function errorResponse(_c: unknown, error: unknown): Response {
  if (error instanceof MiniAuthError) {
    return jsonResponse({ ok: false, error: error.code, message: error.code }, error.status);
  }
  if (error instanceof MiniAppError) {
    return jsonResponse(
      { ok: false, error: error.code, message: error.code, ...(error.details ?? {}) },
      error.status,
    );
  }
  console.error("[mini-api]", error instanceof Error ? error.message : String(error));
  return jsonResponse({ ok: false, error: "internal_error", message: "internal_error" }, 500);
}

async function readJsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const body = (await c.req.json()) as unknown;
    if (!body || typeof body !== "object") throw new Error("invalid body");
    return body as Record<string, unknown>;
  } catch {
    throw new MiniAppError(400, "invalid_json");
  }
}

export function createMiniRoutes(options: MiniRoutesOptions): Hono {
  const app = new Hono();
  const provider = options.provider;
  const now = options.now ?? (() => new Date());
  const widgetRepo = options.widgetRepo ?? createWidgetRepository();
  const meOf = (c: { get: (key: "miniMe") => (MiniAuthUser & { role: "owner" }) | undefined }) => c.get("miniMe");

  function miniAppBaseUrl(): string | null {
    const raw = process.env.GRIHA_MINI_APP_URL?.trim();
    return raw ? raw.replace(/\/+$/, "") : null;
  }

  function buildTelegramMiniLink(route: string): string | null {
    const rawUser = (process.env.GRIHA_BOT_USERNAME ?? process.env.TELEGRAM_BOT_USERNAME ?? "")
      .trim()
      .replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{3,}$/.test(rawUser)) return null;
    const shortName = process.env.GRIHA_MINI_APP_SHORT_NAME?.trim() || "app";
    return `https://t.me/${rawUser}/${shortName}?startapp=${encodeURIComponent(route)}`;
  }

  app.post("/auth/telegram", async (c) => {
    try {
      const body = await readJsonBody(c);
      const initData = typeof body.initData === "string" ? body.initData : "";
      const auth = resolveMiniAuthConfig(options.auth);
      if (!auth.botToken) throw new MiniAuthError(503, "mini_auth_not_configured");
      if (!auth.ownerUserId && !(auth.ownerUserIds?.length)) {
        throw new MiniAuthError(503, "owner_not_configured");
      }
      if (!auth.sessionSecret) throw new MiniAuthError(503, "session_secret_missing");
      const user = validateTelegramInitData(initData, {
        botToken: auth.botToken,
        maxAgeSec: auth.maxAgeSec,
        nowSec: Math.floor(now().getTime() / 1000),
      });
      if (!isOwnerUser(user.userId, auth)) {
        throw new MiniAuthError(403, "not_owner");
      }
      const issued = issueSessionToken(user, auth.sessionSecret, {
        nowSec: Math.floor(now().getTime() / 1000),
      });
      return c.json({
        ok: true,
        token: issued.token,
        expiresAt: issued.expiresAt,
        me: { ...user, role: "owner" as const },
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.use("*", async (c, next) => {
    if (c.req.path.endsWith("/auth/telegram")) {
      await next();
      return;
    }
    try {
      const auth = resolveMiniAuthConfig(options.auth);
      if (!auth.sessionSecret) throw new MiniAuthError(503, "session_secret_missing");
      const header = c.req.header("Authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
      if (!token) throw new MiniAuthError(401, "session_missing");
      const payload = verifySessionToken(token, auth.sessionSecret, Math.floor(now().getTime() / 1000));
      if (!isOwnerUser(payload.userId, auth)) throw new MiniAuthError(403, "not_owner");
      c.set("miniMe", {
        userId: payload.userId,
        ...(payload.firstName ? { firstName: payload.firstName } : {}),
        ...(payload.lastName ? { lastName: payload.lastName } : {}),
        ...(payload.username ? { username: payload.username } : {}),
        role: "owner",
      });
      await next();
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  const actorOf = (c: { get: (key: "miniMe") => (MiniAuthUser & { role: "owner" }) | undefined }): string => {
    const me = c.get("miniMe");
    return me ? `owner:${me.userId}` : "owner";
  };

  app.get("/me", (c) => {
    const me = c.get("miniMe");
    return c.json({ ok: true, me });
  });

  app.get("/meta", async (c) => {
    try {
      return c.json({ ok: true, ...(await provider.getMeta()) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/overview", async (c) => {
    try {
      const [assistant, chats, inbox, audit] = await Promise.all([
        provider.getAssistant(),
        provider.getChatSummariesForOverview(),
        provider.getInbox(),
        provider.getAudit(5),
      ]);
      const counts = {
        approvals: inbox.approvals.filter((a) => a.status === "pending").length,
        moderation: inbox.moderation.filter((m) => m.status === "queued").length,
        learning: inbox.learning.filter((l) => l.status === "pending").length,
        handoffs: inbox.handoffs.filter((h) => h.status === "open" || h.status === "assigned").length,
        errors: 0,
      };
      return c.json({
        ok: true,
        assistant: {
          provider: assistant.settings.provider,
          model: assistant.settings.model,
          style: assistant.settings.style,
          online: true,
        },
        chats,
        counts,
        recentAudit: audit,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/chats", async (c) => {
    try {
      const query = (c.req.query("query") ?? "").trim().toLowerCase();
      const status = c.req.query("status");
      let chats = await provider.listChats();
      if (query) chats = chats.filter((chat) => chat.title.toLowerCase().includes(query));
      if (status && status !== "all") chats = chats.filter((chat) => chat.status === status);
      return c.json({ ok: true, chats });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/chats/:chatId", async (c) => {
    try {
      const detail = await provider.getChat(c.req.param("chatId"));
      return c.json({ ok: true, detail });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.patch("/chats/:chatId/settings", async (c) => {
    try {
      const body = await readJsonBody(c);
      const changes = Array.isArray(body.changes)
        ? (body.changes as Array<{ id: string; value?: unknown; reset?: boolean }>)
        : [];
      const ownerUserId = c.get("miniMe")?.userId;
      const result = await provider.updateChatSettings(c.req.param("chatId"), {
        ...(typeof body.revision === "string" ? { revision: body.revision } : {}),
        changes,
        actor: actorOf(c),
        ...(ownerUserId ? { ownerUserId } : {}),
      });
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/undo", async (c) => {
    try {
      const body = await readJsonBody(c);
      const token = typeof body.undoToken === "string" ? body.undoToken : "";
      if (!token) throw new MiniAppError(400, "undo_token_missing");
      const result = await provider.undo(token, actorOf(c));
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/chats/:chatId/preset/preview", async (c) => {
    try {
      const body = await readJsonBody(c);
      const presetId = typeof body.presetId === "string" ? body.presetId : "";
      const ownerUserId = c.get("miniMe")?.userId;
      const result = await provider.previewPreset(c.req.param("chatId"), presetId, actorOf(c), ownerUserId);
      return c.json({ ok: true, ...result });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/chats/:chatId/preset", async (c) => {
    try {
      const body = await readJsonBody(c);
      const presetId = typeof body.presetId === "string" ? body.presetId : "";
      const ownerUserId = c.get("miniMe")?.userId;
      const result = await provider.applyPreset(c.req.param("chatId"), {
        presetId,
        ...(typeof body.revision === "string" ? { revision: body.revision } : {}),
        actor: actorOf(c),
        ...(ownerUserId ? { ownerUserId } : {}),
      });
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/chats/:chatId/simulate", async (c) => {
    try {
      const body = await readJsonBody(c);
      const result = await provider.simulate(c.req.param("chatId"), body as SimulationInput);
      return c.json({ ok: true, ...result });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/chats/:chatId/rules", async (c) => {
    try {
      const body = await readJsonBody(c);
      const text = typeof body.text === "string" ? body.text : "";
      const kind = typeof body.kind === "string" ? body.kind : undefined;
      const rule = await provider.addCustomRule(c.req.param("chatId"), { text, ...(kind ? { kind } : {}) }, actorOf(c));
      return c.json({ ok: true, rule });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.patch("/chats/:chatId/rules/:ruleId", async (c) => {
    try {
      const body = await readJsonBody(c);
      const patch: { text?: string; enabled?: boolean; kind?: string } = {};
      if (typeof body.text === "string") patch.text = body.text;
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (typeof body.kind === "string") patch.kind = body.kind;
      const rule = await provider.updateCustomRule(c.req.param("chatId"), c.req.param("ruleId"), patch, actorOf(c));
      return c.json({ ok: true, rule });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.delete("/chats/:chatId/rules/:ruleId", async (c) => {
    try {
      const result = await provider.deleteCustomRule(c.req.param("chatId"), c.req.param("ruleId"), actorOf(c));
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/inbox", async (c) => {
    try {
      return c.json({ ok: true, inbox: await provider.getInbox() });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/action-center", async (c) => {
    try {
      const access = options.kernelAccess?.();
      if (!access) return c.json({ ok: true, runs: [], approvals: [], counts: { active: 0, waiting: 0, pendingApprovals: 0 } });
      const telegramUserId = c.get("miniMe")?.userId ?? "";
      const user = access.store.getUserByTelegramId(telegramUserId);
      if (!user) throw new MiniAppError(403, "not_owner");
      const runs = (await access.kernel.runPersistence.listRuns(user.tenantId, { limit: 50 })).filter((run) => user.role === "owner" || user.role === "admin" || run.userId === user.id);
      const approvals = (await access.kernel.approvals.list(user.tenantId)).filter((approval) => approval.actorId === user.id || user.role === "owner" || user.role === "admin");
      return c.json({
        ok: true,
        runs: runs.map((run) => ({ runId: run.runId, workflowName: run.workflowName, status: run.status, updatedAt: run.updatedAt, error: run.error, nodeCount: run.graph.nodes.length })),
        approvals: approvals.map((approval) => ({ id: approval.approvalId, action: approval.action, status: approval.status, reason: approval.reason, runId: approval.runId })),
        counts: {
          active: runs.filter((run) => run.status === "running" || run.status === "queued").length,
          waiting: runs.filter((run) => run.status === "waiting").length,
          pendingApprovals: approvals.filter((approval) => approval.status === "pending").length,
        },
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/runs/:id/:action", async (c) => {
    try {
      const action = c.req.param("action");
      if (action !== "pause" && action !== "resume" && action !== "cancel") throw new MiniAppError(400, "action_invalid");
      const access = options.kernelAccess?.();
      if (!access) throw new MiniAppError(503, "kernel_unavailable");
      const telegramUserId = c.get("miniMe")?.userId ?? "";
      const user = access.store.getUserByTelegramId(telegramUserId);
      if (!user) throw new MiniAppError(403, "not_owner");
      const run = await access.kernel.runPersistence.getRun(c.req.param("id"));
      if (!run || run.tenantId !== user.tenantId || (user.role !== "owner" && user.role !== "admin" && run.userId !== user.id)) throw new MiniAppError(404, "run_not_found");
      const nowIso = now().toISOString();
      if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled") throw new MiniAppError(409, "run_not_active");
      if (action === "pause" && (run.status === "dead_letter" || run.status === "paused")) throw new MiniAppError(409, "run_not_active");
      if (action === "resume" && run.status !== "paused" && run.status !== "waiting" && run.status !== "queued" && run.status !== "dead_letter") throw new MiniAppError(409, "run_not_paused");
      if (action === "resume" && run.status === "dead_letter") {
        for (const node of await access.kernel.runPersistence.listNodes(run.runId)) {
          if (node.status === "failed" || node.status === "running" || node.status === "waiting") {
            await access.kernel.runPersistence.upsertNode({ ...node, status: "pending", attempt: 0, error: undefined, updatedAt: nowIso });
          }
        }
      }
      const status = action === "pause" ? "paused" : action === "resume" ? "queued" : "cancelled";
      const updated = await access.kernel.runPersistence.updateRun(run.runId, {
        status,
        updatedAt: nowIso,
        ...(action === "cancel" ? { completedAt: nowIso } : {}),
        ...(action === "pause" ? { error: "paused_by_user", leaseOwner: undefined, leaseUntil: undefined } : {}),
        ...(action === "resume" ? { error: undefined, leaseOwner: undefined, leaseUntil: undefined, ...(run.status === "dead_letter" ? { attempt: 0, output: undefined } : {}) } : {}),
      });
      if (action === "cancel") {
        for (const node of await access.kernel.runPersistence.listNodes(run.runId)) {
          if (node.status === "pending" || node.status === "running" || node.status === "waiting") {
            await access.kernel.runPersistence.upsertNode({ ...node, status: "cancelled", updatedAt: nowIso });
          }
        }
      }
      return c.json({ ok: true, run: updated ? { runId: updated.runId, status: updated.status, updatedAt: updated.updatedAt } : null });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/approvals/:id/decision", async (c) => {
    try {
      const body = await readJsonBody(c);
      const decision = body.decision === "approve" || body.decision === "deny" ? body.decision : null;
      if (!decision) throw new MiniAppError(400, "decision_invalid");
      const actorId = c.get("miniMe")?.userId ?? actorOf(c);
      const access = options.kernelAccess?.();
      if (access) {
        const kernelApproval = await access.kernel.approvals.get(c.req.param("id"));
        if (kernelApproval) {
          const user = access.store.getUserByTelegramId(actorId);
          if (!user) throw new MiniAppError(403, "not_owner");
          if (kernelApproval.tenantId !== user.tenantId) throw new MiniAppError(404, "approval_not_found");
          if (kernelApproval.actorId !== user.id && user.role !== "owner" && user.role !== "admin") throw new MiniAppError(403, "not_owner");
          const result = await access.kernel.approvals.decide(kernelApproval.approvalId, { tenantId: user.tenantId, actorId: user.id, allowAdmin: user.role === "owner" || user.role === "admin", decision: decision === "approve" ? "approve" : "reject" });
          if (!result.ok) throw new MiniAppError(409, result.code);
          return c.json({ ok: true, status: result.approval.status });
        }
      }
      const result = await provider.decideApproval(c.req.param("id"), decision, actorId);
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/moderation/:id/decision", async (c) => {
    try {
      const body = await readJsonBody(c);
      const decision = body.decision === "approve" || body.decision === "reject" ? body.decision : null;
      if (!decision) throw new MiniAppError(400, "decision_invalid");
      const result = await provider.decideModeration(c.req.param("id"), decision, actorOf(c));
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/learning/:id/decision", async (c) => {
    try {
      const body = await readJsonBody(c);
      const decision = body.decision === "approve" || body.decision === "reject" ? body.decision : null;
      if (!decision) throw new MiniAppError(400, "decision_invalid");
      const result = await provider.decideLearning(c.req.param("id"), decision);
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/handoffs/:id/action", async (c) => {
    try {
      const body = await readJsonBody(c);
      const action = body.action === "assign" || body.action === "close" ? body.action : null;
      if (!action) throw new MiniAppError(400, "action_invalid");
      const result = await provider.actHandoff(c.req.param("id"), action, actorOf(c));
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/memory", async (c) => {
    try {
      const chatId = c.req.query("chatId") || undefined;
      const kind = c.req.query("kind") || undefined;
      const status = c.req.query("status") || undefined;
      const query = c.req.query("query") || undefined;
      const items = await provider.listMemory({ chatId, kind, status, query });
      return c.json({ ok: true, items });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.patch("/memory/:id", async (c) => {
    try {
      const body = await readJsonBody(c);
      const status = typeof body.status === "string" ? body.status : "";
      if (!status) throw new MiniAppError(400, "memory_status_required");
      const item = await provider.updateMemoryStatus(c.req.param("id"), status);
      return c.json({ ok: true, item });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.delete("/memory/:id", async (c) => {
    try {
      const result = await provider.deleteMemory(c.req.param("id"));
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/insights", async (c) => {
    try {
      const chatId = c.req.query("chatId") || undefined;
      const period = c.req.query("period") || "24h";
      return c.json({ ok: true, insights: await provider.getInsights(chatId, period) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/assistant", async (c) => {
    try {
      return c.json({ ok: true, assistant: await provider.getAssistant() });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.patch("/assistant", async (c) => {
    try {
      const body = await readJsonBody(c);
      const result = await provider.updateAssistant(body, actorOf(c));
      return c.json({ ok: true, assistant: result, changed: result.changed, requiresRestart: result.requiresRestart });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  function documentFromBody(body: Record<string, unknown>): WidgetDocument {
    if (body.document !== undefined) {
      const result = validateWidgetDocument(body.document);
      if (!result.ok || !result.document) {
        throw new MiniAppError(400, "widget_invalid", { errors: result.errors });
      }
      return result.document;
    }
    if (typeof body.template === "string" && isValidTemplateId(body.template)) {
      const dataInput =
        body.data && typeof body.data === "object" && !Array.isArray(body.data)
          ? { ...(body.data as Record<string, unknown>) }
          : {};
      if (typeof body.chatId === "string" && body.chatId) dataInput.chatId = body.chatId;
      if (body.access !== undefined) dataInput.access = body.access;
      if (typeof body.title === "string") dataInput.title = body.title;
      if (typeof body.description === "string") dataInput.description = body.description;
      const result = buildWidgetFromTemplate(body.template as WidgetTemplateId, dataInput);
      if (!result.ok || !result.document) {
        throw new MiniAppError(400, "widget_invalid", { errors: result.errors });
      }
      const next = {
        ...result.document,
        ...(body.chatId && (!result.document.access || result.document.access.mode === "owner")
          ? { access: { mode: "chat", chatId: body.chatId } }
          : {}),
      };
      const revalidated = validateWidgetDocument(next);
      if (!revalidated.ok || !revalidated.document) {
        throw new MiniAppError(400, "widget_invalid", { errors: revalidated.errors });
      }
      return revalidated.document;
    }
    if (body.blocks !== undefined) {
      const result = validateWidgetDocument({
        schemaVersion: 1,
        kind: typeof body.kind === "string" ? body.kind : "custom",
        title: body.title,
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.access !== undefined ? { access: body.access } : {}),
        blocks: body.blocks,
        ...(body.actions !== undefined ? { actions: body.actions } : {}),
        ...(body.meta !== undefined ? { meta: body.meta } : {}),
      });
      if (!result.ok || !result.document) {
        throw new MiniAppError(400, "widget_invalid", { errors: result.errors });
      }
      return result.document;
    }
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const result = validateWidgetDocument({
      schemaVersion: 1,
      kind: "custom",
      title: title || "Виджет",
      ...(description ? { description } : {}),
      access: { mode: "owner" },
      blocks: [{ type: "callout", tone: "default", text: description || title || "Виджет" }],
      meta: { template: "custom" },
    });
    if (!result.ok || !result.document) {
      throw new MiniAppError(400, "widget_invalid", { errors: result.errors });
    }
    return result.document;
  }

  function widgetSummary(widget: WidgetRecord) {
    return {
      id: widget.id,
      title: widget.title,
      ...(widget.description ? { description: widget.description } : {}),
      kind: widget.kind,
      status: widget.status,
      version: widget.version,
      access: widget.access,
      ...(widget.access.chatId ? { chatId: widget.access.chatId } : {}),
      createdAt: widget.createdAt,
      updatedAt: widget.updatedAt,
      ...(widget.expiresAt ? { expiresAt: widget.expiresAt } : {}),
    };
  }

  function previewUrlFor(widgetId: string): string | null {
    const base = process.env.GRIHA_MINI_APP_URL?.trim();
    return base ? `${base.replace(/\/+$/, "")}/#/w/${widgetId}` : null;
  }

  app.get("/widgets", async (c) => {
    try {
      const me = meOf(c);
      if (!me) throw new MiniAppError(401, "session_missing");
      const widgets = widgetRepo.list(me.userId).map((w) => ({
        ...widgetSummary(w),
        route: buildWidgetRoute(w.id),
        previewUrl: previewUrlFor(w.id),
      }));
      return c.json({ ok: true, widgets });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/widgets/:id", async (c) => {
    try {
      const me = meOf(c);
      if (!me) throw new MiniAppError(401, "session_missing");
      const widget = widgetRepo.get(c.req.param("id"));
      if (!widget || widget.ownerUserId !== me.userId) throw new MiniAppError(404, "widget_not_found");
      return c.json({
        ok: true,
        widget: {
          ...widgetSummary(widget),
          document: widget.document,
          messages: widgetRepo.listMessages(widget.id),
          events: widgetRepo.listEvents(widget.id, 50),
          route: buildWidgetRoute(widget.id),
          previewUrl: previewUrlFor(widget.id),
        },
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/widgets/validate", async (c) => {
    try {
      const body = await readJsonBody(c);
      let result: { ok: boolean; errors: string[]; document?: WidgetDocument };
      if (body.document !== undefined) {
        const r = validateWidgetDocument(body.document);
        result = { ok: r.ok, errors: r.errors, ...(r.document ? { document: r.document } : {}) };
      } else if (typeof body.template === "string" && isValidTemplateId(body.template)) {
        const r = buildWidgetFromTemplate(body.template as WidgetTemplateId, body.data ?? body);
        result = { ok: r.ok, errors: r.errors, ...(r.document ? { document: r.document } : {}) };
      } else {
        try {
          const document = documentFromBody(body);
          result = { ok: true, errors: [], document };
        } catch (error) {
          if (error instanceof MiniAppError) {
            const errors = Array.isArray(error.details?.errors) ? (error.details.errors as string[]) : [error.code];
            result = { ok: false, errors };
          } else {
            throw error;
          }
        }
      }
      return c.json({ ok: true, valid: result.ok, errors: result.errors, ...(result.document ? { document: result.document } : {}) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/widgets", async (c) => {
    try {
      const me = meOf(c);
      if (!me) throw new MiniAppError(401, "session_missing");
      const body = await readJsonBody(c);
      const document = documentFromBody(body);
      const expiresAt = typeof body.expiresAt === "string" ? body.expiresAt : undefined;
      const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId : undefined;
      const widget = widgetRepo.create({
        ownerUserId: me.userId,
        ...(workspaceId ? { workspaceId } : {}),
        document,
        ...(expiresAt ? { expiresAt } : {}),
      });
      return c.json({
        ok: true,
        widget: widgetSummary(widget),
        route: buildWidgetRoute(widget.id),
        previewUrl: previewUrlFor(widget.id),
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.patch("/widgets/:id", async (c) => {
    try {
      const me = meOf(c);
      if (!me) throw new MiniAppError(401, "session_missing");
      const body = await readJsonBody(c);
      const patch: { document?: WidgetDocument; expiresAt?: string | null; status?: "active" | "revoked" | "expired" } = {};
      if (body.document !== undefined || body.template !== undefined || body.blocks !== undefined) {
        patch.document = documentFromBody(body);
      } else if (body.title !== undefined || body.description !== undefined) {
        const existing = widgetRepo.get(c.req.param("id"));
        if (!existing || existing.ownerUserId !== me.userId) throw new MiniAppError(404, "widget_not_found");
        patch.document = {
          ...existing.document,
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.description === "string" ? { description: body.description } : {}),
        };
      }
      if (body.expiresAt === null) patch.expiresAt = null;
      else if (typeof body.expiresAt === "string") patch.expiresAt = body.expiresAt;
      if (body.status === "active" || body.status === "revoked" || body.status === "expired") patch.status = body.status;
      const updated = widgetRepo.update(c.req.param("id"), me.userId, patch);
      if (!updated) throw new MiniAppError(404, "widget_not_found");
      return c.json({
        ok: true,
        widget: widgetSummary(updated),
        route: buildWidgetRoute(updated.id),
        previewUrl: previewUrlFor(updated.id),
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.delete("/widgets/:id", async (c) => {
    try {
      const me = meOf(c);
      if (!me) throw new MiniAppError(401, "session_missing");
      const ok = widgetRepo.delete(c.req.param("id"), me.userId);
      if (!ok) throw new MiniAppError(404, "widget_not_found");
      return c.json({ ok: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/widgets/:id/send", async (c) => {
    try {
      const me = meOf(c);
      if (!me) throw new MiniAppError(401, "session_missing");
      const body = await readJsonBody(c);
      const widget = widgetRepo.get(c.req.param("id"));
      if (!widget || widget.ownerUserId !== me.userId) throw new MiniAppError(404, "widget_not_found");
      const baseUrl = miniAppBaseUrl();
      if (!baseUrl) throw new MiniAppError(503, "mini_app_not_configured");
      const chatId = typeof body.chatId === "string" && body.chatId.trim() ? body.chatId.trim() : String(me.userId);
      const chatType = chatId.startsWith("-") ? "group" : "private";
      let url: string;
      let buttonKind: "web_app" | "url";
      if (chatType === "private") {
        if (chatId !== me.userId) throw new MiniAppError(403, "private_chat_not_allowed");
        url = `${baseUrl}/#/w/${widget.id}`;
        buttonKind = "web_app";
      } else {
        if (widget.access.mode !== "chat" || widget.access.chatId !== chatId) {
          throw new MiniAppError(400, "widget_chat_access_mismatch");
        }
        const issued = widgetRepo.issueAccessToken(widget.id, chatId);
        const route = buildWidgetRoute(widget.id, issued.token);
        const link = buildTelegramMiniLink(route);
        if (!link) throw new MiniAppError(503, "bot_username_missing");
        url = link;
        buttonKind = "url";
      }
      const sender = options.widgetSender ?? (async (input) => {
        const auth = resolveMiniAuthConfig(options.auth);
        if (!auth.botToken) return { ok: false, url: input.url, error: "bot_token_missing" };
        const base = (process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/+$/, "");
        const keyboard =
          input.buttonKind === "web_app"
            ? { inline_keyboard: [[{ text: input.buttonText, web_app: { url: input.url } }]] }
            : { inline_keyboard: [[{ text: input.buttonText, url: input.url }]] };
        try {
          const res = await fetch(`${base}/bot${auth.botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: input.chatId,
              text: input.text,
              parse_mode: "HTML",
              reply_markup: keyboard,
            }),
          });
          const json = (await res.json()) as { ok?: boolean; description?: string; result?: { message_id?: number } };
          if (!json.ok) return { ok: false, url: input.url, error: json.description ?? "telegram_error" };
          return { ok: true, url: input.url, ...(json.result?.message_id ? { messageId: json.result.message_id } : {}) };
        } catch (error) {
          return { ok: false, url: input.url, error: error instanceof Error ? error.message : String(error) };
        }
      });
      const text =
        typeof body.caption === "string" && body.caption.trim()
          ? escapeHtml(body.caption.trim()).slice(0, 1024)
          : formatWidgetAnnouncement(widget.document, { updatedAt: widget.updatedAt });
      const buttonText =
        typeof body.buttonText === "string" && body.buttonText.trim()
          ? body.buttonText.trim().slice(0, 64)
          : "Открыть виджет";
      const result = await sender({
        chatId,
        chatType,
        text,
        buttonText,
        url,
        buttonKind,
        ...(typeof body.threadId === "string" ? { threadId: body.threadId } : {}),
      });
      if (!result.ok) throw new MiniAppError(502, "telegram_send_failed", { reason: result.error });
      widgetRepo.addMessage({
        widgetId: widget.id,
        chatId,
        chatType,
        ...(result.messageId !== undefined ? { messageId: result.messageId } : {}),
        buttonKind,
      });
      widgetRepo.recordEvent(widget.id, me.userId, "sent", { chatId, chatType, buttonKind });
      return c.json({ ok: true, messageId: result.messageId, url: result.url, buttonKind });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/integrations", async (c) => {
    try {
      return c.json({ ok: true, integrations: await provider.listIntegrations() });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.patch("/integrations/:id", async (c) => {
    try {
      const body = await readJsonBody(c);
      if (typeof body.enabled !== "boolean") throw new MiniAppError(400, "enabled_required");
      const integration = await provider.toggleIntegration(c.req.param("id"), body.enabled, actorOf(c));
      return c.json({ ok: true, integration });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/diagnostics", async (c) => {
    try {
      return c.json({ ok: true, diagnostics: await provider.getDiagnostics() });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/audit", async (c) => {
    try {
      const limitRaw = Number(c.req.query("limit") ?? 100);
      const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.round(limitRaw))) : 100;
      return c.json({ ok: true, entries: await provider.getAudit(limit) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  return app;
}

function contentDir(): string {
  if (process.env.GRIHA_MINI_APP_DIST) return process.env.GRIHA_MINI_APP_DIST;
  const here = path.dirname(fileURLToPath(import.meta.url));
  // works both from src/routes (tsx) and dist/routes (build)
  return path.resolve(here, "../../../mini-app/dist");
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
};

/** Serve the built Mini App static SPA from /mini. */
export function miniStaticRoutes(): Hono {
  const app = new Hono();
  const notBuilt = () =>
    `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Пульт Гриши</title><body style="font-family:system-ui;padding:24px"><h1>Пульт Гриши</h1><p>Frontend ещё не собран. Выполните <code>npm run build -w @griha/mini-app</code>.</p></body></html>`;

  // Root mount is used when Pult owns the whole Mini App host (e.g. mini.67coffee.ru).
  app.get("/", () => serveFile("index.html"));
  for (const file of ["app.js", "api.js", "guards.js", "styles.css"]) {
    app.get(`/${file}`, () => serveFile(file));
  }
  for (const prefix of ["mini", "pult"]) {
    app.get(`/${prefix}`, (c) => c.redirect(`/${prefix}/`, 302));
    app.get(`/${prefix}/`, () => serveFile("index.html"));
    app.get(`/${prefix}/:file`, (c) => serveFile(c.req.param("file")));
  }
  return app;

  function serveFile(requested: string): Response {
    if (!/^[A-Za-z0-9._-]+$/.test(requested) || requested.includes("..")) {
      return htmlResponse("Not found", 404);
    }
    const dir = contentDir();
    const file = path.join(dir, requested);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (requested === "index.html") return htmlResponse(notBuilt(), 200);
      return htmlResponse("Not found", 404);
    }
    const ext = path.extname(requested).toLowerCase();
    const body = fs.readFileSync(file);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": requested === "index.html" ? "no-cache" : "public, max-age=300",
      },
    });
  }

  function htmlResponse(body: string, status: number): Response {
    return new Response(body, {
      status,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
}
