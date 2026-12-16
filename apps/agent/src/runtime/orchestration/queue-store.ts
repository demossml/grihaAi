/**
 * Durable Telegram turn queue.
 *
 * Pending messages and their order survive process restarts. Rows are keyed
 * by the pool's queue id (`q-N`) and store the serializable Telegram session
 * meta; callbacks/progress handlers are intentionally not persisted.
 */
import path from "node:path";
import Database from "better-sqlite3";
import { getConfigDir } from "@griha/config";

export interface DurableQueueRow {
  id: string;
  sessionKey: string;
  userId: number;
  message: string;
  meta: Record<string, unknown>;
  status: "queued" | "running";
  position: number;
  createdAt: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS queued_turns (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  message TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  status TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_queued_session ON queued_turns(session_key, position);
`;

export function defaultQueueDbPath(): string {
  return path.join(getConfigDir(), "turn-queue.sqlite");
}

export class TurnQueueStore {
  private readonly db: Database.Database;
  private readonly now: () => string;

  constructor(options: { filePath?: string; now?: () => string } = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.db = new Database(options.filePath ?? defaultQueueDbPath());
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }

  private nextPosition(sessionKey: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(position), -1) AS max_position FROM queued_turns WHERE session_key = ?`)
      .get(sessionKey) as { max_position: number };
    return Number(row.max_position) + 1;
  }

  enqueue(row: Omit<DurableQueueRow, "position" | "createdAt">): DurableQueueRow {
    const existing = this.get(row.id);
    if (existing) return existing;
    const position = this.nextPosition(row.sessionKey);
    const createdAt = this.now();
    this.db
      .prepare(
        `INSERT INTO queued_turns (id, session_key, user_id, message, meta_json, status, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.sessionKey,
        row.userId,
        row.message,
        JSON.stringify(row.meta),
        row.status,
        position,
        createdAt,
      );
    return { ...row, position, createdAt };
  }

  get(id: string): DurableQueueRow | null {
    const row = this.db.prepare(`SELECT * FROM queued_turns WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToQueueRow(row) : null;
  }

  updateStatus(id: string, status: DurableQueueRow["status"]): void {
    this.db.prepare(`UPDATE queued_turns SET status = ? WHERE id = ?`).run(status, id);
  }

  remove(id: string): void {
    this.db.prepare(`DELETE FROM queued_turns WHERE id = ?`).run(id);
  }

  listBySession(sessionKey: string): DurableQueueRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM queued_turns WHERE session_key = ? ORDER BY position ASC, created_at ASC`)
      .all(sessionKey) as Array<Record<string, unknown>>;
    return rows.map(rowToQueueRow);
  }

  listPending(): DurableQueueRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM queued_turns WHERE status = 'queued' ORDER BY session_key ASC, position ASC, created_at ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToQueueRow);
  }

  /** Persist a new order for a session's pending turns. */
  reorder(sessionKey: string, orderedIds: string[]): void {
    const tx = this.db.transaction(() => {
      const pendingIds = this.listBySession(sessionKey)
        .filter((r) => r.status === "queued")
        .map((r) => r.id);
      if (pendingIds.length !== orderedIds.length) return;
      for (let i = 0; i < orderedIds.length; i++) {
        this.db
          .prepare(`UPDATE queued_turns SET position = ? WHERE id = ? AND session_key = ?`)
          .run(i, orderedIds[i], sessionKey);
      }
    });
    tx();
  }

  /** Remove interrupted `running` rows; queued rows are returned for replay. */
  recoverInterrupted(): DurableQueueRow[] {
    this.db.prepare(`DELETE FROM queued_turns WHERE status = 'running'`).run();
    return this.listPending();
  }
}

function rowToQueueRow(row: Record<string, unknown>): DurableQueueRow {
  return {
    id: String(row.id),
    sessionKey: String(row.session_key),
    userId: Number(row.user_id),
    message: String(row.message),
    meta: JSON.parse(String(row.meta_json)) as Record<string, unknown>,
    status: row.status === "running" ? "running" : "queued",
    position: Number(row.position),
    createdAt: String(row.created_at),
  };
}
