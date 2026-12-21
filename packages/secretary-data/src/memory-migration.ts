import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";
import type { MemoryKind } from "@griha/secretary-core";
import type { SecretaryStore } from "./store.js";

export interface LegacyMemoryMigrationReport {
  legacyPath: string;
  applied: boolean;
  total: number;
  wouldMigrate: number;
  migrated: number;
  skippedExisting: number;
  skippedNoUser: number;
  skippedEmpty: number;
  errors: string[];
}

function mapLegacyKind(category: string): MemoryKind {
  const normalized = category.trim().toLowerCase();
  if (normalized === "preference") return "preference";
  if (normalized === "decision") return "decision";
  if (normalized === "summary") return "summary";
  if (normalized === "task_context") return "task_context";
  if (normalized === "user_profile" || normalized === "contact") return "contact";
  if (normalized === "procedure" || normalized === "insight" || normalized === "lesson") return "lesson";
  return "fact";
}

export function defaultLegacyMemoryPath(): string {
  return process.env.GRIHA_LEGACY_MEMORY_DB || path.join(getConfigDir(), "memory.sqlite");
}

/**
 * Idempotent migrator for legacy Telegram `memory.sqlite` facts into
 * canonical secretary.sqlite memory_items. Dry-run is the default.
 */
export function migrateLegacyMemory(
  store: SecretaryStore,
  options: { legacyPath?: string; apply?: boolean } = {},
): LegacyMemoryMigrationReport {
  const legacyPath = options.legacyPath ?? defaultLegacyMemoryPath();
  const apply = options.apply === true;
  const report: LegacyMemoryMigrationReport = {
    legacyPath,
    applied: apply,
    total: 0,
    wouldMigrate: 0,
    migrated: 0,
    skippedExisting: 0,
    skippedNoUser: 0,
    skippedEmpty: 0,
    errors: [],
  };
  if (!fs.existsSync(legacyPath)) return report;
  const legacy = new Database(legacyPath, { readonly: true });
  try {
    const hasFacts = legacy.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'facts'`).get();
    if (!hasFacts) return report;
    const columns = new Set(
      (legacy.prepare(`PRAGMA table_info(facts)`).all() as Array<{ name?: string }>).map((column) => column.name ?? ""),
    );
    const ownerExpr = columns.has("owner_id") ? "owner_id" : "NULL";
    const chatExpr = columns.has("chat_scope") ? "chat_scope" : "NULL";
    const rows = legacy
      .prepare(`SELECT id, content, category, ${ownerExpr} AS owner_id, ${chatExpr} AS chat_scope FROM facts`)
      .all() as Array<Record<string, unknown>>;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_migration_map (
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        migrated_at TEXT NOT NULL,
        PRIMARY KEY(source, source_id)
      )
    `);
    report.total = rows.length;
    for (const row of rows) {
      const id = String(row.id ?? "");
      const content = String(row.content ?? "").trim();
      if (!id || !content) {
        report.skippedEmpty += 1;
        continue;
      }
      const existing = store.db
        .prepare(`SELECT memory_id FROM memory_migration_map WHERE source = 'memory.sqlite' AND source_id = ?`)
        .get(id) as { memory_id?: string } | undefined;
      if (existing?.memory_id) {
        report.skippedExisting += 1;
        continue;
      }
      const ownerId = row.owner_id == null ? "" : String(row.owner_id);
      const user = ownerId ? store.getUserByTelegramId(ownerId) : null;
      if (!user) {
        report.skippedNoUser += 1;
        continue;
      }
      report.wouldMigrate += 1;
      if (!apply) continue;
      try {
        const kind = mapLegacyKind(String(row.category ?? "fact"));
        const chatScope = row.chat_scope == null ? "" : String(row.chat_scope).trim();
        const item = store.addMemory({
          tenantId: user.tenantId,
          userId: user.id,
          kind,
          text: content,
          confidence: 1,
          importance: kind === "preference" ? 0.7 : 0.5,
          sourceChannel: "telegram",
          ...(chatScope ? { sourceConversationId: chatScope } : {}),
        });
        store.db
          .prepare(`INSERT INTO memory_migration_map (source, source_id, memory_id, migrated_at) VALUES (?, ?, ?, ?)`)
          .run("memory.sqlite", id, item.id, new Date().toISOString());
        report.migrated += 1;
      } catch (error) {
        report.errors.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    legacy.close();
  }
  return report;
}
