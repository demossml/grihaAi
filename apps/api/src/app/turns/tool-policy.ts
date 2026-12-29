import { getToolCatalogEntry } from "@griha/tool-catalog";

export interface EffectiveToolPolicy {
  allowedToolNames: ReadonlySet<string> | null;
  skillToolAllowlist: ReadonlySet<string> | null;
  profileAllowedTools: ReadonlySet<string> | null;
  operationMode?: "plan" | "act";
}

/**
 * Инструменты, которые в plan-режиме недоступны, даже если в каталоге они помечены
 * `write: false`: http_request умеет POST/DELETE, skill_run* запускает произвольный код.
 */
const PLAN_UNSAFE_TOOLS: ReadonlySet<string> = new Set([
  "http_request",
  "skill_run",
  "skill_run_code",
  "skill_create",
  "skill_test",
  "skill_activate",
  "skill_rollback",
  "skill_delete",
]);

export function isPlanSafe(name: string): boolean {
  if (name === "plan_submit") return true;
  if (PLAN_UNSAFE_TOOLS.has(name)) return false;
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
