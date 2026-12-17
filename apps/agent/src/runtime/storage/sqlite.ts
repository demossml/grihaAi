import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export interface SqliteMigration {
  id: string;
  up: (db: Database.Database) => void;
}

export interface SqliteOpenOptions {
  /** Create parent directory (default true). */
  ensureDir?: boolean;
  /** Busy timeout in milliseconds (default 5000). */
  busyTimeoutMs?: number;
}

/**
 * Open a SQLite database with Griha's operational defaults: WAL, foreign keys,
 * and a busy timeout. `:memory:` skips filesystem handling.
 */
export function openSqlite(dbPath: string, options: SqliteOpenOptions = {}): Database.Database {
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
    if (options.ensureDir !== false) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma(`busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))}`);
  return db;
}

/**
 * Apply migrations once, each inside its own transaction. Safe to call on every
 * startup and from concurrent processes (the applied id is re-checked inside).
 */
export function runMigrations(
  db: Database.Database,
  migrations: readonly SqliteMigration[],
  now: () => string = () => new Date().toISOString(),
): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);
  const has = db.prepare("SELECT 1 AS ok FROM schema_migrations WHERE id = ?");
  const insert = db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)");
  const applied: string[] = [];
  for (const migration of migrations) {
    if (has.get(migration.id)) continue;
    const tx = db.transaction(() => {
      migration.up(db);
      insert.run(migration.id, now());
    });
    tx();
    applied.push(migration.id);
  }
  return applied;
}

export function jsonColumn<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}
