import fs from "node:fs";
import path from "node:path";
import { parseFrontmatter } from "./parse.js";
import { getSkillsRoot } from "./paths.js";
import type { SkillMeta } from "./types.js";

function pathExists(p: string): boolean {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function normalizeTags(value: string[] | string | undefined): string[] | undefined {
  if (Array.isArray(value)) {
    const tags = value.map((t) => String(t).trim()).filter(Boolean);
    return tags.length > 0 ? tags : undefined;
  }
  if (typeof value === "string") {
    const tags = value
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    return tags.length > 0 ? tags : undefined;
  }
  return undefined;
}

function normalizeCommands(value: string[] | string | undefined): string[] | undefined {
  if (Array.isArray(value)) {
    const commands = value.map((c) => String(c).trim()).filter(Boolean);
    return commands.length > 0 ? commands : undefined;
  }
  if (typeof value === "string") {
    const commands = value
      .split(/[,\s]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    return commands.length > 0 ? commands : undefined;
  }
  return undefined;
}

function parseSkillFile(filePath: string, baseDir: string): SkillMeta {
  const raw = fs.readFileSync(filePath, "utf8");
  const frontmatter = parseFrontmatter(raw);

  const isSkillMd = path.basename(filePath).toLowerCase() === "skill.md";
  const fallbackName = isSkillMd
    ? path.basename(path.dirname(filePath))
    : path.basename(filePath, path.extname(filePath));

  const name = (frontmatter.name?.trim() || fallbackName).trim();
  const description = frontmatter.description?.trim() ?? "";

  return {
    name,
    description,
    path: path.resolve(baseDir, path.basename(filePath)),
    version: frontmatter.version != null ? String(frontmatter.version) : undefined,
    tags: normalizeTags(frontmatter.tags),
    autoCreated: frontmatter.autoCreated === true ? true : undefined,
    commands: normalizeCommands(frontmatter.commands),
  };
}

/**
 * Recursively discover agentskills.io skills under `rootDir` (default:
 * the package's own `skills/` directory).
 *
 * Synchronous variant for callers whose context builder is synchronous
 * (apps/api). Both PWA and Telegram must use this single loader — do not
 * duplicate frontmatter parsing elsewhere.
 *
 * Discovery rules:
 * - a directory containing SKILL.md is a skill root and is not recursed further;
 * - otherwise, direct .md children in the directory are treated as skills;
 * - subdirectories are recursed to find SKILL.md.
 */
export function discoverSkillsSync(rootDir?: string): SkillMeta[] {
  const root = rootDir ?? getSkillsRoot();
  const skills: SkillMeta[] = [];
  const stack: string[] = [root];

  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const skillMd = path.join(dir, "SKILL.md");
    if (pathExists(skillMd)) {
      skills.push(parseSkillFile(skillMd, dir));
      continue;
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.name.endsWith(".md")) {
        skills.push(parseSkillFile(full, dir));
      }
    }
  }

  // Deterministic ordering: sort by name so prompt formatting and registry
  // consumers see a stable list regardless of filesystem readdir order.
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/** Async API kept for existing callers; delegates to the single sync loader. */
export async function discoverSkills(rootDir?: string): Promise<SkillMeta[]> {
  return discoverSkillsSync(rootDir);
}
