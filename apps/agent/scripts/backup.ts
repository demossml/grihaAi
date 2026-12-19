/**
 * Минимально достаточный бэкап SQLite-баз Гриши.
 *
 * Для каждого ~/.grish-ai/*.sqlite делает консистентный снимок через
 * `VACUUM INTO` (безопасно при открытой БД и WAL — в отличие от голого cp,
 * который поверх WAL может скопировать файл без хвоста журнала).
 * Снимки кладутся в ~/.grish-ai/backups/<ISO-дата-время>/; хранятся последние
 * BACKUP_KEEP (по умолчанию 7) бэкапов, более старые удаляются.
 *
 * Запуск: `npx tsx apps/agent/scripts/backup.ts` (или systemd-таймером,
 * см. deploy/griha-ai-backup.timer). Работает независимо от того, запущен ли
 * агент — это системная обвязка, а не cron-расширение.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";

export const DEFAULT_BACKUP_KEEP = 7;
export const BACKUP_DIR_NAME = "backups";

/** ISO-дата-время без ':' и '.' — имя каталога бэкапа, сортируется хронологически. */
export function backupStamp(now: Date = new Date()): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

/**
 * Оставляет последние `keep` каталогов бэкапов (сортировка по имени — ISO-
 * штампы сортируются хронологически), удаляет остальные.
 */
export function rotateBackups(
  backupsDir: string,
  keep: number,
): { kept: string[]; removed: string[] } {
  const names = fs
    .readdirSync(backupsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const cut = Math.max(0, names.length - keep);
  const removed = names.slice(0, cut);
  for (const name of removed) {
    fs.rmSync(path.join(backupsDir, name), { recursive: true, force: true });
  }
  return { kept: names.slice(cut), removed };
}

export interface BackupResult {
  destination: string;
  ok: string[];
  failed: Array<{ file: string; error: string }>;
}

/** Снимок всех *.sqlite из configDir в новый каталог backupsDir/<stamp>/. */
function snapshotSqliteInto(configDir: string, destination: string): { ok: string[]; failed: Array<{ file: string; error: string }> } {
  const files = fs
    .readdirSync(configDir)
    .filter((f) => f.endsWith(".sqlite"))
    .sort();

  const ok: string[] = [];
  const failed: Array<{ file: string; error: string }> = [];
  for (const file of files) {
    const src = path.join(configDir, file);
    const dest = path.join(destination, file);
    let db: Database.Database | null = null;
    try {
      db = new Database(src);
      db.pragma("busy_timeout = 5000");
      db.prepare("VACUUM INTO ?").run(dest);
      fs.chmodSync(dest, 0o600);
      ok.push(file);
    } catch (err: unknown) {
      failed.push({ file, error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (db) db.close();
    }
  }
  return { ok, failed };
}

export function backupSqliteFiles(
  configDir: string,
  backupsDir: string,
  now: Date = new Date(),
): BackupResult {
  const destination = path.join(backupsDir, backupStamp(now));
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  fs.chmodSync(destination, 0o700);
  const { ok, failed } = snapshotSqliteInto(configDir, destination);
  return { destination, ok, failed };
}

/** Directories that hold user state (attachments, voice, exports, reports) — R-12. */
export const BACKUP_DIRS = ["attachments", "voice", "exports", "reports"] as const;
/** Individual secret/config files that must stay in sync with the SQLite snapshot. */
export const BACKUP_FILES = ["master.key", "config.json"] as const;

export interface FullBackupResult extends BackupResult {
  files: string[];
  directories: string[];
  manifestPath: string;
  integrityFailures: Array<{ file: string; detail: string }>;
}

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  fs.cpSync(src, dest, { recursive: true, preserveTimestamps: true });
}

function sqliteIntegrity(dbPath: string): string | null {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const row = db.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    const value = row ? String(Object.values(row)[0] ?? "") : "";
    return value === "ok" ? null : value || "quick_check_failed";
  } catch (error) {
    return error instanceof Error ? error.message : "integrity_check_failed";
  } finally {
    if (db) db.close();
  }
}

function sha256File(file: string): string {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

function collectFiles(root: string, base = "", out: string[] = []): string[] {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const rel = base ? path.join(base, entry.name) : entry.name;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) collectFiles(full, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/**
 * R-12: full state backup — consistent SQLite snapshots (VACUUM INTO + quick_check),
 * master.key/config.json and attachments/voice/exports/reports, plus a sha256
 * manifest so a restore can be verified.
 */
export function backupFullState(
  configDir: string,
  backupsDir: string,
  now: Date = new Date(),
): FullBackupResult {
  const destination = path.join(backupsDir, backupStamp(now));
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  fs.chmodSync(destination, 0o700);
  const sqlite = snapshotSqliteInto(configDir, destination);

  const files: string[] = [];
  for (const name of BACKUP_FILES) {
    const src = path.join(configDir, name);
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, path.join(destination, name));
    fs.chmodSync(path.join(destination, name), 0o600);
    files.push(name);
  }
  const directories: string[] = [];
  for (const name of BACKUP_DIRS) {
    const src = path.join(configDir, name);
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) continue;
    copyDir(src, path.join(destination, name));
    directories.push(name);
  }

  const integrityFailures: Array<{ file: string; detail: string }> = [];
  for (const name of sqlite.ok) {
    const detail = sqliteIntegrity(path.join(destination, name));
    if (detail) integrityFailures.push({ file: name, detail });
  }
  const checksums: Record<string, string> = {};
  for (const rel of collectFiles(destination)) checksums[rel] = sha256File(path.join(destination, rel));
  const manifestPath = path.join(destination, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ createdAt: now.toISOString(), sqlite: sqlite.ok, files, directories, integrityFailures, checksums }, null, 2),
    { mode: 0o600 },
  );
  return { destination, ok: sqlite.ok, failed: sqlite.failed, files, directories, manifestPath, integrityFailures };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return !!entry && path.resolve(entry).endsWith(path.join("scripts", "backup.ts"));
}

function main(): void {
  const configDir = getConfigDir();
  const backupsDir = path.join(configDir, BACKUP_DIR_NAME);
  fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupsDir, 0o700);

  const keep = Number(process.env.BACKUP_KEEP ?? DEFAULT_BACKUP_KEEP);
  const result = backupFullState(configDir, backupsDir);
  for (const f of result.failed) {
    console.error(`[backup] FAILED ${f.file}: ${f.error}`);
  }
  for (const f of result.integrityFailures) {
    console.error(`[backup] INTEGRITY FAILED ${f.file}: ${f.detail}`);
  }
  const rotation = rotateBackups(backupsDir, Number.isFinite(keep) && keep > 0 ? Math.trunc(keep) : DEFAULT_BACKUP_KEEP);
  console.log(
    `[backup] ${result.ok.length}/${result.ok.length + result.failed.length} sqlite files, ` +
      `${result.files.length} files, ${result.directories.length} dirs → ${result.destination}` +
      (rotation.removed.length ? ` (removed old backups: ${rotation.removed.join(", ")})` : ""),
  );
  console.log(`[restore] stop the agent, copy <backup>/* into ${configDir} (rm -rf backed-up dirs first), start again and check /ready`);
  if (result.failed.length || result.integrityFailures.length) process.exitCode = 1;
}

if (isMainModule()) {
  main();
}
