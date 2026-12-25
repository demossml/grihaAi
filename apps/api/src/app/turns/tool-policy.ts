import { getToolCatalogEntry } from "@griha/tool-catalog";

export interface EffectiveToolPolicy {
  allowedToolNames: ReadonlySet<string> | null;
  skillToolAllowlist: ReadonlySet<string> | null;
  profileAllowedTools: ReadonlySet<string> | null;
  operationMode?: "plan" | "act";
}

function isPlanSafe(name: string): boolean {
  if (name === "plan_submit") return true;
  const entry = getToolCatalogEntry(name);
  return Boolean(entry && entry.write === false);
}

export function isToolAllowedByPolicy(name: string, policy: EffectiveToolPolicy): boolean {
  if (policy.allowedToolNames && !policy.allowedToolNames.has(name)) return false;
  if (policy.skillToolAllowlist && !policy.skillToolAllowlist.has(name)) return false;
  if (policy.profileAllowedTools && !policy.profileAllowedTools.has(name)) return false;
  if (policy.operationMode === "plan" && !isPlanSafe(name)) return false;
  return true;
}

export function filterToolsByPolicy(names: readonly string[], policy: EffectiveToolPolicy): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (isToolAllowedByPolicy(name, policy)) result.push(name);
  }
  return result;
}

export function effectiveToolPolicy(input: {
  allowedToolNames: ReadonlySet<string> | null;
  skillToolAllowlist: ReadonlySet<string> | null;
  profileAllowedTools: readonly string[] | null;
  operationMode?: "plan" | "act";
}): EffectiveToolPolicy {
  return {
    allowedToolNames: input.allowedToolNames,
    skillToolAllowlist: input.skillToolAllowlist,
    profileAllowedTools: input.profileAllowedTools ? new Set(input.profileAllowedTools) : null,
    ...(input.operationMode ? { operationMode: input.operationMode } : {}),
  };
}
