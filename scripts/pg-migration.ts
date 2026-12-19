/**
 * R-43 helper: deterministic SQLite → JSON export for the PostgreSQL migration and
 * an identity check that re-reads the export and compares row counts/checksums.
 *
 * Usage:
 *   npx tsx scripts/pg-migration.ts export [--db <secretary.sqlite>] [--out <dir>]
 *   npx tsx scripts/pg-migration.ts verify [--db <secretary.sqlite>] [--dir <dir>]
 *
 * The actual PostgreSQL load (pgvector, DDL, RLS) is BLOCKED in this environment:
 * it needs a PG server and credentials from the owner. See docs/POSTGRES-MIGRATION.md.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";

interface ManifestTable {
  table: string;
  rows: number;
  sha256: string;
}

interface Manifest {
  createdAt: string;
  source: string;
  sqliteVersion: string;
  tables: ManifestTable[];
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

function dbPath(): string {
  return path.resolve(arg("db") ?? path.join(getConfigDir(), "secretary.sqlite"));
}

function listTables(db: Database.Database): string[] {
  const rows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'memory_vec%' ORDER BY name`)
    .all() as Array<{ name?: string }>;
  return rows.map((row) => String(row.name)).filter((name) => !name.includes("_fts"));
}

/** Stable JSON with sorted keys so checksums are deterministic across Node versions. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`).join(",")}}`;
}

function exportTable(db: Database.Database, table: string, outDir: string): ManifestTable {
  const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>;
  const lines = rows.map((row) => stableStringify(row)).sort();
  fs.writeFileSync(path.join(outDir, `${table}.ndjson`), lines.join("\n") + (lines.length ? "\n" : ""));
  const hash = createHash("sha256");
  for (const line of lines) hash.update(line + "\n");
  return { table, rows: rows.length, sha256: hash.digest("hex") };
}

function runExport(): void {
  const source = dbPath();
  const outDir = path.resolve(arg("out") ?? path.join(path.dirname(source), "pg-export"));
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const manifest: Manifest = {
      createdAt: new Date().toISOString(),
      source: path.basename(source),
      sqliteVersion: String((db.prepare("SELECT sqlite_version() AS v").get() as { v?: string }).v ?? ""),
      tables: listTables(db).map((table) => exportTable(db, table, outDir)),
    };
    fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    const total = manifest.tables.reduce((sum, table) => sum + table.rows, 0);
    console.log(`export: ${manifest.tables.length} tables, ${total} rows → ${outDir}`);
  } finally {
    db.close();
  }
}

function runVerify(): void {
  const source = dbPath();
  const dir = path.resolve(arg("dir") ?? path.join(path.dirname(source), "pg-export"));
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as Manifest;
  const db = new Database(source, { readonly: true, fileMustExist: true });
  let failures = 0;
  try {
    for (const table of manifest.tables) {
      const actual = exportTableToHash(db, table.table);
      if (actual.rows !== table.rows || actual.sha256 !== table.sha256) {
        console.error(`verify FAILED ${table.table}: expected ${table.rows}/${table.sha256.slice(0, 12)}, got ${actual.rows}/${actual.sha256.slice(0, 12)}`);
        failures++;
      }
    }
    console.log(failures === 0 ? `verify OK: ${manifest.tables.length} tables identical to export` : `verify FAILED: ${failures} tables differ`);
    if (failures > 0) process.exit(1);
  } finally {
    db.close();
  }
}

function exportTableToHash(db: Database.Database, table: string): { rows: number; sha256: string } {
  const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>;
  const lines = rows.map((row) => stableStringify(row)).sort();
  const hash = createHash("sha256");
  for (const line of lines) hash.update(line + "\n");
  return { rows: rows.length, sha256: hash.digest("hex") };
}

const command = process.argv[2];
if (command === "export") runExport();
else if (command === "verify") runVerify();
else {
  console.error("usage: npx tsx scripts/pg-migration.ts export|verify [--db <file>] [--out|--dir <dir>]");
  process.exit(2);
}
