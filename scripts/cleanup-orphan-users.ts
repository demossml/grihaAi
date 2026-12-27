#!/usr/bin/env tsx
/**
 * Dry-run / apply cleanup of orphan rows left by deleted or never-committed users.
 * By default only prints the plan. Pass --apply to create a SQLite backup and delete.
 *
 * Usage:
 *   npx tsx scripts/cleanup-orphan-users.ts --db /path/to/secretary.sqlite
 *   npx tsx scripts/cleanup-orphan-users.ts --db /path/to/secretary.sqlite --apply
 */
import BetterSqlite3 from "better-sqlite3";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  applyOrphanCleanup,
  backupSqliteDatabase,
  planOrphanCleanup,
} from "../apps/api/src/app/maintenance/cleanup-orphans.js";

interface Args {
  dbPath: string;
  apply: boolean;
  backupPath: string | null;
}

function parseArgs(argv: string[]): Args {
  let dbPath = "";
  let apply = false;
  let backupPath: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") apply = true;
    else if (arg === "--db") dbPath = argv[++i] ?? "";
    else if (arg.startsWith("--db=")) dbPath = arg.slice(5);
    else if (arg === "--backup") backupPath = argv[++i] ?? "";
    else if (arg.startsWith("--backup=")) backupPath = arg.slice(9);
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: tsx scripts/cleanup-orphan-users.ts [--db PATH] [--apply] [--backup PATH]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!dbPath) {
    const home = process.env.GRISH_AI_HOME?.trim() || join(homedir(), ".grish-ai");
    dbPath = join(home, "secretary.sqlite");
  }
  return { dbPath, apply, backupPath };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!existsSync(args.dbPath)) {
    throw new Error(`Database not found: ${args.dbPath}`);
  }
  if (!args.apply) {
    const db = new BetterSqlite3(args.dbPath, { readonly: true, fileMustExist: true });
    try {
      const plan = planOrphanCleanup(db);
      console.log(JSON.stringify({ mode: "dry-run", db: args.dbPath, plan }, null, 2));
    } finally {
      db.close();
    }
    return;
  }

  const db = new BetterSqlite3(args.dbPath, { fileMustExist: true });
  try {
    const backupPath = args.backupPath ?? `${args.dbPath}.backup-orphans-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    await backupSqliteDatabase(db, backupPath);
    const integrityBefore = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string };
    if (integrityBefore.integrity_check !== "ok") {
      throw new Error(`Backup aborted: integrity_check before cleanup returned ${JSON.stringify(integrityBefore)}`);
    }
    const result = applyOrphanCleanup(db);
    const integrityAfter = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string };
    if (integrityAfter.integrity_check !== "ok") {
      throw new Error(`Cleanup integrity_check failed after apply: ${JSON.stringify(integrityAfter)}`);
    }
    console.log(JSON.stringify({
      mode: "apply",
      db: args.dbPath,
      backup: backupPath,
      plan: result.plan,
      deleted: result.deleted,
      total_rows: result.total_rows,
      integrity_check: integrityAfter.integrity_check,
    }, null, 2));
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
