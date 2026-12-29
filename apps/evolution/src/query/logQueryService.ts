import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import type { EventRepository } from "../storage/repositories.js";
import type { Database } from "../storage/database.js";

const MAX_SQL_ROWS = 500;
const SQL_TIMEOUT_MS = 5000;
export const ALLOWED_TABLES: Record<string, true> = {
  events: true,
  log_messages: true,
  investigations: true,
  errors: true,
  analysis_reports: true,
  analysis_jobs: true,
  capabilities: true,
  performance_metrics: true,
  storage_stats: true,
  audit_log: true,
};
const FORBIDDEN_SQL = /\b(ATTACH|DETACH|PRAGMA|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|VACUUM|REINDEX|ANALYZE|TRIGGER|SAVEPOINT|RELEASE|BEGIN|COMMIT|ROLLBACK)\b/i;
const GROUP_COLUMNS: Record<string, true> = {
  event_type: true,
  severity: true,
  tool_name: true,
  provider: true,
  model: true,
  conversation_id: true,
  module: true,
  service: true,
  channel: true,
  agent_mode: true,
  fingerprint: true,
  error_type: true,
  error_message: true,
  task_id: true,
  message_id: true,
  trace_id: true,
};
const METRICS: Record<string, string> = {
  count: "COUNT(*)",
  avg_duration_ms: "AVG(duration_ms)",
  sum_tokens_in: "SUM(tokens_in)",
  sum_tokens_out: "SUM(tokens_out)",
};

export class SqlValidationError extends Error {}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n\r]*/g, " ")
    .trim();
}

function validateReadOnlySql(input: string): string {
  const raw = stripSqlComments(input);
  if (!raw) throw new SqlValidationError("sql_empty");
  const sql = raw.replace(/;\s*$/, "").trim();
  if (sql.includes(";")) throw new SqlValidationError("multiple_statements_not_allowed");
  if (!/^(SELECT|WITH)\b/i.test(sql)) throw new SqlValidationError("only_select_or_with_allowed");
  if (!/\bSELECT\b/i.test(sql)) throw new SqlValidationError("select_required");
  if (FORBIDDEN_SQL.test(sql)) throw new SqlValidationError("sql_keyword_not_allowed");
  if (/\b(sqlite_|pragma_)/i.test(sql)) throw new SqlValidationError("sqlite_internal_table_not_allowed");

  const ctes = new Set<string>();
  for (const match of sql.matchAll(
    /\b(?:WITH|,)\s+(?:RECURSIVE\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\([^)]*\))?\s+AS\s*\(/gi,
  )) {
    ctes.add(match[1].toLowerCase());
  }
  for (const match of sql.matchAll(/\b(?:FROM|JOIN)\s+((?:[a-zA-Z_][a-zA-Z0-9_]*\s*,\s*)*[a-zA-Z_][a-zA-Z0-9_]*)/gi)) {
    for (const part of match[1].split(",")) {
      const table = part.trim().toLowerCase();
      if (!ALLOWED_TABLES[table] && !ctes.has(table)) {
        throw new SqlValidationError(`table_not_allowed:${table}`);
      }
    }
  }
  return sql;
}

function buildWhere(filters: Record<string, string | number | undefined>): { where: string; params: Array<string | number> } {
  const where: string[] = [];
  const params: Array<string | number> = [];
  const add = (column: string, value: string | number | undefined) => {
    if (value === undefined || value === "") return;
    where.push(`${column} = ?`);
    params.push(value);
  };
  add("event_type", filters.type);
  add("severity", filters.severity);
  add("module", filters.module);
  add("task_id", filters.task_id);
  add("trace_id", filters.trace_id);
  add("conversation_id", filters.conversation_id);
  add("turn_id", filters.turn_id);
  add("message_id", filters.message_id);
  if (filters.from) {
    where.push("timestamp >= ?");
    params.push(String(filters.from));
  }
  if (filters.to) {
    where.push("timestamp <= ?");
    params.push(String(filters.to));
  }
  return { where: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
}

/** EVR-16: only non-secret runtime variables are forwarded to the SQL worker. */
export function sqlWorkerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = { PATH: env.PATH ?? "" };
  if (env.TMPDIR) safe.TMPDIR = env.TMPDIR;
  if (env.LANG) safe.LANG = env.LANG;
  return safe;
}

interface SqlQueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  elapsed_ms: number;
}

interface SqlWorkerResponse {
  ok?: boolean;
  columns?: string[];
  rows?: Record<string, unknown>[];
  truncated?: boolean;
  error?: string;
}

export class LogQueryService {
  constructor(
    private readonly db: Database,
    private readonly eventRepo: EventRepository,
  ) {}

  queryLogs(filters: Record<string, string | number | undefined> = {}): Record<string, unknown>[] {
    return this.eventRepo.list(filters);
  }

  getRecentMessages(conversationId: string, limit = 20): Record<string, unknown>[] {
    const bounded = Math.min(Math.max(limit, 1), 200);
    return this.db
      .all<Record<string, unknown>>(
        `SELECT * FROM log_messages WHERE conversation_id = ?
         ORDER BY timestamp DESC LIMIT ?`,
        [conversationId, bounded],
      )
      .reverse();
  }

  getMessageWindow(messageId: string, limit = 5): Record<string, unknown>[] {
    const anchor = this.db.get<Record<string, unknown>>(
      "SELECT * FROM log_messages WHERE message_id = ? OR event_id = ?",
      [messageId, messageId],
    );
    if (!anchor) return [];
    const conversationId = String(anchor.conversation_id ?? "");
    const timestamp = String(anchor.timestamp ?? "");
    if (!conversationId) return [anchor];
    const before = this.db.all<Record<string, unknown>>(
      `SELECT * FROM log_messages
       WHERE conversation_id = ? AND timestamp <= ?
       ORDER BY timestamp DESC LIMIT ?`,
      [conversationId, timestamp, Math.min(Math.max(limit, 1), 100)],
    );
    const after = this.db.all<Record<string, unknown>>(
      `SELECT * FROM log_messages
       WHERE conversation_id = ? AND timestamp > ?
       ORDER BY timestamp ASC LIMIT ?`,
      [conversationId, timestamp, Math.min(Math.max(limit, 1), 100)],
    );
    const seen = new Set<string>();
    return [...before.reverse(), ...after].filter((row) => {
      const id = String(row.message_id ?? row.event_id ?? "");
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  getTrace(traceId: string): Record<string, unknown>[] {
    return this.eventRepo.byTrace(traceId);
  }

  getTurnBundle(turnId: string): {
    turn_id: string;
    events: Record<string, unknown>[];
    messages: Record<string, unknown>[];
  } {
    const events = this.db
      .all<{ payload: string }>(
        "SELECT payload FROM events WHERE turn_id = ? ORDER BY timestamp ASC, event_id ASC",
        [turnId],
      )
      .map((row) => JSON.parse(row.payload) as Record<string, unknown>);
    const messages = this.db.all<Record<string, unknown>>(
      "SELECT * FROM log_messages WHERE turn_id = ? ORDER BY timestamp ASC",
      [turnId],
    );
    return { turn_id: turnId, events, messages };
  }

  aggregate(
    metric: string,
    groupBy: string,
    filters: Record<string, string | number | undefined> = {},
  ): Array<{ key: string | null; value: number | null }> {
    const metricSql = METRICS[metric];
    if (!metricSql) throw new SqlValidationError(`metric_not_allowed:${metric}`);
    if (!GROUP_COLUMNS[groupBy]) throw new SqlValidationError(`group_by_not_allowed:${groupBy}`);
    const { where, params } = buildWhere(filters);
    const rows = this.db.all<{ key: string | null; value: number | null }>(
      `SELECT ${groupBy} AS key, ${metricSql} AS value
       FROM events ${where}
       GROUP BY ${groupBy}
       ORDER BY value DESC
       LIMIT 200`,
      params,
    );
    return rows;
  }

  private parseSqlWorkerResponse(message: SqlWorkerResponse | null | undefined, elapsed: number): SqlQueryResult {
    if (elapsed > SQL_TIMEOUT_MS) throw new SqlValidationError("sql_timeout");
    if (!message) throw new SqlValidationError("sql_invalid_response");
    if (!message.ok) throw new SqlValidationError(message.error ?? "sql_execution_failed");
    return {
      columns: message.columns ?? [],
      rows: message.rows ?? [],
      truncated: message.truncated === true,
      elapsed_ms: elapsed,
    };
  }

  /** EVR-16: non-blocking SQL execution in an isolated child process with a hard timeout. */
  async readSqlAsync(input: string): Promise<SqlQueryResult> {
    const sql = validateReadOnlySql(input);
    const started = Date.now();
    const require = createRequire(import.meta.url);
    const databaseModule = require.resolve("better-sqlite3");
    const runner = `
      const fs = require("node:fs");
      const Database = require(${JSON.stringify(databaseModule)});
      const payload = JSON.parse(fs.readFileSync(0, "utf8"));
      let db;
      try {
        db = new Database(payload.dbPath, { readonly: true, fileMustExist: true });
        db.pragma("query_only = ON");
        db.pragma("busy_timeout = 5000");
        const stmt = db.prepare(payload.sql);
        const columns = stmt.columns().map((column) => column.name);
        const rows = [];
        let truncated = false;
        for (const row of stmt.iterate()) {
          if (rows.length >= payload.maxRows) { truncated = true; break; }
          rows.push(row);
        }
        process.stdout.write(JSON.stringify({ ok: true, columns, rows, truncated }));
      } catch (error) {
        process.stdout.write(JSON.stringify({ ok: false, error: error && error.message ? String(error.message) : String(error) }));
      } finally {
        try { if (db) db.close(); } catch {}
      }
    `;
    const child = spawn(process.execPath, ["-e", runner], {
      stdio: ["pipe", "pipe", "pipe"],
      env: sqlWorkerEnv(),
    });
    return await new Promise<SqlQueryResult>((resolve, reject) => {
      let settled = false;
      const chunks: Buffer[] = [];
      let outputBytes = 0;
      let timer: NodeJS.Timeout | undefined;
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        action();
      };
      const killAndTimeout = (): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        child.kill("SIGKILL");
        reject(new SqlValidationError("sql_timeout"));
      };
      timer = setTimeout(killAndTimeout, SQL_TIMEOUT_MS);
      child.stdout.on("data", (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > 128 * 1024 * 1024) {
          child.kill("SIGKILL");
          finish(() => reject(new SqlValidationError("sql_execution_failed")));
          return;
        }
        chunks.push(chunk);
      });
      child.stderr.resume();
      child.on("error", (error) => {
        finish(() => reject(new SqlValidationError(error.message || "sql_execution_failed")));
      });
      child.on("close", (code, signal) => {
        finish(() => {
          if (signal) {
            reject(new SqlValidationError("sql_timeout"));
            return;
          }
          let parsed: SqlWorkerResponse | null = null;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as SqlWorkerResponse;
          } catch {
            parsed = null;
          }
          if (!parsed) {
            reject(new SqlValidationError(code === 0 ? "sql_invalid_response" : "sql_execution_failed"));
            return;
          }
          try {
            resolve(this.parseSqlWorkerResponse(parsed, Date.now() - started));
          } catch (error) {
            reject(error);
          }
        });
      });
      child.stdin.end(JSON.stringify({ dbPath: this.db.path, sql, maxRows: MAX_SQL_ROWS }));
    });
  }

  /**
   * @deprecated Compatibility wrapper for synchronous callers/tests. Production callers
   * should use readSqlAsync() so a long query cannot block the event loop.
   */
  readSql(input: string): SqlQueryResult {
    const sql = validateReadOnlySql(input);
    const started = Date.now();
    const require = createRequire(import.meta.url);
    const databaseModule = require.resolve("better-sqlite3");
    const runner = `
      const fs = require("node:fs");
      const Database = require(${JSON.stringify(databaseModule)});
      const payload = JSON.parse(fs.readFileSync(0, "utf8"));
      let db;
      try {
        db = new Database(payload.dbPath, { readonly: true, fileMustExist: true });
        db.pragma("query_only = ON");
        db.pragma("busy_timeout = 5000");
        const stmt = db.prepare(payload.sql);
        const columns = stmt.columns().map((column) => column.name);
        const rows = [];
        let truncated = false;
        for (const row of stmt.iterate()) {
          if (rows.length >= payload.maxRows) { truncated = true; break; }
          rows.push(row);
        }
        process.stdout.write(JSON.stringify({ ok: true, columns, rows, truncated }));
      } catch (error) {
        process.stdout.write(JSON.stringify({ ok: false, error: error && error.message ? String(error.message) : String(error) }));
      } finally {
        try { if (db) db.close(); } catch {}
      }
    `;
    const child = spawnSync(process.execPath, ["-e", runner], {
      input: JSON.stringify({ dbPath: this.db.path, sql, maxRows: MAX_SQL_ROWS }),
      encoding: "utf8",
      timeout: SQL_TIMEOUT_MS,
      maxBuffer: 128 * 1024 * 1024,
      env: sqlWorkerEnv(),
    });
    const elapsed = Date.now() - started;
    if (child.error && (child.error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw new SqlValidationError("sql_timeout");
    if (child.signal || elapsed > SQL_TIMEOUT_MS) throw new SqlValidationError("sql_timeout");
    let parsed: SqlWorkerResponse | null = null;
    try {
      parsed = JSON.parse(child.stdout ?? "") as SqlWorkerResponse;
    } catch {
      parsed = null;
    }
    if (!parsed) {
      if (child.status !== 0) throw new SqlValidationError("sql_execution_failed");
      throw new SqlValidationError("sql_invalid_response");
    }
    return this.parseSqlWorkerResponse(parsed, elapsed);
  }
}
