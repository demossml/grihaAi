/**
 * Stage 7 handoff/escalation queue: group question -> human owner/ticket with
 * status, assignee and SLA. No message text is stored in analytics/audit.
 */
import path from "node:path";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { getConfigDir } from "@griha/config";
import { openSqlite, runMigrations } from "../../runtime/storage/sqlite.js";

export const HANDOFF_DB_FILE = "handoffs.sqlite";

export function getHandoffDbPath(): string {
  return process.env.GRISH_AI_HANDOFF_DB || path.join(getConfigDir(), HANDOFF_DB_FILE);
}

const MIGRATIONS = [
  {
    id: "001_handoffs",
    up(db: Database.Database) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS handoffs (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          thread_id TEXT,
          user_id TEXT,
          reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          assignee TEXT,
          sla_due_at TEXT,
          note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_handoffs_chat_status
          ON handoffs(chat_id, status, created_at);
      `);
    },
  },
];

export type HandoffStatus = "open" | "assigned" | "resolved" | "closed";

export interface HandoffRecord {
  id: string;
  workspaceId: string;
  chatId: string;
  threadId?: string;
  userId?: string;
  reason: string;
  status: HandoffStatus;
  assignee?: string;
  slaDueAt?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HandoffCreateInput {
  workspaceId: string;
  chatId: string;
  threadId?: string;
  userId?: string;
  reason: string;
  assignee?: string;
  slaMinutes?: number;
  note?: string;
}

interface HandoffRow {
  id: string;
  workspace_id: string;
  chat_id: string;
  thread_id: string | null;
  user_id: string | null;
  reason: string;
  status: string;
  assignee: string | null;
  sla_due_at: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

function rowToHandoff(row: HandoffRow): HandoffRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    chatId: row.chat_id,
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
    ...(row.user_id ? { userId: row.user_id } : {}),
    reason: row.reason,
    status: row.status as HandoffStatus,
    ...(row.assignee ? { assignee: row.assignee } : {}),
    ...(row.sla_due_at ? { slaDueAt: row.sla_due_at } : {}),
    ...(row.note ? { note: row.note } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class HandoffService {
  private readonly db: Database.Database;

  constructor(
    dbPath: string = getHandoffDbPath(),
    private readonly now: () => Date = () => new Date(),
  ) {
    this.db = openSqlite(dbPath);
    runMigrations(this.db, MIGRATIONS, () => this.now().toISOString());
  }

  close(): void {
    this.db.close();
  }

  create(input: HandoffCreateInput): HandoffRecord {
    const now = this.now();
    const id = randomUUID();
    const slaDueAt = input.slaMinutes && input.slaMinutes > 0
      ? new Date(now.getTime() + input.slaMinutes * 60_000).toISOString()
      : undefined;
    this.db
      .prepare(
        `INSERT INTO handoffs
         (id, workspace_id, chat_id, thread_id, user_id, reason, status, assignee, sla_due_at, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.chatId,
        input.threadId ?? null,
        input.userId ?? null,
        input.reason,
        input.assignee ? "assigned" : "open",
        input.assignee ?? null,
        slaDueAt ?? null,
        input.note ?? null,
        now.toISOString(),
        now.toISOString(),
      );
    return this.get(id)!;
  }

  get(id: string): HandoffRecord | undefined {
    const row = this.db.prepare(`SELECT * FROM handoffs WHERE id = ?`).get(id) as
      | HandoffRow
      | undefined;
    return row ? rowToHandoff(row) : undefined;
  }

  list(chatId: string, status?: HandoffStatus, limit = 50): HandoffRecord[] {
    const rows = status
      ? (this.db
          .prepare(`SELECT * FROM handoffs WHERE chat_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?`)
          .all(chatId, status, Math.min(Math.max(limit, 1), 200)) as HandoffRow[])
      : (this.db
          .prepare(`SELECT * FROM handoffs WHERE chat_id = ? ORDER BY created_at DESC LIMIT ?`)
          .all(chatId, Math.min(Math.max(limit, 1), 200)) as HandoffRow[]);
    return rows.map(rowToHandoff);
  }

  update(
    id: string,
    patch: { status?: HandoffStatus; assignee?: string; note?: string },
  ): HandoffRecord | undefined {
    const current = this.get(id);
    if (!current) return undefined;
    const status = patch.status ?? current.status;
    const assignee = patch.assignee ?? current.assignee;
    const note = patch.note ?? current.note;
    const info = this.db
      .prepare(
        `UPDATE handoffs SET status = ?, assignee = ?, note = ?, updated_at = ? WHERE id = ?`,
      )
      .run(status, assignee ?? null, note ?? null, this.now().toISOString(), id);
    return info.changes > 0 ? this.get(id) : undefined;
  }

  overdue(chatId: string): HandoffRecord[] {
    const nowIso = this.now().toISOString();
    const rows = this.db
      .prepare(
        `SELECT * FROM handoffs
         WHERE chat_id = ? AND status IN ('open', 'assigned') AND sla_due_at IS NOT NULL AND sla_due_at < ?
         ORDER BY sla_due_at ASC`,
      )
      .all(chatId, nowIso) as HandoffRow[];
    return rows.map(rowToHandoff);
  }

  stats(chatId: string): { open: number; assigned: number; resolved: number; closed: number; overdue: number } {
    const rows = this.db
      .prepare(`SELECT status, COUNT(*) AS n FROM handoffs WHERE chat_id = ? GROUP BY status`)
      .all(chatId) as Array<{ status: string; n: number }>;
    const n = (status: string): number => rows.find((r) => r.status === status)?.n ?? 0;
    return {
      open: n("open"),
      assigned: n("assigned"),
      resolved: n("resolved"),
      closed: n("closed"),
      overdue: this.overdue(chatId).length,
    };
  }
}

let singleton: HandoffService | null = null;

export function getHandoffService(): HandoffService {
  if (!singleton) singleton = new HandoffService();
  return singleton;
}
