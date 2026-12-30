/**
 * Context files (Pi-style): AGENTS.md discovered from the working directory up to
 * the repo root. The override file (AGENTS.override.md) replaces AGENTS.md in the
 * same directory only.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface ContextFile {
  path: string;
  content: string;
}

const CANDIDATES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

export function discoverContextFiles(startDir: string, rootDir?: string): ContextFile[] {
  const out: ContextFile[] = [];
  let dir = resolve(startDir);
  const stop = rootDir ? resolve(rootDir) : null;
  const seen = new Set<string>();

  while (true) {
    for (const name of CANDIDATES) {
      const p = join(dir, name);
      if (!existsSync(p)) continue;
      if (seen.has(dir)) break; // override in the same dir already took effect
      seen.add(dir);
      out.push({ path: p, content: readFileSync(p, "utf8") });
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    if (stop && dir === stop) break;
    dir = parent;
  }
  return out;
}

/** Combined prompt block: nearest file first. */
export function contextFilesPrompt(startDir: string, rootDir?: string): string {
  const files = discoverContextFiles(startDir, rootDir);
  if (!files.length) return "";
  return files.map((f) => `\n# Instructions from ${f.path}\n${f.content.trim()}\n`).join("");
}
