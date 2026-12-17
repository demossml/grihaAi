/**
 * Widget API: /api/widgets/*.
 *
 * Separate from owner-only /api/mini/*: any Telegram user with a valid
 * initData signature can obtain a widget session, but access to each widget is
 * checked by access policy + launch token + chat membership.
 */
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import {
  MiniAuthError,
  issueWidgetSessionToken,
  resolveMiniAuthConfig,
  validateTelegramInitData,
  verifyWidgetSessionToken,
  type MiniAuthConfig,
  type MiniAuthUser,
  type WidgetSessionPayload,
} from "../mini-app/auth.js";
import type { WidgetRepository } from "@griha/widgets";
import {
  evaluateWidgetAccess,
  validateWidgetDocument,
  type WidgetAccessCheckInput,
  type WidgetAccessResult,
  type WidgetAction,
  type WidgetDocument,
  type WidgetRecord,
} from "@griha/widgets";

declare module "hono" {
  interface ContextVariableMap {
    widgetViewer?: WidgetSessionPayload;
  }
}

export type MembershipCheck = { isMember: boolean; isAdmin?: boolean } | null;

export interface WidgetRoutesOptions {
  repo: WidgetRepository;
  auth?: MiniAuthConfig;
  now?: () => Date;
  membershipChecker?: (chatId: string, userId: string) => Promise<MembershipCheck>;
  actionHandler?: (input: {
    widget: WidgetRecord;
    action: WidgetAction;
    viewer: MiniAuthUser;
    payload: Record<string, unknown>;
  }) => Promise<{ ok: boolean; result?: unknown; error?: string }>;
  /** v2 live data provider: returns an updated document for POST /:id/refresh. */
  refreshHandler?: (input: { widget: WidgetRecord; viewer: MiniAuthUser }) => Promise<WidgetDocument | null>;
}

class WidgetRouteError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "WidgetRouteError";
    this.status = status;
    this.code = code;
  }
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function errorResponse(error: unknown): Response {
  if (error instanceof MiniAuthError) {
    return jsonResponse({ ok: false, error: error.code, message: error.code }, error.status);
  }
  if (error instanceof WidgetRouteError) {
    return jsonResponse({ ok: false, error: error.code, message: error.code }, error.status);
  }
  console.error("[widgets-api]", error instanceof Error ? error.message : String(error));
  return jsonResponse({ ok: false, error: "internal_error", message: "internal_error" }, 500);
}

async function readJsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const body = (await c.req.json()) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid");
    return body as Record<string, unknown>;
  } catch {
    throw new WidgetRouteError(400, "invalid_json");
  }
}

function makeDefaultMembershipChecker(options: WidgetRoutesOptions, now: () => Date) {
  const cache = new Map<string, { expiresAt: number; value: MembershipCheck }>();
  const ttlMs = 5 * 60 * 1000;
  return async (chatId: string, userId: string): Promise<MembershipCheck> => {
    // Group widgets work from a signed launch token without a Telegram network
    // round-trip. Set GRIHA_WIDGET_VERIFY_MEMBERSHIP=1 once griha-api can reach
    // Bot API through the tunnel to enforce strict chat membership.
    if (process.env.GRIHA_WIDGET_VERIFY_MEMBERSHIP !== "1") return null;
    const key = `${chatId}:${userId}`;
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now().getTime()) return cached.value;
    const auth = resolveMiniAuthConfig(options.auth);
    if (!auth.botToken) return null;
    try {
      const base = (process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/+$/, "");
      const url = `${base}/bot${auth.botToken}/getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${encodeURIComponent(userId)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const json = (await res.json()) as {
        ok?: boolean;
        result?: { status?: string; is_member?: boolean };
      };
      if (!json.ok || !json.result) return null;
      const status = json.result.status ?? "";
      const isAdmin = status === "creator" || status === "administrator";
      const isMember =
        isAdmin ||
        status === "member" ||
        (status === "restricted" && json.result.is_member !== false);
      const value: MembershipCheck = { isMember, isAdmin };
      cache.set(key, { expiresAt: now().getTime() + ttlMs, value });
      return value;
    } catch (err: unknown) {
      console.warn("[widgets-api] membership check failed:", err instanceof Error ? err.message : String(err));
      return null;
    }
  };
}

interface LoadedWidget {
  widget: WidgetRecord;
  viewer: WidgetSessionPayload;
  isOwner: boolean;
  launchTokenValid: boolean;
  membership: MembershipCheck;
  access: WidgetAccessResult;
}

export function createWidgetRoutes(options: WidgetRoutesOptions): Hono {
  const app = new Hono();
  const repo = options.repo;
  const now = options.now ?? (() => new Date());
  const checkMembership = options.membershipChecker ?? makeDefaultMembershipChecker(options, now);

  app.post("/auth", async (c) => {
    try {
      const body = await readJsonBody(c);
      const initData = typeof body.initData === "string" ? body.initData : "";
      const auth = resolveMiniAuthConfig(options.auth);
      if (!auth.botToken) throw new MiniAuthError(503, "mini_auth_not_configured");
      if (!auth.sessionSecret) throw new MiniAuthError(503, "session_secret_missing");
      const user = validateTelegramInitData(initData, {
        botToken: auth.botToken,
        maxAgeSec: auth.maxAgeSec,
        nowSec: Math.floor(now().getTime() / 1000),
      });
      const issued = issueWidgetSessionToken(user, auth.sessionSecret, {
        nowSec: Math.floor(now().getTime() / 1000),
      });
      return c.json({ ok: true, token: issued.token, expiresAt: issued.expiresAt, viewer: { ...user, role: "widget" } });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.use("*", async (c, next) => {
    if (c.req.path.endsWith("/auth")) {
      await next();
      return;
    }
    try {
      const auth = resolveMiniAuthConfig(options.auth);
      if (!auth.sessionSecret) throw new MiniAuthError(503, "session_secret_missing");
      const header = c.req.header("Authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
      if (!token) throw new MiniAuthError(401, "widget_auth_required");
      const payload = verifyWidgetSessionToken(token, auth.sessionSecret, Math.floor(now().getTime() / 1000));
      c.set("widgetViewer", payload);
      await next();
    } catch (error) {
      return errorResponse(error);
    }
  });

  function viewerOf(c: { get: (key: "widgetViewer") => WidgetSessionPayload | undefined }): WidgetSessionPayload {
    const viewer = c.get("widgetViewer");
    if (!viewer) throw new WidgetRouteError(401, "widget_auth_required");
    return viewer;
  }

  async function loadWidget(c: Parameters<typeof viewerOf>[0] & {
    req: { param: (name: string) => string; header: (name: string) => string | undefined; query: (name: string) => string | undefined };
  }, actionPermission?: WidgetAction["permission"]): Promise<LoadedWidget> {
    const viewer = viewerOf(c);
    const id = c.req.param("id");
    const widget = repo.get(id);
    if (!widget) throw new WidgetRouteError(404, "widget_not_found");
    const isOwner = widget.ownerUserId === viewer.userId;
    const launchToken = c.req.header("X-Widget-Launch-Token") ?? c.req.query("token") ?? undefined;
    const launchTokenValid = isOwner
      ? true
      : repo.validateAccessToken(widget.id, widget.access.chatId ?? null, launchToken);
    let membership: MembershipCheck = null;
    if (!isOwner && widget.access.mode === "chat" && widget.access.chatId) {
      membership = await checkMembership(widget.access.chatId, viewer.userId);
    }
    const input: WidgetAccessCheckInput = {
      widget,
      viewerUserId: viewer.userId,
      isOwner,
      launchTokenValid,
      membership,
      ...(actionPermission ? { actionPermission } : {}),
      now: now(),
    };
    if (
      process.env.GRIHA_WIDGET_VERIFY_MEMBERSHIP === "1" &&
      !isOwner &&
      widget.access.mode === "chat" &&
      membership === null
    ) {
      throw new WidgetRouteError(403, "membership_unverified");
    }
    const access = evaluateWidgetAccess(input);
    if (!access.allow) {
      const status = access.reason === "widget_revoked" || access.reason === "widget_expired" || access.reason === "widget_inactive" ? 410 : 403;
      throw new WidgetRouteError(status, access.reason);
    }
    return { widget, viewer, isOwner, launchTokenValid, membership, access };
  }

  function widgetPayload(loaded: LoadedWidget, actionPermission?: WidgetAction["permission"]) {
    const { widget, viewer, isOwner, launchTokenValid, membership } = loaded;
    const actions = (widget.document.actions ?? []).map((action) => {
      const check = evaluateWidgetAccess({
        widget,
        viewerUserId: viewer.userId,
        isOwner,
        launchTokenValid,
        membership,
        actionPermission: action.permission,
        now: now(),
      });
      return {
        id: action.id,
        label: action.label,
        ...(action.variant ? { variant: action.variant } : {}),
        ...(action.confirm ? { confirm: action.confirm } : {}),
        permission: action.permission,
        allowed: check.canAct,
      };
    });
    void actionPermission;
    return {
      id: widget.id,
      kind: widget.kind,
      title: widget.title,
      ...(widget.description ? { description: widget.description } : {}),
      version: widget.version,
      updatedAt: widget.updatedAt,
      ...(widget.expiresAt ? { expiresAt: widget.expiresAt } : {}),
      blocks: widget.document.blocks,
      actions,
      access: { mode: widget.access.mode, ...(widget.access.chatId ? { chatId: widget.access.chatId } : {}) },
      viewer: { userId: viewer.userId, isOwner },
    };
  }

  app.get("/:id", async (c) => {
    try {
      const loaded = await loadWidget(c);
      repo.recordEvent(loaded.widget.id, loaded.viewer.userId, "viewed", { version: loaded.widget.version });
      return c.json({ ok: true, widget: widgetPayload(loaded) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post("/:id/refresh", async (c) => {
    try {
      let loaded = await loadWidget(c);
      if (options.refreshHandler) {
        const refreshed = await options.refreshHandler({ widget: loaded.widget, viewer: loaded.viewer });
        if (refreshed) {
          const validated = validateWidgetDocument(refreshed);
          if (!validated.ok || !validated.document) {
            throw new WidgetRouteError(502, "widget_refresh_invalid");
          }
          const updated = repo.update(loaded.widget.id, loaded.widget.ownerUserId, { document: validated.document });
          if (updated) loaded = { ...loaded, widget: updated };
        }
      }
      repo.recordEvent(loaded.widget.id, loaded.viewer.userId, "refresh", { version: loaded.widget.version });
      return c.json({ ok: true, widget: widgetPayload(loaded) });
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post("/:id/actions/:actionId", async (c) => {
    try {
      const viewer = viewerOf(c);
      const actionId = c.req.param("actionId");
      const widget = repo.get(c.req.param("id"));
      if (!widget) throw new WidgetRouteError(404, "widget_not_found");
      const action = (widget.document.actions ?? []).find((a) => a.id === actionId);
      if (!action) throw new WidgetRouteError(404, "action_not_found");
      const loaded = await loadWidget(c, action.permission);
      if (!loaded.access.canAct) throw new WidgetRouteError(403, "action_forbidden");
      const body = await readJsonBody(c);
      const headerKey = c.req.header("Idempotency-Key") ?? "";
      const bodyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
      const idempotencyKey = headerKey.trim() || bodyKey || randomUUID();
      const existing = repo.getActionResult(widget.id, action.id, idempotencyKey);
      if (existing !== null) {
        return c.json({ ok: true, actionId: action.id, result: existing, idempotent: true });
      }
      const payload = typeof body.payload === "object" && body.payload !== null && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : {};
      let result: unknown;
      if (options.actionHandler) {
        const handled = await options.actionHandler({
          widget,
          action,
          viewer,
          payload,
        });
        if (!handled.ok) throw new WidgetRouteError(400, handled.error ?? "action_failed");
        result = handled.result ?? { status: "ok", actionId: action.id };
      } else {
        result = { status: "recorded", actionId: action.id, widgetVersion: widget.version };
      }
      repo.saveActionResult(widget.id, action.id, idempotencyKey, result);
      repo.recordEvent(widget.id, viewer.userId, `action:${action.id}`, {
        idempotencyKey,
        status: "recorded",
      });
      return c.json({ ok: true, actionId: action.id, result });
    } catch (error) {
      return errorResponse(error);
    }
  });

  return app;
}
