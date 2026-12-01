/**
 * Cleaning checks storage (P03).
 *
 * Separate SQLite file `~/.grish-ai/cleaning.sqlite` — не трогает
 * documents.sqlite (чеки/расходы) и другие БД.
 */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import { emit } from "@griha/observability";
import type {
  CleaningCheckRecord,
  CleaningCheckStatus,
  CleaningVerdict,
} from "./types.js";

export type CleaningCheckInsert = Omit<
  CleaningCheckRecord,
  "id" | "createdAt" | "updatedAt"
> & {
  id?: string;
  createdAt?: string;
  updatedAt?: string;
};

export interface CleaningCheckListQuery {
  chatId: string;
  threadId?: string;
  /** ISO timestamp inclusive. */
  from?: string;
  /** ISO timestamp exclusive. */
  to?: string;
  limit?: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cleaning_checks (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  thread_id TEXT,
  message_id TEXT,
  zone TEXT,
  verdict TEXT NOT NULL,
  ok_json TEXT NOT NULL DEFAULT '[]',
  issues_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0,
  photo_file_id TEXT,
  file_unique_id TEXT,
  storage_key TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  source TEXT NOT NULL DEFAULT 'telegram',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  escalated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cleaning_chat_date
  ON cleaning_checks(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cleaning_status
  ON cleaning_checks(status, created_at);
`;

interface CleaningRow {
  id: string;
  chat_id: string;
  thread_id: string | null;
  message_id: string | null;
  zone: string | null;
  verdict: string;
  ok_json: string;
  issues_json: string;
  confidence: number;
  photo_file_id: string | null;
  file_unique_id: string | null;
  storage_key: string | null;
  status: string;
  source: string;
  created_at: string;
  updated_at: string;
  escalated_at: string | null;
}

function parseArray(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

function rowToRecord(row: CleaningRow): CleaningCheckRecord {
  return {
    id: row.id,
    chatId: row.chat_id,
    threadId: row.thread_id ?? undefined,
    messageId: row.message_id ?? undefined,
    zone: row.zone ?? "",
    verdict: row.verdict as CleaningVerdict,
    ok: parseArray(row.ok_json),
    issues: parseArray(row.issues_json),
    confidence: row.confidence,
    photoFileId: row.photo_file_id ?? undefined,
    fileUniqueId: row.file_unique_id ?? undefined,
    storageKey: row.storage_key ?? undefined,
    status: row.status as CleaningCheckStatus,
    source: row.source as CleaningCheckRecord["source"],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    escalatedAt: row.escalated_at ?? undefined,
  };
}

export function getCleaningDbPath(): string {
  return path.join(getConfigDir(), "cleaning.sqlite");
}

export class CleaningService {
  private db: Database.Database | null = null;

  constructor(private readonly dbPath: string) {}

  init(): void {
    if (this.db) this.db.close();
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private requireDb(): Database.Database {
    if (!this.db) throw new Error("CleaningService not initialized — call init() first");
    return this.db;
  }

  record(input: CleaningCheckInsert): CleaningCheckRecord {
    const db = this.requireDb();
    const now = input.createdAt ?? new Date().toISOString();
    const id = input.id ?? randomUUID();
    db.prepare(
      `INSERT INTO cleaning_checks
       (id, chat_id, thread_id, message_id, zone, verdict, ok_json, issues_json,
        confidence, photo_file_id, file_unique_id, storage_key, status, source,
        created_at, updated_at, escalated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.chatId,
      input.threadId ?? null,
      input.messageId ?? null,
      input.zone || null,
      input.verdict,
      JSON.stringify(input.ok ?? []),
      JSON.stringify(input.issues ?? []),
      input.confidence ?? 0,
      input.photoFileId ?? null,
      input.fileUniqueId ?? null,
      input.storageKey ?? null,
      input.status ?? "new",
      input.source ?? "telegram",
      now,
      input.updatedAt ?? now,
      input.escalatedAt ?? null,
    );
    emit({
      component: "cleaning",
      event: "cleaning.check.recorded",
      chatId: input.chatId,
      ok: true,
      data: {
        checkId: id,
        verdict: input.verdict,
        confidence: input.confidence ?? 0,
        status: input.status ?? "new",
      },
    });
    return this.get(id)!;
  }

  get(id: string): CleaningCheckRecord | undefined {
    const row = this.requireDb()
      .prepare(`SELECT * FROM cleaning_checks WHERE id = ?`)
      .get(id) as CleaningRow | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  setStatus(id: string, status: CleaningCheckStatus): CleaningCheckRecord | undefined {
    this.requireDb()
      .prepare(`UPDATE cleaning_checks SET status = ?, updated_at = ? WHERE id = ?`)
      .run(status, new Date().toISOString(), id);
    return this.get(id);
  }

  markEscalated(id: string): CleaningCheckRecord | undefined {
    const now = new Date().toISOString();
    this.requireDb()
      .prepare(
        `UPDATE cleaning_checks SET status = 'escalated', escalated_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(now, now, id);
    return this.get(id);
  }

  list(q: CleaningCheckListQuery): CleaningCheckRecord[] {
    const conds = ["chat_id = ?"];
    const params: Array<string | number> = [q.chatId];
    if (q.threadId !== undefined) {
      conds.push("thread_id = ?");
      params.push(q.threadId);
    }
    if (q.from) {
      conds.push("created_at >= ?");
      params.push(q.from);
    }
    if (q.to) {
      conds.push("created_at < ?");
      params.push(q.to);
    }
    const limit = Math.min(Math.max(q.limit ?? 100, 1), 500);
    const rows = this.requireDb()
      .prepare(
        `SELECT * FROM cleaning_checks WHERE ${conds.join(" AND ")}
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params, limit) as CleaningRow[];
    return rows.map(rowToRecord);
  }

  countSince(chatId: string, sinceIso: string): number {
    const row = this.requireDb()
      .prepare(`SELECT count(*) AS n FROM cleaning_checks WHERE chat_id = ? AND created_at >= ?`)
      .get(chatId, sinceIso) as { n: number };
    return row.n;
  }

  /** P05: сколько эскалаций уже было сегодня (защита от спама owner). */
  countEscalatedSince(chatId: string, sinceIso: string): number {
    const row = this.requireDb()
      .prepare(
        `SELECT count(*) AS n FROM cleaning_checks
         WHERE chat_id = ? AND status = 'escalated' AND escalated_at >= ?`,
      )
      .get(chatId, sinceIso) as { n: number };
    return row.n;
  }

  /** Rows older than cutoff that still have a media blob (P08 retention). */
  findOlderThan(cutoffIso: string): CleaningCheckRecord[] {
    const rows = this.requireDb()
      .prepare(
        `SELECT * FROM cleaning_checks
         WHERE created_at < ? AND storage_key IS NOT NULL
         ORDER BY created_at ASC`,
      )
      .all(cutoffIso) as CleaningRow[];
    return rows.map(rowToRecord);
  }

  clearStorageKey(id: string): void {
    this.requireDb()
      .prepare(`UPDATE cleaning_checks SET storage_key = NULL, updated_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id);
  }
}

let singleton: CleaningService | null = null;

export function getCleaningService(): CleaningService {
  if (!singleton) {
    singleton = new CleaningService(getCleaningDbPath());
    singleton.init();
  }
  return singleton;
}

/** Test helper: close and forget the process-wide instance. */
export function resetCleaningServiceForTests(): void {
  singleton?.close();
  singleton = null;
}
