/**
 * U09 — per-workspace skill filtering.
 *
 * Default stays 1:1 (no rows in `workspace_skills` → all skills), so cleaning
 * and every existing skill keep working until an owner restricts a workspace.
 * `core` is always injected.
 */
import type { SkillMeta } from "@griha/skills";
import { getWorkspaceService } from "./WorkspaceService.js";

/** Skills, которые нельзя отключить (базовый prompt). */
export const ALWAYS_ENABLED_SKILLS: readonly string[] = ["core"];

/**
 * `enabled === undefined` → все skills (legacy). Иначе — только включённые
 * плюс `core` (даже если его забыли включить).
 */
export function filterSkillsForWorkspace(
  skills: SkillMeta[],
  enabled: string[] | undefined,
): SkillMeta[] {
  if (enabled === undefined) return skills;
  const allowed = new Set(enabled.map((s) => s.trim()).filter(Boolean));
  for (const name of ALWAYS_ENABLED_SKILLS) allowed.add(name);
  return skills.filter((s) => allowed.has(s.name));
}

/** Enabled-список для workspace текущего чата (undefined = все). */
export function getEnabledSkillsForChat(chatId: string | undefined): string[] | undefined {
  if (!chatId) return undefined;
  try {
    const svc = getWorkspaceService();
    const workspace = svc.getByChat(chatId);
    if (!workspace) return undefined;
    return svc.enabledSkillIds(workspace.id);
  } catch {
    return undefined;
  }
}
