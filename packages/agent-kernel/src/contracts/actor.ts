import { z } from "zod";
import type { Role } from "@griha/secretary-core";

export type Channel = "pwa" | "telegram" | "mini_app" | "api" | "system" | "cli" | "cron";

export interface ActorContext {
  readonly tenantId: string;
  readonly userId: string;
  readonly channel: Channel;
  readonly conversationId?: string;
  readonly roomId?: string;
  readonly spaceId?: string;
  readonly sessionId?: string;
  readonly deviceId?: string;
  readonly role: Role;
  readonly scopes: readonly string[];
  readonly permissionProfileId?: string;
  readonly timezone: string;
  readonly traceId: string;
}

export const actorContextSchema = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  channel: z.enum(["pwa", "telegram", "mini_app", "api", "system", "cli", "cron"]),
  conversationId: z.string().min(1).optional(),
  roomId: z.string().min(1).optional(),
  spaceId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  deviceId: z.string().min(1).optional(),
  role: z.enum(["owner", "admin", "employee", "member", "viewer"]),
  scopes: z.array(z.string().min(1)),
  permissionProfileId: z.string().min(1).optional(),
  timezone: z.string().min(1),
  traceId: z.string().min(1),
});

export function parseActorContext(value: unknown): ActorContext {
  return actorContextSchema.parse(value);
}

export function intersectScopes(
  parent: readonly string[],
  requested: readonly string[],
): readonly string[] {
  if (parent.length === 0 || requested.length === 0) return [];
  const allowed = new Set(parent);
  return requested.filter((scope) => allowed.has(scope)).filter((scope, index, list) => list.indexOf(scope) === index);
}

export function roleScopes(role: Role): readonly string[] {
  switch (role) {
    case "owner":
      return ["*"];
    case "admin":
      return ["chat:read", "chat:write", "rooms:read", "rooms:write", "memory:read", "memory:write", "tools:read", "tools:write", "runs:read", "runs:write", "artifacts:read", "artifacts:write", "approvals:read", "approvals:decide", "finance:read", "finance:write", "browser:read"];
    case "employee":
      return ["chat:read", "chat:write", "rooms:read", "memory:read", "memory:write", "tools:read", "tools:write", "runs:read", "runs:write", "artifacts:read", "artifacts:write"];
    case "member":
      return ["chat:read", "chat:write", "rooms:read", "memory:read", "tools:read", "runs:read", "artifacts:read"];
    case "viewer":
      return ["chat:read", "rooms:read", "memory:read", "tools:read", "runs:read", "artifacts:read"];
  }
}

export function hasScope(scopes: readonly string[], required: string): boolean {
  if (scopes.includes("*")) return true;
  return scopes.includes(required);
}

export function actorCanAccessTenant(actor: ActorContext, tenantId: string): boolean {
  return actor.tenantId === tenantId;
}
