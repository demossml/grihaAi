import { randomUUID } from "node:crypto";
import type { ActorContext } from "../contracts/actor.js";
import { intersectScopes, roleScopes } from "../contracts/actor.js";
import type { SubagentSpec } from "./SubagentSpec.js";

export interface SubagentContext {
  readonly parentActor: ActorContext;
  readonly childActor: ActorContext;
  readonly spec: SubagentSpec;
  readonly depth: number;
  readonly maxDepth: number;
  readonly maxTokens: number;
  readonly maxWallMs: number;
  readonly allowedArtifactTypes: readonly string[];
}

export function deriveSubagentActor(
  parent: ActorContext,
  spec: SubagentSpec,
  requestedScopes?: readonly string[],
  childId?: string,
): ActorContext {
  const parentScopes = parent.role === "owner" ? (parent.scopes.length > 0 ? parent.scopes : ["*"]) : intersectScopes(roleScopes(parent.role), parent.scopes);
  const effectiveParent = parentScopes.length > 0 ? parentScopes : [];
  const roleAllowed = spec.allowedScopes;
  const requested = requestedScopes?.length ? requestedScopes : roleAllowed;
  const combined = effectiveParent.includes("*") ? requested : intersectScopes(effectiveParent, requested);
  const finalScopes = intersectScopes(combined, roleAllowed);
  return {
    ...parent,
    userId: parent.userId,
    tenantId: parent.tenantId,
    channel: parent.channel,
    sessionId: childId ?? `sub_${randomUUID()}`,
    scopes: finalScopes,
    traceId: `${parent.traceId}:sub:${randSuffix()}`,
    role: parent.role === "owner" ? "owner" : parent.role === "admin" ? "employee" : parent.role,
    timezone: parent.timezone,
  };
}

function randSuffix(): string {
  return randomUUID().slice(0, 8);
}

export function createSubagentContext(input: {
  readonly parent: ActorContext;
  readonly spec: SubagentSpec;
  readonly depth: number;
  readonly requestedScopes?: readonly string[];
}): SubagentContext {
  const childActor = deriveSubagentActor(input.parent, input.spec, input.requestedScopes);
  return {
    parentActor: input.parent,
    childActor,
    spec: input.spec,
    depth: input.depth,
    maxDepth: input.spec.maxDepth,
    maxTokens: input.spec.maxTokens,
    maxWallMs: input.spec.maxWallMs,
    allowedArtifactTypes: input.spec.allowedArtifactTypes,
  };
}

export function inheritScopes(parent: ActorContext, spec: SubagentSpec, requested: readonly string[] = spec.allowedScopes): readonly string[] {
  return deriveSubagentActor(parent, spec, requested).scopes;
}
