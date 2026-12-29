import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { assertCrossDbFileAllowed } from "../cross-db-policy.js";
import { defaultTraceDbPath } from "./trace-reader.js";

export type TraceWriteStatus = "running" | "success" | "failed" | "cancelled" | "timeout";

export interface TraceWriteStep {
  stepId: string;
  sequence: number;
  type: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  status: string;
  metadata?: Record<string, unknown>;
}

export interface TraceWriteTrace {
  traceId: string;
  sessionId: string;
  userId?: string;
  chatId?: string;
  threadId?: string;
  taskType?: string;
  agentVersion: string;
  status: TraceWriteStatus;
  startedAt: string;
  finishedAt?: string;
  steps: TraceWriteStep[];
  retryCount: number;
  final?: Record<string, unknown>;
}

export const TRACE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_traces (
  trace_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  agent_version TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  user_id TEXT,
  chat_id TEXT,
  thread_id TEXT,
  task_type TEXT,
  steps_json TEXT NOT NULL,
  final_json TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  primary_failure_json TEXT,
  failure_chain_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_traces_session ON agent_traces(session_id);
CREATE INDEX IF NOT EXISTS idx_agent_traces_started ON agent_traces(started_at);
`;

const LATE_COLUMNS = [
  "retry_count INTEGER NOT NULL DEFAULT 0",
  "primary_failure_json TEXT",
  "failure_chain_json TEXT",
];

/**
 * Writes API-owned turn traces into the shared `traces.sqlite`.
 *
 * The Telegram agent owns its own trace rows; the API appends PWA turn rows
 * with distinct `pwa:<turnId>` ids. This is an explicitly allowlisted R-37
 * cross-DB write (see cross-db-policy.ts and ADR-001).
 */
export class TraceWriter {
  private readonly explicitPath?: string;

  constructor(filePath?: string) {
    this.explicitPath = filePath;
  }

  save(trace: TraceWriteTrace): void {
    const filePath = this.explicitPath ?? defaultTraceDbPath();
    assertCrossDbFileAllowed(filePath, "readwrite");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const db = new Database(filePath);
    try {
      db.pragma("busy_timeout = 1000");
      db.pragma("journal_mode = WAL");
      db.exec(TRACE_SCHEMA_SQL);
      const columns = db.prepare("PRAGMA table_info(agent_traces)").all() as Array<{ name: string }>;
      const existing = new Set(columns.map((column) => column.name));
      for (const column of LATE_COLUMNS) {
        const name = column.split(" ")[0]!;
        if (!existing.has(name)) db.exec(`ALTER TABLE agent_traces ADD COLUMN ${column}`);
      }
      const now = new Date().toISOString();
      db.prepare(
        `INSERT OR REPLACE INTO agent_traces (
          trace_id, session_id, agent_version, status,
          started_at, finished_at, user_id, chat_id, thread_id, task_type,
          steps_json, final_json, retry_count, primary_failure_json, failure_chain_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      ).run(
        trace.traceId,
        trace.sessionId,
        trace.agentVersion,
        trace.status,
        trace.startedAt,
        trace.finishedAt ?? null,
        trace.userId ?? null,
        trace.chatId ?? null,
        trace.threadId ?? null,
        trace.taskType ?? null,
        JSON.stringify(trace.steps),
        trace.final ? JSON.stringify(trace.final) : null,
        trace.retryCount ?? 0,
        now,
      );
      const retentionDays = 30;
      const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
      db.prepare("DELETE FROM agent_traces WHERE started_at < ?").run(cutoff);
    } finally {
      db.close();
    }
  }
}
