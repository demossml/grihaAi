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
import type { SimulationInput } from "../mini-app/catalog.js";

declare module "hono" {
  interface ContextVariableMap {
    miniMe?: MiniAuthUser & { role: "owner" };
  }
}

export interface MiniRoutesOptions {
  provider: MiniAppProvider;
  auth?: MiniAuthConfig;
  now?: () => Date;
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

  app.post("/approvals/:id/decision", async (c) => {
    try {
      const body = await readJsonBody(c);
      const decision = body.decision === "approve" || body.decision === "deny" ? body.decision : null;
      if (!decision) throw new MiniAppError(400, "decision_invalid");
      const actorId = c.get("miniMe")?.userId ?? actorOf(c);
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

  app.get("/widgets", async (c) => {
    try {
      return c.json({ ok: true, widgets: await provider.listWidgets() });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/widgets", async (c) => {
    try {
      const body = await readJsonBody(c);
      const title = typeof body.title === "string" ? body.title : "";
      const description = typeof body.description === "string" ? body.description : undefined;
      const widget = await provider.createWidget({ title, ...(description ? { description } : {}) }, actorOf(c));
      return c.json({ ok: true, widget });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.delete("/widgets/:id", async (c) => {
    try {
      const result = await provider.deleteWidget(c.req.param("id"), actorOf(c));
      return c.json(result);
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

  app.get("/mini", () => serveFile("index.html"));
  app.get("/mini/", () => serveFile("index.html"));
  app.get("/mini/:file", (c) => serveFile(c.req.param("file")));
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
