import fs from "node:fs";
import path from "node:path";
import { parseFrontmatter, parseStringList } from "./parse.js";
import { getSkillsRoot, getUserSkillsRoot } from "./paths.js";
import { classifySkillTrust, normalizeSkillCapabilities, verifySkillProvenanceSignature } from "./trust.js";
import type { SkillMeta, SkillProvenance, SkillResources, SkillTrigger, SkillTrustTier } from "./types.js";

function pathExists(p: string): boolean {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function normalizeTags(value: unknown): string[] | undefined {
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

function normalizeCommands(value: unknown): string[] | undefined {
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

function readProvenance(dir: string): SkillProvenance | undefined {
  const file = path.join(dir, ".source.json");
  if (!pathExists(file)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as SkillProvenance;
    if (!parsed || typeof parsed !== "object") return undefined;
    if (parsed.source !== "github" && parsed.source !== "workspace" && parsed.source !== "bundled" && parsed.source !== "index") return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function listResourceDir(dir: string, subdir: string): string[] | undefined {
  const target = path.join(dir, subdir);
  if (!pathExists(target)) return undefined;
  try {
    const out: string[] = [];
    const walk = (current: string, prefix: string): void => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(current, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(full, rel);
        else if (entry.isFile() && out.length < 100) out.push(rel);
      }
    };
    walk(target, "");
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

function readSkillResources(dir: string): SkillResources | undefined {
  const scripts = listResourceDir(dir, "scripts");
  const references = listResourceDir(dir, "references");
  const assets = listResourceDir(dir, "assets");
  if (!scripts && !references && !assets) return undefined;
  return {
    ...(scripts ? { scripts } : {}),
    ...(references ? { references } : {}),
    ...(assets ? { assets } : {}),
  };
}

function readSkillTriggers(frontmatter: Record<string, unknown>): SkillTrigger[] | undefined {
  const triggers: SkillTrigger[] = [];
  const keywords = parseStringList(frontmatter.trigger_keywords ?? frontmatter.triggerKeywords);
  if (keywords?.length) triggers.push({ type: "keyword", keywords });
  const tasks = parseStringList(frontmatter.trigger_tasks ?? frontmatter.triggerTasks);
  if (tasks?.length) triggers.push({ type: "task", taskTypes: tasks });
  const paths = parseStringList(frontmatter.trigger_paths ?? frontmatter.triggerPaths);
  if (paths?.length) triggers.push({ type: "path", globs: paths });
  return triggers.length > 0 ? triggers : undefined;
}

function readInjectMode(value: unknown): SkillMeta["inject"] {
  return value === "always" || value === "on_trigger" || value === "manual" ? value : undefined;
}

function listScripts(dir: string): string[] | undefined {
  const scriptsDir = path.join(dir, "scripts");
  if (!pathExists(scriptsDir)) return undefined;
  try {
    const entries = fs
      .readdirSync(scriptsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
    return entries.length > 0 ? entries : undefined;
  } catch {
    return undefined;
  }
}

function parseSkillFile(filePath: string, baseDir: string, root: string): SkillMeta {
  const raw = fs.readFileSync(filePath, "utf8");
  const frontmatter = parseFrontmatter(raw);

  const isSkillMd = path.basename(filePath).toLowerCase() === "skill.md";
  const fallbackName = isSkillMd
    ? path.basename(path.dirname(filePath))
    : path.basename(filePath, path.extname(filePath));

  const name = String(frontmatter.name ?? fallbackName).trim() || fallbackName;
  const description = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
  const requiredRaw = parseStringList(frontmatter.requiredCapabilities ?? frontmatter.required_capabilities);
  const normalizedCaps = normalizeSkillCapabilities(requiredRaw);
  const dir = path.dirname(filePath);
  const provenance = readProvenance(dir);
  const isBundled = path.resolve(root) === path.resolve(getSkillsRoot());
  const isImported = path.resolve(root).includes(`${path.sep}imported${path.sep}`);
  const isWorkspace = !isBundled && provenance?.source !== "github" && provenance?.source !== "index" && !isImported;
  const trustTier: SkillTrustTier = classifySkillTrust({
    bundled: isBundled,
    workspace: isWorkspace,
    hasSignature: verifySkillProvenanceSignature(provenance),
    inIndex: provenance?.inIndex === true,
  });

  return {
    name,
    description,
    path: path.resolve(baseDir, path.basename(filePath)),
    version: frontmatter.version != null ? String(frontmatter.version) : undefined,
    tags: normalizeTags(frontmatter.tags),
    autoCreated: frontmatter.autoCreated === true ? true : undefined,
    commands: normalizeCommands(frontmatter.commands),
    ...(typeof frontmatter.license === "string" && frontmatter.license.trim() ? { license: frontmatter.license.trim() } : {}),
    ...(typeof frontmatter.compatibility === "string" && frontmatter.compatibility.trim() ? { compatibility: frontmatter.compatibility.trim() } : {}),
    ...(normalizedCaps.capabilities.length ? { requiredCapabilities: normalizedCaps.capabilities } : {}),
    ...(parseStringList(frontmatter.allowedTools ?? frontmatter["allowed-tools"]) ? { allowedTools: parseStringList(frontmatter.allowedTools ?? frontmatter["allowed-tools"]) } : {}),
    ...(listScripts(dir) ? { scripts: listScripts(dir) } : {}),
    trustTier,
    ...(provenance ? { provenance } : {}),
    ...(readSkillTriggers(frontmatter) ? { triggers: readSkillTriggers(frontmatter) } : {}),
    ...(readSkillResources(dir) ? { resources: readSkillResources(dir) } : {}),
    ...(readInjectMode(frontmatter.inject) ? { inject: readInjectMode(frontmatter.inject) } : {}),
  };
}

function scanRoot(root: string): SkillMeta[] {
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
      skills.push(parseSkillFile(skillMd, dir, root));
      continue;
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.name.endsWith(".md")) {
        skills.push(parseSkillFile(full, dir, root));
      }
    }
  }
  return skills;
}

/**
 * Recursively discover agentskills.io skills.
 *
 * - with `rootDir`: scan only that directory (existing test/CLI contract);
 * - without: scan bundled package skills first, then the user/imported root.
 *   Bundled skills always win on a name collision.
 */
export function discoverSkillsSync(rootDir?: string): SkillMeta[] {
  if (rootDir) {
    return scanRoot(rootDir).sort((a, b) => a.name.localeCompare(b.name));
  }

  const bundled = scanRoot(getSkillsRoot());
  const byName = new Map<string, SkillMeta>();
  for (const skill of bundled) {
    if (!byName.has(skill.name)) byName.set(skill.name, skill);
  }

  const userRoot = getUserSkillsRoot();
  if (pathExists(userRoot)) {
    for (const skill of scanRoot(userRoot).sort((a, b) => a.path.localeCompare(b.path))) {
      if (byName.has(skill.name)) {
        // Bundled wins; duplicate user skill is ignored deterministically.
        continue;
      }
      byName.set(skill.name, skill);
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Async API kept for existing callers; delegates to the single sync loader. */
export async function discoverSkills(rootDir?: string): Promise<SkillMeta[]> {
  return discoverSkillsSync(rootDir);
}

export function filterSkillsForCapabilities(
  skills: readonly SkillMeta[],
  granted: readonly string[],
): SkillMeta[] {
  const allowed = new Set(granted);
  const wildcard = allowed.has("*") || allowed.has("all");
  return skills.filter((skill) => !skill.requiredCapabilities || wildcard || skill.requiredCapabilities.every((cap) => allowed.has(cap)));
}

export function filterAllowedSkills(skills: readonly SkillMeta[], allowedNames: ReadonlySet<string> | null | undefined): SkillMeta[] {
  if (!allowedNames) return [...skills];
  return skills.filter((skill) => allowedNames.has(skill.name));
}
