/**
 * Chat Policy engine facade:
 * - versioned ChatPolicy stored in SQLite (chat_policy + history)
 * - deterministic evaluation delegates to services/policy/ChatPolicyEngine
 * - under GRIHA_TELEGRAM_V2 the store lives in telegram.sqlite
 */
import Database from "better-sqlite3";
import path from "node:path";
import { openSqlite } from "../../../src/runtime/storage/sqlite.js";
import { getConfigDir } from "@griha/config";
import type {
  TelegramPolicyInput,
  TelegramPolicySnapshot,
  TelegramResponseMode,
  UserRule,
} from "@griha/shared-types";
import {
  evaluatePolicy,
  rulesToChatPolicySnapshot,
} from "../../../src/services/policy/ChatPolicyEngine.js";
import { isTelegramV2Enabled } from "../../../src/services/telegram/flags.js";
import { getTelegramDbPath } from "../../../src/services/telegram/ChatRegistryService.js";
import { ensureLegacyMigration } from "../../../src/services/telegram/migrations.js";

export type ResponseMode = TelegramResponseMode;

export interface ChatPolicy extends Omit<TelegramPolicySnapshot, "visibility"> {
  version: number;
  visibility?: TelegramPolicySnapshot["visibility"];
}

export type PolicyInput = TelegramPolicyInput;

export interface TurnDecision {
  archive: boolean;
  processMedia: boolean;
  invokeAgent: boolean;
  reply: boolean;
  reason: string;
}

/** Собрать детерминированную policy из structured-правил чата. */
export function rulesToChatPolicy(rules: UserRule[]): Omit<ChatPolicy, "version"> {
  return rulesToChatPolicySnapshot(rules);
}

export function evaluateChatPolicy(policy: ChatPolicy, input: PolicyInput): TurnDecision {
  const decision = evaluatePolicy(policy, input);
  return {
    archive: decision.archive,
    processMedia: decision.processMedia,
    invokeAgent: decision.invokeAgent,
    reply: decision.reply,
    reason: decision.reason,
  };
}

/** Оценка прямо из правил SQLite (production path — deterministic, без LLM). */
export function evaluatePolicyFromRules(
  rules: UserRule[],
  input: PolicyInput,
): TurnDecision {
  const policy: ChatPolicy = { version: 0, ...rulesToChatPolicy(rules) };
  return evaluateChatPolicy(policy, input);
}

// ── SQLite store: chat_policy + chat_policy_history ───────────────────────────

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS chat_policy (
  chat_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL,
  created_by TEXT NOT NULL,
  policy_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_policy_history (
  id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  source TEXT NOT NULL,
  created_by TEXT NOT NULL,
  policy_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_policy_history_chat
  ON chat_policy_history(chat_id, version);
`;

export interface StoredChatPolicy {
  chatId: string;
  version: number;
  source: string;
  createdBy: string;
  policy: ChatPolicy;
  createdAt: string;
  updatedAt: string;
}

interface PolicyRow {
  chat_id: string;
  version: number;
  source: string;
  created_by: string;
  policy_json: string;
  created_at: string;
  updated_at: string;
}

function rowToStored(row: PolicyRow): StoredChatPolicy {
  return {
    chatId: row.chat_id,
    version: row.version,
    source: row.source,
    createdBy: row.created_by,
    policy: JSON.parse(row.policy_json) as ChatPolicy,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ChatPolicyStore {
  private db: Database.Database;

  constructor(dbPath: string = path.join(getConfigDir(), "chat-policy.sqlite")) {
    this.db = openSqlite(dbPath);
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }

  get(chatId: string): StoredChatPolicy | null {
    const row = this.db
      .prepare(`SELECT * FROM chat_policy WHERE chat_id = ?`)
      .get(chatId) as PolicyRow | undefined;
    return row ? rowToStored(row) : null;
  }

  /** Записать новую версию + строка в history (audit trail). */
  record(
    chatId: string,
    policy: Omit<ChatPolicy, "version">,
    meta: { source: string; actorId: string },
  ): StoredChatPolicy {
    const now = new Date().toISOString();
    const existing = this.get(chatId);
    const version = (existing?.version ?? 0) + 1;
    const full: ChatPolicy = { ...policy, version };
    const json = JSON.stringify(full);
    this.db
      .prepare(
        `INSERT INTO chat_policy
         (chat_id, version, source, created_by, policy_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           version = excluded.version, source = excluded.source,
           created_by = excluded.created_by, policy_json = excluded.policy_json,
           updated_at = excluded.updated_at`,
      )
      .run(chatId, version, meta.source, meta.actorId, json, now, now);
    this.db
      .prepare(
        `INSERT INTO chat_policy_history
         (chat_id, version, source, created_by, policy_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(chatId, version, meta.source, meta.actorId, json, now);
    return this.get(chatId)!;
  }

  history(chatId: string, limit = 50): StoredChatPolicy[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM chat_policy_history WHERE chat_id = ? ORDER BY version DESC LIMIT ?`,
      )
      .all(chatId, limit) as PolicyRow[];
    return rows.map(rowToStored);
  }
}

let store: ChatPolicyStore | null = null;
export function getChatPolicyStore(): ChatPolicyStore {
  if (!store) {
    if (isTelegramV2Enabled()) {
      try {
        ensureLegacyMigration();
      } catch (err: unknown) {
        console.warn(
          "[telegram-v2] legacy migration failed:",
          err instanceof Error ? err.message : err,
        );
      }
    }
    store = new ChatPolicyStore(
      isTelegramV2Enabled() ? getTelegramDbPath() : undefined,
    );
  }
  return store;
}

/** Записать версионированную policy из текущих правил чата (+history). */
export function recordChatPolicyFromRules(
  chatId: string,
  rules: UserRule[],
  meta: { source: string; actorId: string },
): StoredChatPolicy {
  return getChatPolicyStore().record(chatId, rulesToChatPolicy(rules), meta);
}

export function closeChatPolicyStore(): void {
  store?.close();
  store = null;
}
