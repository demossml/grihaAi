import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "./skills.js";

export interface PromptTemplate {
  name: string;
  description: string;
  body: string;
}

/** W6-3: prompt templates with {{placeholders}} (Pi /templates principle). */
export class PromptTemplateRegistry {
  private templates = new Map<string, PromptTemplate>();

  constructor(private readonly dir: string) {}

  scan(): PromptTemplate[] {
    this.templates.clear();
    if (!existsSync(this.dir)) return [];
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith(".md")) continue;
      const { meta, body } = parseFrontmatter(readFileSync(join(this.dir, file), "utf8"));
      const name = meta.name || file.replace(/\.md$/, "");
      if (!name) continue;
      this.templates.set(name, { name, description: meta.description ?? "", body });
    }
    return this.list();
  }

  list(): PromptTemplate[] {
    return [...this.templates.values()].map((t) => ({ name: t.name, description: t.description, body: t.body }));
  }

  render(name: string, args: Record<string, string>): string | null {
    const tpl = this.templates.get(name);
    if (!tpl) return null;
    return tpl.body.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, key: string) => args[key] ?? "");
  }
}
