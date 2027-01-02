/**
 * Route → capability table and enforcement middleware.
 * Inspired by T3 Code clientRpcPermissions/RpcAuthorization (MIT, Copyright (c) 2026 T3 Tools Inc.);
 * adapted to Griha's Hono /api/app routes and role capabilities.
 */
import type { MiddlewareHandler } from "hono";
import type { User } from "@griha/secretary-core";
import type { SecretaryStore } from "@griha/secretary-data";
import { appUser } from "./middleware.js";

interface CapabilityRule {
  method: string;
  pattern: RegExp;
  capability?: string;
  /** Альтернативные capabilities: запрос пропускается, если есть ЛЮБАЯ из [capability, ...anyOf]. */
  anyOf?: string[];
}

const RULES: CapabilityRule[] = [
  { method: "GET", pattern: /^\/me$/, capability: undefined },
  { method: "PATCH", pattern: /^\/me$/, capability: undefined },
  { method: "GET", pattern: /^\/assistant-style$/, capability: undefined },
  { method: "PATCH", pattern: /^\/assistant-style$/, capability: undefined },
  { method: "*", pattern: /^\/dev(?:\/|$)/, capability: "system.dev" },
  { method: "GET", pattern: /^\/audit$/, capability: "audit.read" },
  { method: "*", pattern: /^\/auth\//, capability: undefined },
  { method: "GET", pattern: /^\/security(?:\/|$)/, capability: "audit.read" },
  { method: "GET", pattern: /^\/usage$/, capability: "usage.read" },
  { method: "GET", pattern: /^\/observability(?:\/|$)/, capability: "usage.read" },
  { method: "GET", pattern: /^\/search(?:\/|$)/, capability: "chat" },
  { method: "GET", pattern: /^\/digest(?:\/|$)/, capability: "chat" },
  { method: "GET", pattern: /^\/assignments(?:\/|$)/, capability: "assignments.read" },
  { method: "POST", pattern: /^\/assignments\/[^/]+\/events$/, capability: "assignments.read" },
  { method: "GET", pattern: /^\/grants(?:\/|$)/, capability: "remote.control" },
  { method: "POST", pattern: /^\/grants$/, capability: "remote.control" },
  { method: "DELETE", pattern: /^\/grants\/[^/]+$/, capability: "remote.control" },
  { method: "POST", pattern: /^\/assignments$/, capability: "assignments.manage" },
  { method: "PATCH", pattern: /^\/assignments\/[^/]+$/, capability: "assignments.manage" },
  { method: "GET", pattern: /^\/members(?:\/|$)/, capability: "remote.control" },
  { method: "PATCH", pattern: /^\/members\/[^/]+\/chat-access$/, capability: "remote.control" },
  { method: "PATCH", pattern: /^\/members\/[^/]+$/, capability: "remote.control" },
  { method: "GET", pattern: /^\/invites(?:\/|$)/, capability: "remote.control" },
  { method: "POST", pattern: /^\/invites$/, capability: "invites.manage" },
  { method: "DELETE", pattern: /^\/invites\/[^/]+$/, capability: "invites.manage" },
  { method: "GET", pattern: /^\/environments(?:\/|$)/, capability: "remote.control" },
  { method: "POST", pattern: /^\/environments(?:\/|$)/, capability: "remote.control" },
  { method: "DELETE", pattern: /^\/environments(?:\/|$)/, capability: "remote.control" },
  { method: "GET", pattern: /^\/mcp(?:\/|$)/, capability: "integrations" },
  { method: "GET", pattern: /^\/connectors(?:\/|$)/, capability: "integrations" },
  { method: "POST", pattern: /^\/connectors(?:\/|$)/, capability: "integrations" },
  { method: "POST", pattern: /^\/approvals\/[^/]+\/decide$/, capability: "approvals.decide" },
  { method: "GET", pattern: /^\/approvals(?:\/|$)/, capability: "approvals.read" },
  { method: "*", pattern: /^\/inbox(?:\/|$)/, capability: "chat" },
  { method: "*", pattern: /^\/tool-sets(?:\/|$)/, capability: "rooms" },
  { method: "*", pattern: /^\/session-states(?:\/|$)/, capability: "rooms" },
  { method: "GET", pattern: /^\/jobs(?:\/|$)/, capability: "jobs.read" },
  { method: "POST", pattern: /^\/jobs$/, capability: "jobs.write" },
  { method: "POST", pattern: /^\/jobs\/[^/]+\/cancel$/, capability: "jobs.write" },
  { method: "GET", pattern: /^\/providers(?:\/catalog)?$/, capability: "providers.read" },
  { method: "POST", pattern: /^\/providers$/, capability: "providers.manage" },
  { method: "PATCH", pattern: /^\/providers\/[^/]+$/, capability: "providers.manage" },
  { method: "DELETE", pattern: /^\/providers\/[^/]+$/, capability: "providers.manage" },
  { method: "POST", pattern: /^\/providers\/[^/]+\/(?:test|activate)$/, capability: "providers.manage" },
  // Личный чат: полный "chat" ИЛИ узкая personal_chat (выдаётся персональным оверрайдом не-админам).
  { method: "*", pattern: /^\/chat(?:\/|$)/, capability: "chat", anyOf: ["personal_chat"] },
  { method: "*", pattern: /^\/spaces(?:\/|$)/, capability: "rooms" },
  { method: "*", pattern: /^\/rooms(?:\/|$)/, capability: "rooms" },
  { method: "*", pattern: /^\/room-invites(?:\/|$)/, capability: "rooms" },
  { method: "*", pattern: /^\/sync(?:\/|$)/, capability: "chat", anyOf: ["personal_chat"] },
  { method: "GET", pattern: /^\/knowledge(?:\/|$)/, capability: "memory.read" },
  { method: "*", pattern: /^\/knowledge(?:\/|$)/, capability: "memory.write" },
  { method: "*", pattern: /^\/devices(?:\/|$)/, capability: "remote.control" },
  { method: "*", pattern: /^\/host(?:\/|$)/, capability: "remote.control" },
  { method: "*", pattern: /^\/runtime(?:\/|$)/, capability: "runtime.manage" },
  { method: "*", pattern: /^\/policy(?:\/|$)/, capability: "policy.manage" },
  { method: "*", pattern: /^\/workspaces(?:\/|$)/, capability: "workspace.checkpoint" },
  { method: "*", pattern: /^\/plans(?:\/|$)/, capability: "plan.approve" },
  { method: "*", pattern: /^\/agent-profiles(?:\/|$)/, capability: "workspace.manage" },
  { method: "*", pattern: /^\/evals(?:\/|$)/, capability: "evals.run" },
  { method: "*", pattern: /^\/hooks(?:\/|$)/, capability: "hooks.manage" },
  { method: "*", pattern: /^\/automations(?:\/|$)/, capability: "automation.manage" },
  { method: "*", pattern: /^\/goals(?:\/|$)/, capability: "goal.manage" },
  { method: "*", pattern: /^\/permissions(?:\/|$)/, capability: "permissions.manage" },
  { method: "*", pattern: /^\/plugins(?:\/|$)/, capability: "plugins.manage" },
  { method: "*", pattern: /^\/progress(?:\/|$)/, capability: "usage.read" },
  { method: "*", pattern: /^\/voice-live(?:\/|$)/, capability: "voice.read" },
  { method: "*", pattern: /^\/url-context(?:\/|$)/, capability: "chat" },
  { method: "*", pattern: /^\/acp(?:\/|$)/, capability: "acp.manage" },
  { method: "*", pattern: /^\/subagents(?:\/|$)/, capability: "goal.manage" },
  { method: "*", pattern: /^\/channels(?:\/|$)/, capability: "connectors.manage" },
  { method: "*", pattern: /^\/kanban(?:\/|$)/, capability: "kanban.manage" },
  { method: "*", pattern: /^\/watch(?:\/|$)/, capability: "watch.manage" },
  { method: "*", pattern: /^\/qa(?:\/|$)/, capability: "qa.run" },
  { method: "*", pattern: /^\/cli-tools(?:\/|$)/, capability: "remote.control" },
  { method: "*", pattern: /^\/workflows(?:\/|$)/, capability: "chat" },
  { method: "*", pattern: /^\/app-mcp(?:\/|$)/, capability: "integrations" },
  { method: "GET", pattern: /^\/voice(?:\/|$)/, capability: "voice.read" },
  { method: "PATCH", pattern: /^\/voice\/settings$/, capability: "voice" },
  { method: "POST", pattern: /^\/voice(?:\/|$)/, capability: "voice" },
  { method: "GET", pattern: /^\/skills(?:\/|$)/, capability: "chat" },
  { method: "POST", pattern: /^\/skills\/import(?:\/|$)/, capability: "remote.control" },
  { method: "DELETE", pattern: /^\/skills\/[^/]+$/, capability: "remote.control" },
  { method: "PATCH", pattern: /^\/skills\/[^/]+$/, capability: "chat" },
  { method: "*", pattern: /^\/secrets(?:\/|$)/, capability: "chat" },
  { method: "POST", pattern: /^\/attachments$/, capability: "files" },
  { method: "GET", pattern: /^\/attachments\/[^/]+$/, capability: "files" },
  { method: "DELETE", pattern: /^\/attachments\/[^/]+$/, capability: "files" },
  { method: "GET", pattern: /^\/memory(?:\/|$)/, capability: "memory.read" },
  { method: "*", pattern: /^\/memory(?:\/|$)/, capability: "memory.write" },
  { method: "*", pattern: /^\/(?:tasks|reminders|events|calendar|schedule-prefs|proposals)(?:\/|$)/, capability: "tasks" },
  { method: "GET", pattern: /^\/finance(?:\/|$)/, capability: "finance.read" },
  { method: "*", pattern: /^\/finance(?:\/|$)/, capability: "finance.write" },
  { method: "GET", pattern: /^\/widgets(?:\/|$)/, capability: "widgets.read" },
  { method: "POST", pattern: /^\/widgets(?:\/|$)/, capability: "widgets.write" },
  { method: "DELETE", pattern: /^\/widgets\/[^/]+$/, capability: "widgets.write" },
  { method: "GET", pattern: /^\/push(?:\/|$)/, capability: "notifications.read" },
  { method: "POST", pattern: /^\/push\/subscriptions$/, capability: "notifications.manage" },
  { method: "POST", pattern: /^\/push\/test$/, capability: "notifications.manage" },
  { method: "POST", pattern: /^\/push\/notifications\/[^/]+\/read$/, capability: "notifications.manage" },
  { method: "POST", pattern: /^\/push\/notifications\/read-all$/, capability: "notifications.manage" },
  { method: "PUT", pattern: /^\/push\/preferences$/, capability: "notifications.manage" },
  { method: "PATCH", pattern: /^\/push\/preferences$/, capability: "notifications.manage" },
  { method: "DELETE", pattern: /^\/push\/subscriptions\/[^/]+$/, capability: "notifications.manage" },
  // FU-SEC-01: запуск операции API-скилла — capability "chat" (viewer ⇒ viewerWriteBlocked ⇒ 403).
  { method: "POST", pattern: /^\/skills\/[^/]+\/operations\/[^/]+\/run$/, capability: "chat" },
  // FU-SEC-01: драфты/approvals API-скиллов — только с remote.control (у viewer/member его нет).
  { method: "*", pattern: /^\/skills\/api-skills(?:\/|$)/, capability: "remote.control" },
  // FU-SEC-01: fail-closed — любой неописанный не-GET /skills/* требует "chat".
  { method: "*", pattern: /^\/skills(?:\/|$)/, capability: "chat" },
  { method: "GET", pattern: /^\/artifacts(?:\/|$)/, capability: "usage.read" },
  { method: "GET", pattern: /^\/runs(?:\/|$)/, capability: "usage.read" },
  { method: "*", pattern: /^\/action-center(?:\/|$)/, capability: "usage.read" },
];

export function normalizeAppPath(path: string): string {
  for (const prefix of ["/pult/api/app", "/api/app"]) {
    if (path === prefix) return "/";
    if (path.startsWith(`${prefix}/`)) return path.slice(prefix.length);
  }
  return path;
}

function matchRule(method: string, fullPath: string): CapabilityRule | null {
  const path = normalizeAppPath(fullPath);
  for (const rule of RULES) {
    if (rule.method !== "*" && rule.method !== method) continue;
    if (rule.pattern.test(path)) return rule;
  }
  return null;
}

export function requiredCapabilityForRequest(method: string, fullPath: string): string | null {
  return matchRule(method, fullPath)?.capability ?? null;
}

/**
 * Список допустимых capabilities для маршрута: запрос разрешён, если у пользователя есть
 * ЛЮБАЯ из них. Для обычных маршрутов это одна capability; для /chat и /sync — ["chat", "personal_chat"].
 */
export function requiredCapabilitiesForRequest(method: string, fullPath: string): string[] {
  const rule = matchRule(method, fullPath);
  if (!rule?.capability) return [];
  return [rule.capability, ...(rule.anyOf ?? [])];
}

const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Invariant: tenant viewer => read-only.
 * Viewer keeps read access to conversations (capability "chat"), but any mutating
 * chat request (new conversation, message, reminder, steer/cancel, members,
 * settings, attachments) is rejected regardless of the conversation role.
 */
export function sessionScopeAllowsRequest(method: string, fullPath: string, scopes: readonly string[] | undefined): boolean {
  if (!scopes || scopes.length === 0 || scopes.includes("*")) return true;
  const path = normalizeAppPath(fullPath);
  const read = READ_ONLY_METHODS.has(method.toUpperCase());
  if (path === "/me") return true;
  if (path === "/auth/logout") return true;
  if (path.startsWith("/auth/")) return read ? scopes.includes("read") : scopes.includes("write");
  if (path.startsWith("/host")) {
    if (read) return scopes.includes("host:read");
    return scopes.includes("host:write") || scopes.includes("host:exec") || scopes.includes("host:install") || scopes.includes("host:self_update");
  }
  if (path.startsWith("/cli-tools")) {
    if (read) return scopes.includes("host:read") || scopes.includes("host:install") || scopes.includes("host:exec");
    if (path === "/cli-tools/invoke") return scopes.includes("host:exec");
    return scopes.includes("host:install");
  }
  if (path.startsWith("/devices")) {
    return read ? scopes.includes("read") || scopes.includes("remote.control") : scopes.includes("write") || scopes.includes("remote.control");
  }
  if (path.startsWith("/knowledge") || path.startsWith("/memory")) {
    return read ? scopes.includes("read") || scopes.includes("memory:read") : scopes.includes("write") || scopes.includes("memory:write");
  }
  if (path.startsWith("/chat") || path.startsWith("/sync") || path.startsWith("/workflows") || path.startsWith("/spaces") || path.startsWith("/rooms") || path.startsWith("/room-invites")) {
    return read ? scopes.includes("read") || scopes.includes("chat:read") : scopes.includes("write") || scopes.includes("chat:write");
  }
  return read ? scopes.includes("read") : scopes.includes("write") || scopes.includes("chat:write");
}

/**
 * AUTH-01: scopes granted to a new device/session must be a subset of the caller's scopes.
 * A scope-limited session may not mint an unscoped (unlimited) or a wider-scoped grant.
 */
export function sessionScopesAllowGrant(
  sessionScopes: readonly string[] | undefined,
  grantedScopes: readonly string[] | undefined,
): boolean {
  const sessionList = (sessionScopes ?? []).map((scope) => scope.trim()).filter(Boolean);
  if (sessionScopes === undefined || sessionList.length === 0 || sessionList.includes("*")) return true;
  const grantedList = (grantedScopes ?? []).map((scope) => scope.trim()).filter(Boolean);
  if (grantedList.length === 0 || grantedList.includes("*")) return false;
  return grantedList.every((scope) => sessionList.includes(scope));
}

export function viewerWriteBlocked(method: string, fullPath: string): boolean {
  if (READ_ONLY_METHODS.has(method.toUpperCase())) return false;
  const capability = requiredCapabilityForRequest(method, fullPath);
  return capability === "chat" || capability === "rooms" || capability === "files";
}

export function capabilityDenied(
  store: SecretaryStore,
  user: User,
  capability: string,
  path: string,
): void {
  store.appendAudit({
    tenantId: user.tenantId,
    userId: user.id,
    action: "capability.denied",
    targetType: "route",
    targetId: path,
    meta: { capability },
  });
}

export function requireAppCapability(store: SecretaryStore): MiddlewareHandler {
  return async (c, next) => {
    let user: User;
    try {
      user = appUser(c);
    } catch {
      return c.json({ ok: false, error: "app_auth_required" }, 401);
    }
    const session = c.get("appSession");
    if (session?.scopes && !sessionScopeAllowsRequest(c.req.method, c.req.path, session.scopes)) {
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "device.scope_denied",
        targetType: "route",
        targetId: normalizeAppPath(c.req.path),
        meta: { method: c.req.method, scopes: session.scopes },
      });
      return c.json({ ok: false, error: "scope_denied", details: { scopes: session.scopes } }, 403);
    }
    const capabilities = requiredCapabilitiesForRequest(c.req.method, c.req.path);
    if (capabilities.length > 0 && !capabilities.some((capability) => store.hasUserCapability(user, capability))) {
      const capability = capabilities[0];
      capabilityDenied(store, user, capability, normalizeAppPath(c.req.path));
      return c.json({ ok: false, error: "capability_denied", details: { capability, ...(capabilities.length > 1 ? { anyOf: capabilities } : {}) } }, 403);
    }
    if (user.role === "viewer" && viewerWriteBlocked(c.req.method, c.req.path)) {
      store.appendAudit({
        tenantId: user.tenantId,
        userId: user.id,
        action: "capability.denied",
        targetType: "route",
        targetId: normalizeAppPath(c.req.path),
        meta: { capability: "chat.write", reason: "tenant_viewer_read_only" },
      });
      return c.json({ ok: false, error: "conversation_read_only", details: { capability: "chat.write" } }, 403);
    }
    await next();
  };
}
