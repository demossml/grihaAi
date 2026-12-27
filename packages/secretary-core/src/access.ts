/**
 * Pi Roam-inspired access model for Grisha.
 * Pure resolver: roles inherit through workspaces/chats; `private` cuts inheritance
 * except for admin grants above the boundary; ticks are kind capabilities with
 * per-place override/disable rules.
 */

export type AccessRole = "none" | "viewer" | "participant" | "editor" | "admin";
export type PartyKind = "person" | "group" | "agent";
export type TickAudience = "people" | "agents" | "all";
export type AccessRuleEffect = "override" | "disable";

export interface Party {
  kind: PartyKind;
  id: string;
}

export interface Workspace {
  id: string;
  parentId?: string | null;
  private?: boolean;
}

export interface Thing {
  id: string;
  kind: string;
  workspaceId: string;
}

export interface RoleGrant {
  workspaceId?: string | null;
  thingId?: string | null;
  party: Party;
  role: AccessRole;
  reason?: string;
}

export interface TickDefinition {
  id: string;
  atLeast: AccessRole;
  to?: TickAudience;
}

export interface AccessRule {
  workspaceId?: string | null;
  thingId?: string | null;
  tick: string;
  effect: AccessRuleEffect;
  value?: boolean;
  reason?: string;
}

export interface AccessInput {
  workspaces: readonly Workspace[];
  things: readonly Thing[];
  grants: readonly RoleGrant[];
  ticks: readonly TickDefinition[];
  rules?: readonly AccessRule[];
  caller: Party;
  thingId: string;
  workspaceId?: string;
}

export interface AccessAnswer {
  role: AccessRole;
  ticks: Record<string, boolean>;
  allowed: string[];
  denied: string[];
  reasons: string[];
  privateBoundary: string | null;
}

export const ACCESS_ROLE_RANK: Record<AccessRole, number> = {
  none: 0,
  viewer: 1,
  participant: 2,
  editor: 3,
  admin: 4,
};

function normalizeThingRef(ref: string | { kind: string; id: string }): string {
  if (typeof ref === "string") return ref;
  return `${ref.kind}:${ref.id}`;
}

function workspaceAncestors(workspaces: readonly Workspace[], startId: string): Workspace[] {
  const byId = new Map(workspaces.map((item) => [item.id, item]));
  const chain: Workspace[] = [];
  const seen = new Set<string>();
  let current: Workspace | undefined = byId.get(startId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return chain;
}

/**
 * Resolve one effective role and tick answer for `caller` on a thing.
 * Grants on the thing itself and its workspace ancestry are considered.
 * The nearest private workspace blocks grants from its ancestors, except admin.
 */
export function resolveAccess(input: AccessInput): AccessAnswer {
  const outgoingThing = normalizeThingRef(input.thingId);
  const thing = input.things.find((item) => item.id === outgoingThing);
  const startWorkspaceId = input.workspaceId ?? thing?.workspaceId ?? "";
  const chain = startWorkspaceId ? workspaceAncestors(input.workspaces, startWorkspaceId) : [];
  const chainIds = new Set(chain.map((item) => item.id));
  const privateBoundary = chain.find((item) => item.private)?.id ?? null;

  let bestRole: AccessRole = "none";
  const reasons: string[] = [];
  const consider = (role: AccessRole, reason: string): void => {
    if (ACCESS_ROLE_RANK[role] > ACCESS_ROLE_RANK[bestRole]) {
      bestRole = role;
      reasons.length = 0;
      reasons.push(reason);
    } else if (role === bestRole && ACCESS_ROLE_RANK[role] > 0) {
      reasons.push(reason);
    }
  };

  for (const grant of input.grants) {
    if (grant.party.kind !== input.caller.kind || grant.party.id !== input.caller.id) continue;
    const grantThing = grant.thingId ? normalizeThingRef(grant.thingId) : null;
    if (grantThing && grantThing !== outgoingThing) continue;
    const grantWorkspace = grant.workspaceId ?? null;
    if (grantWorkspace && !chainIds.has(grantWorkspace)) continue;
    if (grantWorkspace && privateBoundary) {
      const grantIndex = chain.findIndex((item) => item.id === grantWorkspace);
      const boundaryIndex = chain.findIndex((item) => item.id === privateBoundary);
      if (grantIndex > boundaryIndex && grant.role !== "admin") continue;
    }
    if (!grantThing && !grantWorkspace) continue;
    consider(grant.role, grant.reason ?? `grant:${grantWorkspace ?? "thing"}:${grant.role}`);
  }

  const ticks: Record<string, boolean> = {};
  const allowed: string[] = [];
  const denied: string[] = [];

  for (const tick of input.ticks) {
    let value =
      ACCESS_ROLE_RANK[bestRole] >= ACCESS_ROLE_RANK[tick.atLeast] &&
      ((tick.to ?? "all") === "all" || ((tick.to ?? "all") === "agents") === (input.caller.kind === "agent"));
    const applicable = (input.rules ?? [])
      .filter((rule) => rule.tick === tick.id)
      .filter((rule) => (!rule.thingId || normalizeThingRef(rule.thingId) === outgoingThing) && (!rule.workspaceId || chainIds.has(rule.workspaceId)))
      .filter((rule) => {
        if (!privateBoundary || !rule.workspaceId) return true;
        const boundaryIndex = chain.findIndex((item) => item.id === privateBoundary);
        const ruleIndex = chain.findIndex((item) => item.id === rule.workspaceId);
        return ruleIndex >= 0 && ruleIndex <= boundaryIndex;
      })
      .sort((a, b) => {
        const rank = (rule: AccessRule): number => {
          if (rule.thingId) return 10_000;
          if (rule.workspaceId) {
            const index = chain.findIndex((item) => item.id === rule.workspaceId);
            return index >= 0 ? chain.length - index : 0;
          }
          return 0;
        };
        return rank(a) - rank(b);
      });
    for (const rule of applicable) {
      if (rule.effect === "disable") {
        value = false;
        reasons.push(rule.reason ?? `disable:${rule.tick}`);
      } else {
        value = rule.value ?? true;
        reasons.push(rule.reason ?? `override:${rule.tick}:${value}`);
      }
    }
    ticks[tick.id] = value;
    if (value) allowed.push(tick.id);
    else denied.push(tick.id);
  }

  return {
    role: bestRole,
    ticks,
    allowed,
    denied,
    reasons: [...new Set(reasons)],
    privateBoundary,
  };
}

export interface ToolSetDefinition {
  id: string;
  workspaceId?: string | null;
  tools: readonly string[];
}

export interface ToolSwitch {
  workspaceId?: string | null;
  userId?: string | null;
  tool: string;
  enabled: boolean;
  reason?: string;
}

/**
 * Resolve effective tool names for a workspace/user from ordered tool sets and
 * layered switches (global -> workspace ancestry -> user). `disable` wins inside
 * the same layer; a more specific layer overrides older layers.
 */
export function resolveToolSwitches(input: {
  toolSets: readonly ToolSetDefinition[];
  switches: readonly ToolSwitch[];
  workspaceChain?: readonly string[];
  userId?: string | null;
  baseTools?: readonly string[];
}): { tools: string[]; reasons: string[] } {
  const chain = new Set(input.workspaceChain ?? []);
  const enabled = new Set<string>(input.baseTools ?? []);
  const base = new Set<string>(input.baseTools ?? []);
  const reasons: string[] = [];

  const orderedSets = [...input.toolSets].sort((a, b) => (a.workspaceId ? 1 : 0) - (b.workspaceId ? 1 : 0));
  for (const set of orderedSets) {
    if (set.workspaceId && !chain.has(set.workspaceId)) continue;
    for (const tool of set.tools) {
      if (base.size === 0 || base.has(tool)) enabled.add(tool);
    }
    reasons.push(`set:${set.id}`);
  }
  const layer = (sw: ToolSwitch): number => (sw.userId ? 2 : sw.workspaceId ? 1 : 0);
  const ordered = [...input.switches]
    .filter((sw) => !sw.userId || sw.userId === input.userId)
    .filter((sw) => !sw.workspaceId || chain.has(sw.workspaceId))
    .sort((a, b) => layer(a) - layer(b));
  for (const sw of ordered) {
    if (sw.enabled) {
      if (base.size === 0 || base.has(sw.tool)) enabled.add(sw.tool);
    } else {
      enabled.delete(sw.tool);
    }
    reasons.push(`${sw.enabled ? "enable" : "disable"}:${sw.tool}${sw.reason ? `:${sw.reason}` : ""}`);
  }
  return { tools: [...enabled].sort(), reasons };
}

export function roleAtLeast(role: AccessRole, minimum: AccessRole): boolean {
  return ACCESS_ROLE_RANK[role] >= ACCESS_ROLE_RANK[minimum];
}

export function tickAllowed(answer: AccessAnswer, tickId: string): boolean {
  return answer.ticks[tickId] === true;
}
