/**
 * SQLite storage for the durable orchestrator.
 *
 * DB: `~/.grish-ai/orchestration.sqlite` (override with `GRISH_AI_HOME` or
 * `filePath`). Tables:
 *   events, command_receipts, turns, outbox
 *
 * One transaction commits events + turn projection + effect rows + receipt.
 */
import Database from "better-sqlite3";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import type { OutboxEffect, TurnRecord, TurnReply, TurnStatus } from "./types.js";

export interface OrchestrationStoreOptions {
  filePath?: string;
  now?: () => string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_aggregate ON events(aggregate_type, aggregate_id, seq);

CREATE TABLE IF NOT EXISTS command_receipts (
  command_id TEXT PRIMARY KEY,
  aggregate_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  chat_id TEXT,
  user_id TEXT,
  thread_id TEXT,
  update_id INTEGER,
  status TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  reply_json TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_key, created_at);
CREATE INDEX IF NOT EXISTS idx_turns_status ON turns(status);

CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  locked_by TEXT,
  lease_until TEXT,
  payload_json TEXT NOT NULL,
  result_json TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(status, available_at);
CREATE INDEX IF NOT EXISTS idx_outbox_aggregate ON outbox(aggregate_id, created_at);
`;

interface TurnRow {
  id: string;
  session_key: string;
  chat_id: string | null;
  user_id: string | null;
  thread_id: string | null;
  update_id: number | null;
  status: string;
  message: string;
  reply_json: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

interface OutboxRow {
  id: string;
  kind: string;
  aggregate_id: string;
  status: string;
  attempts: number;
  available_at: string;
  locked_by: string | null;
  lease_until: string | null;
  payload_json: string;
  result_json: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export function defaultOrchestrationDbPath(): string {
  return path.join(getConfigDir(), "orchestration.sqlite");
}

function rowToTurn(row: TurnRow): TurnRecord {
  return {
    id: row.id,
    sessionKey: row.session_key,
    chatId: row.chat_id ?? undefined,
    userId: row.user_id ?? undefined,
    threadId: row.thread_id ?? undefined,
    updateId: row.update_id ?? undefined,
    status: row.status as TurnStatus,
    message: row.message,
    reply: row.reply_json ? (JSON.parse(row.reply_json) as TurnReply) : undefined,
    errorCode: row.error_code ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToEffect(row: OutboxRow): OutboxEffect {
  return {
    id: row.id,
    kind: row.kind,
    aggregateId: row.aggregate_id,
    status: row.status as OutboxEffect["status"],
    attempts: row.attempts,
    availableAt: row.available_at,
    lockedBy: row.locked_by ?? undefined,
    leaseUntil: row.lease_until ?? undefined,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    result: row.result_json ? (JSON.parse(row.result_json) as Record<string, unknown>) : undefined,
    lastError: row.last_error ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class OrchestrationStore {
  private readonly db: Database.Database;
  private readonly now: () => string;

  constructor(options: OrchestrationStoreOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    const filePath = options.filePath ?? defaultOrchestrationDbPath();
    this.db = new Database(filePath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA_SQL);
    this.ensureColumn("outbox", "lease_until", "TEXT");
    this.ensureColumn("outbox", "result_json", "TEXT");
  }

  /** Forward-only additive migration for databases created before a column existed. */
  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    const tx = this.db.transaction(fn);
    return tx();
  }

  /** Internal for atomic multi-table writes within a transaction. */
  raw<T>(fn: (db: Database.Database) => T): T {
    return fn(this.db);
  }

  getTurn(id: string): TurnRecord | null {
    const row = this.db.prepare(`SELECT * FROM turns WHERE id = ?`).get(id) as TurnRow | undefined;
    return row ? rowToTurn(row) : null;
  }

  listTurns(options: { status?: TurnStatus; sessionKey?: string; limit?: number } = {}): TurnRecord[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (options.status) {
      where.push("status = ?");
      params.push(options.status);
    }
    if (options.sessionKey) {
      where.push("session_key = ?");
      params.push(options.sessionKey);
    }
    const limit = options.limit ?? 100;
    const sql = `SELECT * FROM turns ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...params, limit) as TurnRow[]).map(rowToTurn);
  }

  saveTurn(turn: TurnRecord): void {
    this.db
      .prepare(
        `INSERT INTO turns (id, session_key, chat_id, user_id, thread_id, update_id, status, message, reply_json, error_code, created_at, updated_at)
         VALUES (@id, @sessionKey, @chatId, @userId, @threadId, @updateId, @status, @message, @replyJson, @errorCode, @createdAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           reply_json = excluded.reply_json,
           error_code = excluded.error_code,
           updated_at = excluded.updated_at`,
      )
      .run({
        id: turn.id,
        sessionKey: turn.sessionKey,
        chatId: turn.chatId ?? null,
        userId: turn.userId ?? null,
        threadId: turn.threadId ?? null,
        updateId: turn.updateId ?? null,
        status: turn.status,
        message: turn.message,
        replyJson: turn.reply ? JSON.stringify(turn.reply) : null,
        errorCode: turn.errorCode ?? null,
        createdAt: turn.createdAt,
        updatedAt: turn.updatedAt,
      });
  }

  appendEvent(event: {
    id: string;
    type: string;
    aggregateType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO events (id, type, aggregate_type, aggregate_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.type,
        event.aggregateType,
        event.aggregateId,
        JSON.stringify(event.payload),
        event.createdAt,
      );
  }

  listEvents(aggregateId?: string): Array<{
    seq: number;
    id: string;
    type: string;
    aggregateType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }> {
    const rows = aggregateId
      ? (this.db
          .prepare(`SELECT * FROM events WHERE aggregate_id = ? ORDER BY seq ASC`)
          .all(aggregateId) as Array<Record<string, unknown>>)
      : (this.db.prepare(`SELECT * FROM events ORDER BY seq ASC`).all() as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      seq: Number(r.seq),
      id: String(r.id),
      type: String(r.type),
      aggregateType: String(r.aggregate_type),
      aggregateId: String(r.aggregate_id),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }

  /** Events after a cursor for client resync / SSE streaming. */
  listEventsSince(sinceSeq: number, limit = 500): Array<{
    seq: number;
    id: string;
    type: string;
    aggregateType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?`)
      .all(sinceSeq, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      seq: Number(r.seq),
      id: String(r.id),
      type: String(r.type),
      aggregateType: String(r.aggregate_type),
      aggregateId: String(r.aggregate_id),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }

  getReceipt(commandId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare(`SELECT result_json FROM command_receipts WHERE command_id = ?`)
      .get(commandId) as { result_json: string } | undefined;
    return row ? (JSON.parse(row.result_json) as Record<string, unknown>) : null;
  }

  saveReceipt(commandId: string, aggregateId: string, result: Record<string, unknown>): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO command_receipts (command_id, aggregate_id, result_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(commandId, aggregateId, JSON.stringify(result), this.now());
  }

  insertEffect(effect: OutboxEffect): void {
    this.db
      .prepare(
        `INSERT INTO outbox (id, kind, aggregate_id, status, attempts, available_at, locked_by, lease_until, payload_json, result_json, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        effect.id,
        effect.kind,
        effect.aggregateId,
        effect.status,
        effect.attempts,
        effect.availableAt,
        effect.lockedBy ?? null,
        effect.leaseUntil ?? null,
        JSON.stringify(effect.payload),
        effect.result ? JSON.stringify(effect.result) : null,
        effect.lastError ?? null,
        effect.createdAt,
        effect.updatedAt,
      );
  }

  getEffect(id: string): OutboxEffect | null {
    const row = this.db.prepare(`SELECT * FROM outbox WHERE id = ?`).get(id) as OutboxRow | undefined;
    return row ? rowToEffect(row) : null;
  }

  listEffects(options: { status?: OutboxEffect["status"]; aggregateId?: string; limit?: number } = {}): OutboxEffect[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (options.status) {
      where.push("status = ?");
      params.push(options.status);
    }
    if (options.aggregateId) {
      where.push("aggregate_id = ?");
      params.push(options.aggregateId);
    }
    const limit = options.limit ?? 200;
    const sql = `SELECT * FROM outbox ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at ASC, id ASC LIMIT ?`;
    return (this.db.prepare(sql).all(...params, limit) as OutboxRow[]).map(rowToEffect);
  }

  /**
   * Claim due effects for a worker. An aggregate never runs two effects at
   * once, and effects of one aggregate run in creation order across lanes.
   */
  claimDueEffects(
    workerId: string,
    nowIso: string,
    limit = 16,
    leaseMs = 60_000,
    kinds?: string[],
  ): OutboxEffect[] {
    return this.transaction(() => {
      const kindFilter =
        kinds && kinds.length > 0 ? `AND kind IN (${kinds.map(() => "?").join(", ")})` : "";
      const kindParams = kinds && kinds.length > 0 ? kinds : [];
      // Expired leases are reclaimable: a dead worker must not strand effects.
      this.db
        .prepare(
          `UPDATE outbox SET status = 'pending', locked_by = NULL, lease_until = NULL, updated_at = ?
           WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until <= ? ${kindFilter}`,
        )
        .run(nowIso, nowIso, ...kindParams);
      const leaseUntil = new Date(new Date(nowIso).getTime() + leaseMs).toISOString();
      const rows = this.db
        .prepare(
          `SELECT * FROM outbox
           WHERE status = 'pending' AND available_at <= ? ${kindFilter}
           ORDER BY created_at ASC, id ASC`,
        )
        .all(nowIso, ...kindParams) as OutboxRow[];
      const runningAggregates = new Set(
        (this.db.prepare(`SELECT aggregate_id FROM outbox WHERE status = 'running'`).all() as Array<{ aggregate_id: string }>).map(
          (r) => r.aggregate_id,
        ),
      );
      const claimed: OutboxEffect[] = [];
      const seenPending = new Set<string>();
      for (const row of rows) {
        if (claimed.length >= limit) break;
        const aggregate = row.aggregate_id;
        if (runningAggregates.has(aggregate)) continue;
        // Earlier pending effect of the same aggregate that cannot run yet
        // (available_at in the future) blocks later effects of that aggregate.
        if (seenPending.has(aggregate)) continue;
        const earlier = this.db
          .prepare(
            `SELECT id FROM outbox
             WHERE aggregate_id = ? AND status = 'pending' AND created_at < ? AND id != ?
             LIMIT 1`,
          )
          .get(aggregate, row.created_at, row.id) as { id: string } | undefined;
        if (earlier) continue;
        const result = this.db
          .prepare(
            `UPDATE outbox SET status = 'running', locked_by = ?, lease_until = ?, updated_at = ?
             WHERE id = ? AND status = 'pending'`,
          )
          .run(workerId, leaseUntil, nowIso, row.id);
        if (result.changes > 0) {
          claimed.push({
            ...rowToEffect(row),
            status: "running",
            lockedBy: workerId,
            leaseUntil,
            updatedAt: nowIso,
          });
          seenPending.add(aggregate);
        }
      }
      return claimed;
    });
  }

  completeEffect(id: string, nowIso: string, resultPayload?: Record<string, unknown>): void {
    this.db
      .prepare(
        `UPDATE outbox SET status = 'done', locked_by = NULL, lease_until = NULL, last_error = NULL, updated_at = ?, result_json = COALESCE(?, result_json)
         WHERE id = ?`,
      )
      .run(nowIso, resultPayload ? JSON.stringify(resultPayload) : null, id);
  }

  /** Heartbeat: extend the lease of a running effect owned by this worker. */
  renewEffectLease(id: string, workerId: string, leaseUntil: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE outbox SET lease_until = ? WHERE id = ? AND status = 'running' AND locked_by = ?`,
      )
      .run(leaseUntil, id, workerId);
    return res.changes > 0;
  }

  failEffect(id: string, nowIso: string, error: string, nextAvailableAt: string, maxAttempts: number): OutboxEffect["status"] {
    const effect = this.getEffect(id);
    if (!effect) return "failed";
    const attempts = effect.attempts + 1;
    const status: OutboxEffect["status"] = attempts >= maxAttempts ? "failed" : "pending";
    this.db
      .prepare(
        `UPDATE outbox SET status = ?, attempts = ?, locked_by = NULL, lease_until = NULL, last_error = ?, available_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, attempts, error.slice(0, 1000), nextAvailableAt, nowIso, id);
    return status;
  }

  /** Effects left running by a lost process are retired (never blindly replayed). */
  retireInterruptedEffects(nowIso: string): OutboxEffect[] {
    return this.transaction(() => {
      const rows = this.db.prepare(`SELECT * FROM outbox WHERE status = 'running'`).all() as OutboxRow[];
      for (const row of rows) {
        this.db
          .prepare(
            `UPDATE outbox SET status = 'retired', locked_by = NULL, lease_until = NULL, last_error = 'interrupted', updated_at = ?
             WHERE id = ? AND status = 'running'`,
          )
          .run(nowIso, row.id);
      }
      return rows.map((r) => ({ ...rowToEffect(r), status: "retired" as const, lastError: "interrupted", updatedAt: nowIso }));
    });
  }
}
