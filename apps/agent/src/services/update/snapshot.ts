/**
 * Pre-update snapshots for all durable state under `~/.grish-ai`.
 *
 * SQLite databases are snapshotted with `VACUUM INTO` after a WAL checkpoint
 * (consistent main+WAL view). Small JSON state files are copied. A manifest
 * makes restore deterministic; `pending-update.json` records an in-flight
 * update for trial/rollback.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";

export interface SnapshotFileEntry {
  name: string;
  kind: "sqlite" | "json";
  source: string;
  snapshot: string;
  bytes: number;
}

export interface SnapshotManifest {
  version: 1;
  createdAt: string;
  configDir: string;
  files: SnapshotFileEntry[];
  pendingSha?: string;
}

export interface SnapshotOptions {
  configDir?: string;
  backupDir?: string;
  now?: () => Date;
  pendingSha?: string;
  previousSha?: string;
}

const JSON_STATE_FILES = ["config.json", "users.json", "chat-setup.json"];

function sqlEscape(value: string): string {
  return value.replace(/'/g, "''");
}

export function listSqliteFiles(configDir: string): string[] {
  try {
    return fs
      .readdirSync(configDir)
      .filter((name) => name.endsWith(".sqlite"))
      .sort();
  } catch {
    return [];
  }
}

export function snapshotDataDir(options: SnapshotOptions = {}): SnapshotManifest {
  const configDir = options.configDir ?? getConfigDir();
  const now = options.now ?? (() => new Date());
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  const backupDir =
    options.backupDir ??
    path.join(configDir, "backups", options.pendingSha ? `pre-update-${options.pendingSha}-${stamp}` : `snapshot-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  const files: SnapshotFileEntry[] = [];

  for (const name of listSqliteFiles(configDir)) {
    const source = path.join(configDir, name);
    const dest = path.join(backupDir, name);
    const db = new Database(source);
    try {
      try {
        db.pragma("wal_checkpoint(TRUNCATE)");
      } catch {
        // database may not use WAL; VACUUM INTO still yields a consistent copy
      }
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
      db.exec(`VACUUM INTO '${sqlEscape(dest)}'`);
    } finally {
      db.close();
    }
    files.push({ name, kind: "sqlite", source, snapshot: dest, bytes: fs.statSync(dest).size });
  }

  for (const name of JSON_STATE_FILES) {
    const source = path.join(configDir, name);
    if (!fs.existsSync(source)) continue;
    const dest = path.join(backupDir, name);
    fs.copyFileSync(source, dest);
    files.push({ name, kind: "json", source, snapshot: dest, bytes: fs.statSync(dest).size });
  }

  const manifest: SnapshotManifest = {
    version: 1,
    createdAt: now().toISOString(),
    configDir,
    files,
    pendingSha: options.pendingSha,
  };
  fs.writeFileSync(path.join(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  if (options.pendingSha) {
    fs.writeFileSync(
      path.join(configDir, "pending-update.json"),
      JSON.stringify(
        {
          version: 1,
          sha: options.pendingSha,
          previousSha: options.previousSha,
          backupDir,
          createdAt: manifest.createdAt,
        },
        null,
        2,
      ),
      "utf8",
    );
  }
  return manifest;
}

export interface RestoreResult {
  ok: boolean;
  restored: string[];
  error?: string;
}

/** Restore each snapshotted file into the config dir; stale WAL/SHM removed. */
export function restoreSnapshot(backupDir: string, configDir?: string): RestoreResult {
  const manifestPath = path.join(backupDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, restored: [], error: "manifest.json not found" };
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as SnapshotManifest;
    const targetDir = configDir ?? manifest.configDir;
    const restored: string[] = [];
    const manifestNames = new Set(manifest.files.map((f) => f.name));
    for (const name of listSqliteFiles(targetDir)) {
      if (!manifestNames.has(name)) {
        const extra = path.join(targetDir, name);
        for (const suffix of ["", "-wal", "-shm"]) {
          if (fs.existsSync(`${extra}${suffix}`)) fs.unlinkSync(`${extra}${suffix}`);
        }
      }
    }
    for (const file of manifest.files) {
      const dest = path.join(targetDir, file.name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file.snapshot, dest);
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${dest}${suffix}`;
        if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
      }
      restored.push(file.name);
    }
    return { ok: true, restored };
  } catch (err) {
    return { ok: false, restored: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export interface PendingUpdate {
  version: 1;
  sha: string;
  previousSha?: string;
  backupDir: string;
  createdAt: string;
}

export function readPendingUpdate(configDir: string = getConfigDir()): PendingUpdate | null {
  const file = path.join(configDir, "pending-update.json");
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as PendingUpdate;
  } catch {
    return null;
  }
}

export function clearPendingUpdate(configDir: string = getConfigDir()): void {
  const file = path.join(configDir, "pending-update.json");
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

/** Ready-to-inject snapshot hook for SystemUpdateService (production callers). */
export function defaultUpdateSnapshot(info: {
  repoDir: string;
  beforeSha?: string;
  afterSha: string;
}): { ok: boolean; dir?: string; message?: string } {
  try {
    const manifest = snapshotDataDir({
      pendingSha: info.afterSha,
      previousSha: info.beforeSha,
    });
    const dir = path.dirname(path.join(manifest.files[0]?.snapshot ?? path.join(manifest.configDir, "backups")));
    return { ok: true, dir };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
