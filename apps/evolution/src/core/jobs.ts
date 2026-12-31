import { randomUUID } from "node:crypto";
import type { Database } from "../storage/database.js";

export type JobKind = "patch" | "outbox" | "poll" | "self_update" | "state_archive" | "auto_merge" | "auto_patch";
export type JobStatus = "queued" | "running" | "done" | "failed";

export interface JobRecord {
  job_id: string;
  kind: JobKind;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

type Row = {
  job_id: string;
  kind: string;
  payload_json: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

const MAX_ATTEMPTS = 3;

function toRecord(row: Row): JobRecord {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload_json) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return {
    job_id: row.job_id,
    kind: row.kind as JobKind,
    payload,
    status: row.status as JobStatus,
    attempts: row.attempts,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** W4-1: SQLite-backed durable job queue (survives restarts). */
export class JobStore {
  constructor(private readonly db: Database) {}

  enqueue(kind: JobKind, payload: Record<string, unknown>): JobRecord {
    const now = new Date().toISOString();
    const id = `job_${randomUUID()}`;
    this.db.execute(
      `INSERT INTO evolution_jobs (job_id, kind, payload_json, status, attempts, last_error, created_at, updated_at)
       VALUES (?, ?, ?, 'queued', 0, NULL, ?, ?)`,
      [id, kind, JSON.stringify(payload ?? {}), now, now],
    );
    return this.get(id)!;
  }

  get(jobId: string): JobRecord | null {
    const row = this.db.get<Row>("SELECT * FROM evolution_jobs WHERE job_id = ?", [jobId]);
    return row ? toRecord(row) : null;
  }

  claim(kind: JobKind, limit = 1): JobRecord[] {
    const out: JobRecord[] = [];
    this.db.transaction(() => {
      const rows = this.db.all<Row>(
        "SELECT * FROM evolution_jobs WHERE kind = ? AND status = 'queued' ORDER BY created_at ASC LIMIT ?",
        [kind, limit],
      );
      const now = new Date().toISOString();
      for (const row of rows) {
        const next = row.attempts + 1;
        this.db.execute(
          "UPDATE evolution_jobs SET status = 'running', attempts = ?, updated_at = ? WHERE job_id = ? AND status = 'queued'",
          [next, now, row.job_id],
        );
        out.push(toRecord({ ...row, status: "running", attempts: next, updated_at: now }));
      }
    });
    return out;
  }

  complete(jobId: string): void {
    this.db.execute("UPDATE evolution_jobs SET status = 'done', last_error = NULL, updated_at = ? WHERE job_id = ?", [
      new Date().toISOString(),
      jobId,
    ]);
  }

  fail(jobId: string, error: string, requeue = false): void {
    const job = this.get(jobId);
    const now = new Date().toISOString();
    const status: JobStatus = requeue && job && job.attempts < MAX_ATTEMPTS ? "queued" : "failed";
    this.db.execute("UPDATE evolution_jobs SET status = ?, last_error = ?, updated_at = ? WHERE job_id = ?", [
      status,
      error.slice(0, 500),
      now,
      jobId,
    ]);
  }

  listByStatus(kind: JobKind, status: JobStatus, limit = 50): JobRecord[] {
    return this.db
      .all<Row>("SELECT * FROM evolution_jobs WHERE kind = ? AND status = ? ORDER BY created_at ASC LIMIT ?", [kind, status, limit])
      .map(toRecord);
  }

  markInterrupted(): number {
    return this.db.execute(
      "UPDATE evolution_jobs SET status = 'failed', last_error = 'interrupted_by_restart', updated_at = ? WHERE status = 'running'",
      [new Date().toISOString()],
    ).changes;
  }

  /** On boot: running jobs with retries left go back to the queue, the rest fail. */
  resumeOnStart(): { requeued: number; failed: number } {
    const now = new Date().toISOString();
    const requeued = this.db.execute(
      "UPDATE evolution_jobs SET status = 'queued', last_error = 'interrupted_by_restart', updated_at = ? WHERE status = 'running' AND attempts < ?",
      [now, MAX_ATTEMPTS],
    ).changes;
    const failed = this.db.execute(
      "UPDATE evolution_jobs SET status = 'failed', last_error = 'interrupted_by_restart', updated_at = ? WHERE status = 'running'",
      [now],
    ).changes;
    return { requeued, failed };
  }

  /** Merge extra fields into an existing job payload. */
  setPayload(jobId: string, patch: Record<string, unknown>): void {
    const job = this.get(jobId);
    if (!job) return;
    this.db.execute("UPDATE evolution_jobs SET payload_json = ?, updated_at = ? WHERE job_id = ?", [
      JSON.stringify({ ...job.payload, ...patch }),
      new Date().toISOString(),
      jobId,
    ]);
  }

  todayCount(kind: JobKind): number {
    const today = new Date().toISOString().slice(0, 10);
    const row = this.db.get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM evolution_jobs WHERE kind = ? AND created_at >= ?",
      [kind, `${today}T00:00:00.000Z`],
    );
    return row?.c ?? 0;
  }

  todayDoneCount(kind: JobKind): number {
    const today = new Date().toISOString().slice(0, 10);
    const row = this.db.get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM evolution_jobs WHERE kind = ? AND status = 'done' AND created_at >= ?",
      [kind, `${today}T00:00:00.000Z`],
    );
    return row?.c ?? 0;
  }

  /** Sum of a numeric payload field over today's done jobs of a kind (e.g. tokensUsed). */
  todaySum(kind: JobKind, key: string): number {
    const today = new Date().toISOString().slice(0, 10);
    const rows = this.db.all<Row>(
      "SELECT * FROM evolution_jobs WHERE kind = ? AND status = 'done' AND created_at >= ?",
      [kind, `${today}T00:00:00.000Z`],
    );
    return rows.reduce((acc, row) => {
      const v = toRecord(row).payload[key];
      return acc + (typeof v === "number" && Number.isFinite(v) ? v : 0);
    }, 0);
  }

  findByPayload(kind: JobKind, key: string, value: string): JobRecord | null {
    const rows = this.db.all<Row>("SELECT * FROM evolution_jobs WHERE kind = ? ORDER BY created_at DESC", [kind]);
    for (const row of rows) {
      const rec = toRecord(row);
      if (rec.payload[key] === value) return rec;
    }
    return null;
  }
}
