import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getConfigDir } from "@griha/config";

/**
 * Absolute path to the skills content directory shipped with this package.
 * From `dist/paths.js` (or `src/paths.ts` under tsx) this resolves to
 * `packages/skills/skills`.
 */
export function getSkillsRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "skills");
}

/** Root for user-owned/imported skills. Never points at the bundled package tree. */
export function getUserSkillsRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.GRIHA_SKILLS_USER_ROOT?.trim();
  if (override) return path.resolve(override);
  if (env.GRIHA_SKILLS_ROOT?.trim()) return path.resolve(env.GRIHA_SKILLS_ROOT.trim());
  return path.join(getConfigDir(), "skills");
}

export function getWorkspaceSkillsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getUserSkillsRoot(env), "workspace");
}

export function getImportedSkillsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getUserSkillsRoot(env), "imported");
}

/** Kept for diagnostic scripts; not used by discovery defaults. */
export function getDefaultUserHome(): string {
  return process.env.GRISH_AI_HOME ?? process.env.HOME ?? os.homedir();
}
