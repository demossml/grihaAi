/**
 * Permission-mode ceilings and narrowing (adapted from T3 Code DispatchModeLimit.ts, MIT).
 * Rights can only narrow: a caller/child session never exceeds its limit or a ceiling.
 */
import type { ToolRisk } from "@griha/core";

export type PermissionMode = "readonly" | "strict" | "default" | "auto_safe";

const PERMISSION_RANK: Record<PermissionMode, number> = {
  readonly: 0,
  strict: 1,
  default: 2,
  auto_safe: 3,
};

export function isPermissionModeAbove(mode: PermissionMode, limit: PermissionMode): boolean {
  return PERMISSION_RANK[mode] > PERMISSION_RANK[limit];
}

export function exceededPermissionModeLimit(
  limit: PermissionMode,
  requested: PermissionMode,
): boolean {
  return isPermissionModeAbove(requested, limit);
}

export function narrowPermissionMode(
  limit: PermissionMode | undefined,
  requested: PermissionMode | undefined,
): PermissionMode | undefined {
  if (limit === undefined) return requested;
  if (requested === undefined) return limit;
  return PERMISSION_RANK[requested] <= PERMISSION_RANK[limit] ? requested : limit;
}

export interface ModeCeilingRefusal {
  requested: PermissionMode;
  limit: PermissionMode;
}

export function permissionModeCeilingRefusal(
  limit: PermissionMode,
  requested: PermissionMode,
): ModeCeilingRefusal | undefined {
  return isPermissionModeAbove(requested, limit) ? { requested, limit } : undefined;
}

export type ToolApprovalDecision = "allow" | "require_approval" | "deny";

/** Decide whether a tool may run under a permission mode (T3-style honest modes). */
export function toolApprovalDecision(
  mode: PermissionMode,
  risk: ToolRisk,
  requiresApproval = false,
  write = false,
): ToolApprovalDecision {
  if (mode === "readonly") return !write && risk === "low" && !requiresApproval ? "allow" : "deny";
  if (requiresApproval) return "require_approval";
  if (mode === "strict") return risk === "low" ? "allow" : "require_approval";
  if (mode === "auto_safe") return risk === "high" ? "require_approval" : "allow";
  return risk === "high" ? "require_approval" : "allow";
}
