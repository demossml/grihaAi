import fs from "node:fs";
import path from "node:path";
import type { SkillMeta } from "./types.js";

export interface SkillTriggerInput {
  message: string;
  taskType?: string;
  paths?: string[];
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function matchPath(glob: string, candidate: string): boolean {
  const normalized = candidate.replace(/\\/g, "/");
  const regex = globToRegExp(glob.replace(/\\/g, "/"));
  if (regex.test(normalized)) return true;
  const base = normalized.split("/").pop() ?? normalized;
  return regex.test(base);
}

export function skillMatchesTrigger(skill: SkillMeta, input: SkillTriggerInput): boolean {
  const message = input.message.toLowerCase();
  for (const trigger of skill.triggers ?? []) {
    if (trigger.type === "keyword") {
      if (trigger.keywords.some((keyword) => keyword.trim() && message.includes(keyword.toLowerCase()))) return true;
    } else if (trigger.type === "task") {
      if (input.taskType && trigger.taskTypes.some((task) => task.toLowerCase() === input.taskType!.toLowerCase())) return true;
    } else if (trigger.type === "path") {
      if ((input.paths ?? []).some((candidate) => trigger.globs.some((glob) => matchPath(glob, candidate)))) return true;
    }
  }
  return false;
}

export function selectTriggeredSkills(skills: readonly SkillMeta[], input: SkillTriggerInput): SkillMeta[] {
  return skills.filter((skill) => skillMatchesTrigger(skill, input) || skill.inject === "always");
}

export interface SkillReadResult {
  name: string;
  description: string;
  content: string;
  resources?: SkillMeta["resources"];
  truncated: boolean;
}

const MAX_SKILL_READ_CHARS = 12_000;

export function readSkillBody(skill: SkillMeta, maxChars = MAX_SKILL_READ_CHARS): SkillReadResult {
  const root = fs.realpathSync(path.dirname(skill.path));
  const resolved = fs.realpathSync(path.resolve(skill.path));
  if (!resolved.startsWith(`${root}${path.sep}`) && resolved !== root) {
    throw new Error("skill_path_escape");
  }
  const raw = fs.readFileSync(resolved, "utf8");
  const content = raw.length > maxChars ? raw.slice(0, maxChars) : raw;
  return {
    name: skill.name,
    description: skill.description,
    content,
    ...(skill.resources ? { resources: skill.resources } : {}),
    truncated: raw.length > maxChars,
  };
}

export function readSkillResource(skill: SkillMeta, relativePath: string, maxChars = MAX_SKILL_READ_CHARS): { path: string; content: string; truncated: boolean } {
  const root = fs.realpathSync(path.dirname(skill.path));
  const clean = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..")) throw new Error("skill_resource_invalid");
  const topDir = clean.split("/")[0] ?? "";
  if (!["references", "scripts", "assets"].includes(topDir)) throw new Error("skill_resource_not_allowed");
  const resolved = path.resolve(root, clean);
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error("skill_resource_escape");
  const realResolved = fs.realpathSync(resolved);
  if (!realResolved.startsWith(`${root}${path.sep}`)) throw new Error("skill_resource_escape");
  const raw = fs.readFileSync(realResolved, "utf8");
  const content = raw.length > maxChars ? raw.slice(0, maxChars) : raw;
  return { path: clean, content, truncated: raw.length > maxChars };
}
