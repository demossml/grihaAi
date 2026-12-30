import { mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "./database.js";

/** W9-3: SQLite online backup via VACUUM INTO. */
export function backupDatabase(db: Database, outDir: string): { path: string; bytes: number } {
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = join(outDir, `evolution-${stamp}.sqlite`);
  db.raw().exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  return { path, bytes: statSync(path).size };
}

/** W9-3: keep the N newest backups, delete the rest. */
export function pruneBackups(outDir: string, keep: number): string[] {
  let files: string[];
  try {
    files = readdirSync(outDir).filter((f) => f.endsWith(".sqlite"));
  } catch {
    return [];
  }
  const sorted = files
    .map((f) => ({ f, mtime: statSync(join(outDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map((x) => x.f);
  const removed: string[] = [];
  for (const f of sorted.slice(Math.max(0, keep))) {
    const full = join(outDir, f);
    unlinkSync(full);
    removed.push(full);
  }
  return removed;
}
