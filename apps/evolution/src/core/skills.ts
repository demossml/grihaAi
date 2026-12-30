/**
 * Skills — know-how loaded on demand (Pi-style progressive disclosure).
 *
 * A skill is a directory with SKILL.md:
 *   ---
 *   name: missing-capability
 *   description: What it does and WHEN to load it.
 *   ---
 *   ...full instructions...
 *
 * Only name + description + path go into the model prompt; the full body is
 * read by loadSkill(name) when the task matches (or via explicit /skill:<name>).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface SkillMeta {
  name: string;
  description: string;
  path: string;
  disableModelInvocation?: boolean;
}

export interface LoadedSkill extends SkillMeta {
  body: string;
}

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function parseFrontmatter(md: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(md);
  if (!m) return { meta: {}, body: md };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return { meta, body: m[2] };
}

export function validateSkillMeta(meta: Record<string, string>): { ok: boolean; error?: string } {
  if (!meta.name) return { ok: false, error: "missing name" };
  if (!NAME_RE.test(meta.name) || meta.name.length > 64) {
    return { ok: false, error: `invalid name: ${meta.name}` };
  }
  if (!meta.description) return { ok: false, error: "missing description" };
  if (meta.description.length > 1024) return { ok: false, error: "description too long" };
  return { ok: true };
}

export class SkillRegistry {
  private skills = new Map<string, LoadedSkill>();

  /** Recursively discovers skills/<name>/SKILL.md (and .agents/skills) under the given roots. */
  scan(roots: string[]): SkillMeta[] {
    for (const root of roots) {
      if (!existsSync(root)) continue;
      for (const entry of readdirSync(root)) {
        const dir = join(root, entry);
        let isDir = false;
        try {
          isDir = statSync(dir).isDirectory();
        } catch {
          continue;
        }
        if (!isDir) continue;
        const file = join(dir, "SKILL.md");
        if (!existsSync(file)) continue;
        const { meta, body } = parseFrontmatter(readFileSync(file, "utf8"));
        const v = validateSkillMeta(meta);
        if (!v.ok) continue;
        if (this.skills.has(meta.name)) continue;
        this.skills.set(meta.name, {
          name: meta.name,
          description: meta.description,
          path: file,
          disableModelInvocation: meta["disable-model-invocation"] === "true",
          body,
        });
      }
    }
    return this.list();
  }

  /** Prompt-safe view: name + description + path only. */
  list(): SkillMeta[] {
    return [...this.skills.values()].map(({ name, description, path, disableModelInvocation }) => ({
      name,
      description,
      path,
      disableModelInvocation,
    }));
  }

  /** Full instructions — call only when the task matched the skill. */
  loadSkill(name: string): LoadedSkill | null {
    return this.skills.get(name) ?? null;
  }

  /** Prompt catalogue: names + descriptions only (bodies stay out of context). */
  catalog(): string {
    return this.list()
      .filter((s) => !s.disableModelInvocation)
      .map((s) => `- ${s.name}: ${s.description}`)
      .join("\n");
  }

  /** Naive on-demand routing: pick the skill whose name/description words match the text. */
  match(text: string): LoadedSkill | null {
    const words = text.toLowerCase().split(/[^a-z0-9а-яё-]+/).filter((w) => w.length >= 4);
    let best: { skill: LoadedSkill; score: number } | null = null;
    for (const skill of this.skills.values()) {
      if (skill.disableModelInvocation) continue;
      const hay = `${skill.name} ${skill.description}`.toLowerCase();
      const score = words.reduce((acc, w) => acc + (hay.includes(w) ? 1 : 0), 0);
      if (score > 0 && (!best || score > best.score)) best = { skill, score };
    }
    return best?.skill ?? null;
  }
}
