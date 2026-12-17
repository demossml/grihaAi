/**
 * Idempotent import of legacy Telegram state into telegram.sqlite.
 * Legacy files stay untouched (rollback = disable GRIHA_TELEGRAM_V2).
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import {
  ChatRegistryService,
  ensureTelegramSchema,
  getTelegramDbPath,
} from "./ChatRegistryService.js";

export interface LegacyStoreMigrationResult {
  updated: number;
  tables: string[];
  errors: string[];
}

export interface MigrationReport {
  dryRun: boolean;
  targetPath: string;
  chats: { total: number; inserted: number; skipped: number };
  policies: { total: number; inserted: number };
  policyHistory: { total: number; inserted: number };
  rules: { total: number; inserted: number };
  workspaceBindings: { total: number; bound: number };
  errors: string[];
}

export interface MigrateLegacyOptions {
  configDir?: string;
  dbPath?: string;
  dryRun?: boolean;
}

let lastLegacyMigrationKey: string | null = null;

/**
 * Run legacy import at most once per (configDir, targetDb) in this process.
 * Used by lazy singletons; explicit migrateLegacyTelegramData() always runs.
 */
export function ensureLegacyMigration(): MigrationReport | null {
  const key = `${getConfigDir()}|${getTelegramDbPath()}`;
  if (lastLegacyMigrationKey === key) return null;
  const report = migrateLegacyTelegramData();
  if (report.errors.length === 0) lastLegacyMigrationKey = key;
  return report;
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

function openSourceReadonly(filePath: string): Database.Database | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return new Database(filePath, { readonly: true });
  } catch {
    return null;
  }
}

function jsonFile<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

export function migrateChatIdInLegacyStores(input: {
  configDir?: string;
  fromChatId: string;
  toChatId: string;
}): LegacyStoreMigrationResult {
  const configDir = input.configDir ?? getConfigDir();
  const files = [
    "documents.sqlite",
    "cleaning.sqlite",
    "group-reminders.sqlite",
    "workspaces.sqlite",
    "finance.sqlite",
    "contacts.sqlite",
    "travel.sqlite",
    "memory.sqlite",
    "rules.sqlite",
    "chat-policy.sqlite",
  ];
  const result: LegacyStoreMigrationResult = { updated: 0, tables: [], errors: [] };
  for (const file of files) {
    const full = path.join(configDir, file);
    if (!fs.existsSync(full)) continue;
    let db: Database.Database | null = null;
    try {
      db = new Database(full);
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;
      const tx = db.transaction(() => {
        for (const table of tables) {
          if (!/^[A-Za-z0-9_]+$/.test(table.name)) continue;
          const cols = db!.prepare(`PRAGMA table_info(${table.name})`).all() as Array<{ name: string }>;
          if (!cols.some((c) => c.name === "chat_id")) continue;
          const info = db!
            .prepare(`UPDATE ${table.name} SET chat_id = ? WHERE chat_id = ?`)
            .run(input.toChatId, input.fromChatId);
          if (info.changes > 0) {
            result.updated += info.changes;
            result.tables.push(`${file}:${table.name}`);
          }
        }
      });
      tx();
    } catch (err: unknown) {
      result.errors.push(`${file}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      db?.close();
    }
  }
  const setupPath = path.join(configDir, "chat-setup.json");
  if (fs.existsSync(setupPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(setupPath, "utf8")) as {
        version?: number;
        chats?: Array<Record<string, unknown>>;
      };
      if (parsed && Array.isArray(parsed.chats)) {
        let changed = false;
        const migrated: Array<Record<string, unknown>> = [];
        for (const chat of parsed.chats) {
          let next = chat;
          if (String(chat.chatId) === input.fromChatId) {
            next = { ...chat, chatId: input.toChatId, updatedAt: new Date().toISOString() };
            changed = true;
          }
          const id = String(next.chatId ?? "");
          const existingIndex = migrated.findIndex((c) => String(c.chatId) === id);
          if (existingIndex >= 0) {
            if (migrated[existingIndex].status !== "active" && next.status === "active") {
              migrated[existingIndex] = next;
            }
            changed = true;
            continue;
          }
          migrated.push(next);
        }
        if (changed) {
          const tmp = `${setupPath}.tmp`;
          fs.writeFileSync(
            tmp,
            JSON.stringify({ ...parsed, version: parsed.version ?? 1, chats: migrated }, null, 2),
            { encoding: "utf8", mode: 0o600 },
          );
          fs.chmodSync(tmp, 0o600);
          fs.renameSync(tmp, setupPath);
          result.updated += 1;
          result.tables.push("chat-setup.json:chats");
        }
      }
    } catch (err: unknown) {
      result.errors.push(`chat-setup.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

export function migrateLegacyTelegramData(options: MigrateLegacyOptions = {}): MigrationReport {
  const configDir = options.configDir ?? getConfigDir();
  const dryRun = options.dryRun === true;
  const targetPath = options.dbPath ?? getTelegramDbPath();
  const report: MigrationReport = {
    dryRun,
    targetPath,
    chats: { total: 0, inserted: 0, skipped: 0 },
    policies: { total: 0, inserted: 0 },
    policyHistory: { total: 0, inserted: 0 },
    rules: { total: 0, inserted: 0 },
    workspaceBindings: { total: 0, bound: 0 },
    errors: [],
  };

  // Dry-run uses an in-memory target so nothing on disk changes.
  const registry = new ChatRegistryService(dryRun ? ":memory:" : targetPath);
  const target = dryRun
    ? (() => {
        const db = new Database(":memory:");
        ensureTelegramSchema(db);
        return db;
      })()
    : new Database(targetPath);
  if (!dryRun) ensureTelegramSchema(target);

  try {
    // 1) chat-setup.json → chats
    const setupPath = path.join(configDir, "chat-setup.json");
    const setup = jsonFile<{
      chats?: Array<{
        chatId: string;
        chatTitle?: string;
        chatType?: string;
        addedByUserId?: string;
        status?: string;
        presetId?: string;
        scenario?: string;
        createdAt?: string;
        updatedAt?: string;
        completedAt?: string;
        activatedAt?: string;
        deactivatedAt?: string;
        lastSeenAt?: string;
        waitingCustom?: boolean;
        pendingRules?: Array<{ key: string; value: string | boolean; kind: "hard" | "soft" }>;
      }>;
    }>(setupPath);
    for (const chat of setup?.chats ?? []) {
      report.chats.total++;
      if (dryRun) {
        report.chats.skipped++;
        continue;
      }
      const result = registry.importLegacyRecord(chat);
      if (result === "inserted") report.chats.inserted++;
      else report.chats.skipped++;
    }

    // 2) chat-policy.sqlite → chat_policy + history
    const policySource = openSourceReadonly(path.join(configDir, "chat-policy.sqlite"));
    if (policySource) {
      try {
        if (tableExists(policySource, "chat_policy")) {
          const rows = policySource.prepare("SELECT * FROM chat_policy").all() as Array<{
            chat_id: string;
            version: number;
            source: string;
            created_by: string;
            policy_json: string;
            created_at: string;
            updated_at: string;
          }>;
          const insert = target.prepare(
            `INSERT OR IGNORE INTO chat_policy
             (chat_id, version, source, created_by, policy_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const row of rows) {
            report.policies.total++;
            if (dryRun) continue;
            const info = insert.run(
              row.chat_id,
              row.version,
              row.source,
              row.created_by,
              row.policy_json,
              row.created_at,
              row.updated_at,
            );
            report.policies.inserted += info.changes;
          }
        }
        if (tableExists(policySource, "chat_policy_history")) {
          const rows = policySource.prepare("SELECT * FROM chat_policy_history").all() as Array<{
            chat_id: string;
            version: number;
            source: string;
            created_by: string;
            policy_json: string;
            created_at: string;
          }>;
          const insert = target.prepare(
            `INSERT INTO chat_policy_history
             (chat_id, version, source, created_by, policy_json, created_at)
             SELECT ?, ?, ?, ?, ?, ?
             WHERE NOT EXISTS (
               SELECT 1 FROM chat_policy_history
               WHERE chat_id = ? AND version = ? AND source = ? AND created_at = ?
             )`,
          );
          for (const row of rows) {
            report.policyHistory.total++;
            if (dryRun) continue;
            const info = insert.run(
              row.chat_id,
              row.version,
              row.source,
              row.created_by,
              row.policy_json,
              row.created_at,
              row.chat_id,
              row.version,
              row.source,
              row.created_at,
            );
            report.policyHistory.inserted += info.changes;
          }
        }
      } finally {
        policySource.close();
      }
    }

    // 3) rules.sqlite → user_rules
    const rulesSource = openSourceReadonly(path.join(configDir, "rules.sqlite"));
    if (rulesSource) {
      try {
        if (tableExists(rulesSource, "user_rules")) {
          const rows = rulesSource.prepare("SELECT * FROM user_rules").all() as Array<Record<string, unknown>>;
          const insert = target.prepare(
            `INSERT OR IGNORE INTO user_rules (
              id, scope, chat_id, owner_user_id, text, kind, rule_class, rule_key,
              rule_value, source, created_by, priority, enabled, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const row of rows) {
            report.rules.total++;
            if (dryRun) continue;
            const info = insert.run(
              String(row.id),
              String(row.scope),
              row.chat_id ?? null,
              row.owner_user_id ?? null,
              String(row.text ?? ""),
              String(row.kind ?? "soft"),
              row.rule_class ?? null,
              row.rule_key ?? null,
              row.rule_value ?? null,
              row.source ?? null,
              row.created_by ?? null,
              Number(row.priority ?? 100),
              Number(row.enabled ?? 1),
              String(row.created_at ?? new Date().toISOString()),
              String(row.updated_at ?? new Date().toISOString()),
            );
            report.rules.inserted += info.changes;
          }
        }
      } finally {
        rulesSource.close();
      }
    }

    // 4) workspaces.sqlite chat_bindings → chats.workspace_id
    const workspaceSource = openSourceReadonly(path.join(configDir, "workspaces.sqlite"));
    if (workspaceSource) {
      try {
        if (tableExists(workspaceSource, "chat_bindings")) {
          const rows = workspaceSource
            .prepare("SELECT chat_id, workspace_id FROM chat_bindings")
            .all() as Array<{ chat_id: string; workspace_id: string }>;
          for (const row of rows) {
            report.workspaceBindings.total++;
            if (dryRun) continue;
            const rec = registry.get(row.chat_id);
            if (rec && !rec.workspaceId) {
              registry.bindWorkspace(row.chat_id, row.workspace_id);
              report.workspaceBindings.bound++;
            }
          }
        }
      } finally {
        workspaceSource.close();
      }
    }

    return report;
  } catch (err: unknown) {
    report.errors.push(err instanceof Error ? err.message : String(err));
    return report;
  } finally {
    target.close();
    registry.close();
  }
}
