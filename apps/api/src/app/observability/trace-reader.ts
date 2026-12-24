import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { getConfigDir } from "@griha/config";
import { assertCrossDbFileAllowed } from "../cross-db-policy.js";

export type TraceStatus = "running" | "success" | "failed" | "cancelled" | "timeout";

export interface TraceStepRecord {
  stepId: string;
  sequence: number;
  type: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  status: string;
  metadata?: Record<string, unknown>;
}

export interface WorkingTraceSummary {
  traceId: string;
  sessionId: string;
  userId?: string;
  chatId?: string;
  threadId?: string;
  taskType?: string;
  agentVersion: string;
  status: TraceStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  retryCount: number;
  stepCount: number;
  errorCode?: string;
  taskOutcome?: string;
}

export interface WorkingTrace extends WorkingTraceSummary {
  steps: TraceStepRecord[];
  final?: Record<string, unknown>;
  primaryFailure?: Record<string, unknown>;
  failureChain?: Array<Record<string, unknown>>;
}

export interface TraceListQuery {
  userIds: string[];
  chatId?: string;
  sessionId?: string;
  since?: string;
  until?: string;
  limit?: number;
}

interface TraceRow {
  trace_id: string;
  session_id: string;
  agent_version: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  user_id: string | null;
  chat_id: string | null;
  thread_id: string | null;
  task_type: string | null;
  steps_json: string;
  final_json: string | null;
  retry_count: number | null;
  primary_failure_json: string | null;
  failure_chain_json: string | null;
}

export function defaultTraceDbPath(): string {
  return process.env.GRIHA_TRACE_DB?.trim() || path.join(getConfigDir(), "traces.sqlite");
}

/**
 * Read-only access to the agent's trace SQLite database.
 *
 * The agent owns writes (TraceStore); the API only reads. Missing file/table is
 * a normal state on a fresh install and returns no traces rather than a 500.
 */
export class TraceReader {
  private readonly filePath: string;

  constructor(filePath: string = defaultTraceDbPath()) {
    this.filePath = filePath;
  }

  list(query: TraceListQuery): WorkingTraceSummary[] {
    if (query.userIds.length === 0) return [];
    const db = this.open();
    if (!db) return [];
    try {
      const where: string[] = [];
      const params: unknown[] = [];
      const placeholders = query.userIds.map(() => "?").join(", ");
      where.push(`user_id IN (${placeholders})`);
      params.push(...query.userIds);
      if (query.chatId) {
        where.push("chat_id = ?");
        params.push(query.chatId);
      }
      if (query.sessionId) {
        where.push("session_id = ?");
        params.push(query.sessionId);
      }
      if (query.since) {
        where.push("started_at >= ?");
        params.push(query.since);
      }
      if (query.until) {
        where.push("started_at <= ?");
        params.push(query.until);
      }
      const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
      const rows = db
        .prepare(`SELECT * FROM agent_traces WHERE ${where.join(" AND ")} ORDER BY started_at DESC LIMIT ?`)
        .all(...params, limit) as TraceRow[];
      return rows.map(rowToSummary);
    } finally {
      db.close();
    }
  }

  get(traceId: string): WorkingTrace | null {
    const db = this.open();
    if (!db) return null;
    try {
      const row = db.prepare("SELECT * FROM agent_traces WHERE trace_id = ?").get(traceId) as TraceRow | undefined;
      return row ? rowToTrace(row) : null;
    } finally {
      db.close();
    }
  }

  private open(): Database.Database | null {
    if (!fs.existsSync(this.filePath)) return null;
    assertCrossDbFileAllowed(this.filePath, "readonly");
    const db = new Database(this.filePath, { readonly: true, fileMustExist: true });
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_traces'")
      .get() as { name?: string } | undefined;
    if (!table?.name) {
      db.close();
      return null;
    }
    return db;
  }
}

function rowToSummary(row: TraceRow): WorkingTraceSummary {
  const steps = parseJsonArray(row.steps_json);
  const final = parseJsonObject(row.final_json);
  const durationMs = duration(row.started_at, row.finished_at);
  return {
    traceId: row.trace_id,
    sessionId: row.session_id,
    ...(row.user_id ? { userId: row.user_id } : {}),
    ...(row.chat_id ? { chatId: row.chat_id } : {}),
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
    ...(row.task_type ? { taskType: row.task_type } : {}),
    agentVersion: row.agent_version,
    status: row.status as TraceStatus,
    startedAt: row.started_at,
    ...(row.finished_at ? { finishedAt: row.finished_at } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    retryCount: row.retry_count ?? 0,
    stepCount: steps.length,
    ...(typeof final?.errorCode === "string" ? { errorCode: final.errorCode } : {}),
    ...(typeof final?.taskOutcome === "string" ? { taskOutcome: final.taskOutcome } : {}),
  };
}

function rowToTrace(row: TraceRow): WorkingTrace {
  return {
    ...rowToSummary(row),
    steps: parseJsonArray(row.steps_json) as unknown as TraceStepRecord[],
    ...(row.final_json ? { final: parseJsonObject(row.final_json) } : {}),
    ...(row.primary_failure_json ? { primaryFailure: parseJsonObject(row.primary_failure_json) } : {}),
    ...(row.failure_chain_json ? { failureChain: parseJsonArray(row.failure_chain_json) as Array<Record<string, unknown>> } : {}),
  };
}

function duration(startedAt: string, finishedAt: string | null): number | undefined {
  if (!finishedAt) return undefined;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined;
  return end - start;
}

function parseJsonArray(raw: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
