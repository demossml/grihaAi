/**
 * Phase C — agent tools bound to a worktree sandbox.
 * Write access is restricted by PatchLimits (allowedPaths / forbiddenPaths).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_PATCH_LIMITS, pathAllowed, type PatchLimits } from "./patchPlanner.js";
import type { WorktreeSandbox } from "./worktreeSandbox.js";

export type ToolFn = (args: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "data", "logs"]);

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (SKIP_DIRS.has(e)) continue;
    const p = join(dir, e);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export function createWorktreeTools(
  sandbox: WorktreeSandbox,
  patchId: string,
  limits: PatchLimits = DEFAULT_PATCH_LIMITS,
): Record<string, ToolFn> {
  const dir = sandbox.dirFor(patchId);
  return {
    read_file: ({ path }) => {
      const rel = String(path ?? "");
      const content = sandbox.readFile(patchId, rel);
      if (content === null) return { error: `not_found: ${rel}` };
      return { path: rel, content: content.slice(0, 20_000), truncated: content.length > 20_000 };
    },
    search_files: ({ query }) => {
      const q = String(query ?? "").toLowerCase();
      if (!q) return { results: [] };
      const results: Array<{ path: string; line: number; text: string }> = [];
      for (const abs of walk(dir)) {
        if (abs.endsWith(".db") || abs.endsWith(".png") || abs.endsWith(".jpg")) continue;
        let text: string;
        try {
          text = readFileSync(abs, "utf8");
        } catch {
          continue;
        }
        const lines = text.split("\n");
        for (let i = 0; i < lines.length && results.length < 50; i++) {
          if (lines[i].toLowerCase().includes(q)) {
            results.push({ path: abs.slice(dir.length + 1), line: i + 1, text: lines[i].slice(0, 200) });
          }
        }
      }
      return { results };
    },
    write_file: ({ path, content }) => {
      const rel = String(path ?? "");
      if (!pathAllowed(rel, limits)) return { error: `path_not_allowed: ${rel}` };
      sandbox.writeFiles(patchId, { [rel]: String(content ?? "") });
      return { ok: true, path: rel };
    },
    run_tests: async ({ args }) => {
      const res = await sandbox.runTests(patchId, Array.isArray(args) ? args.map(String) : undefined);
      return { code: res.code, output: res.output.slice(-4000) };
    },
    git_diff: async () => ({ diff: (await sandbox.diff(patchId)).slice(0, 20_000) }),
  };
}
