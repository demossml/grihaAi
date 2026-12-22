import BetterSqlite3 from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface EvolutionEvent {
  event_id: string;
  schema_version: string;
  timestamp: string;
  event_type: string;
  severity: string;
  source: string;
  service: string;
  [key: string]: unknown;
}

export interface EvolutionSinkOptions {
  url: string;
  token: string;
  enabled?: boolean;
  outboxPath?: string;
  service?: string;
  timeoutMs?: number;
  batchSize?: number;
}

interface OutboxRow {
  id: number;
  event_id: string;
  payload: string;
  attempts: number;
}

export class EvolutionSink {
  private readonly enabled: boolean;
  private readonly url: string;
  private readonly token: string;
  private readonly service: string;
  private readonly timeoutMs: number;
  private readonly batchSize: number;
  private db: BetterSqlite3.Database | null = null;
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  sent = 0;
  failed = 0;

  constructor(opts: EvolutionSinkOptions) {
    this.enabled = Boolean(opts.enabled);
    this.url = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
    this.service = opts.service ?? "api";
    this.timeoutMs = opts.timeoutMs ?? 500;
    this.batchSize = opts.batchSize ?? 50;
    if (!this.enabled) return;
    if (!this.url || !this.token) {
      this.enabled = false;
      return;
    }
    const outboxPath = opts.outboxPath ?? join(homedir(), ".grisha-ai", "evolution-outbox.db");
    mkdirSync(dirname(outboxPath), { recursive: true });
    this.db = new BetterSqlite3(outboxPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS evolution_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT UNIQUE NOT NULL,
        payload TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_evolution_outbox_due ON evolution_outbox(next_attempt_at, id);
    `);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  emit(event: Partial<EvolutionEvent> & { event_type: string }): void {
    if (!this.enabled || !this.db) return;
    const now = new Date().toISOString();
    const full: EvolutionEvent = {
      ...event,
      event_id: event.event_id ?? `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      schema_version: event.schema_version ?? "1",
      timestamp: event.timestamp ?? now,
      event_type: event.event_type,
      severity: event.severity ?? "INFO",
      source: event.source ?? "grisha_core",
      service: event.service ?? this.service,
    };
    try {
      this.db
        .prepare("INSERT OR IGNORE INTO evolution_outbox (event_id, payload) VALUES (?, ?)")
        .run(full.event_id, JSON.stringify(full));
    } catch {
      // Logging must never break the caller's path.
    }
  }

  start(intervalMs = 1000): void {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => {
      void this.flush();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.db?.close();
    this.db = null;
  }

  async flush(): Promise<void> {
    if (!this.enabled || !this.db || this.flushing) return;
    this.flushing = true;
    try {
      const now = new Date().toISOString();
      const rows = this.db
        .prepare(
          `SELECT id, event_id, payload, attempts
           FROM evolution_outbox
           WHERE next_attempt_at IS NULL OR next_attempt_at <= ?
           ORDER BY id ASC
           LIMIT ?`,
        )
        .all(now, this.batchSize) as OutboxRow[];
      if (rows.length === 0) return;

      const body = JSON.stringify({ events: rows.map((row) => JSON.parse(row.payload) as unknown) });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(`${this.url}/api/v1/events`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.token}`,
            "content-type": "application/json",
          },
          body,
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`http_${res.status}`);
        const deleteStmt = this.db.prepare("DELETE FROM evolution_outbox WHERE id = ?");
        const tx = this.db.transaction((ids: number[]) => {
          for (const id of ids) deleteStmt.run(id);
        });
        tx(rows.map((row) => row.id));
        this.sent += rows.length;
      } catch (err) {
        this.failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        const updateStmt = this.db.prepare(
          `UPDATE evolution_outbox
           SET attempts = attempts + 1,
               last_error = ?,
               next_attempt_at = ?
           WHERE id = ?`,
        );
        const tx = this.db.transaction((items: OutboxRow[]) => {
          for (const row of items) {
            const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(row.attempts + 1, 6));
            updateStmt.run(message.slice(0, 200), new Date(Date.now() + delayMs).toISOString(), row.id);
          }
        });
        tx(rows);
      } finally {
        clearTimeout(timeout);
      }
    } finally {
      this.flushing = false;
    }
  }
}

export function createEvolutionSinkFromEnv(env: NodeJS.ProcessEnv = process.env): EvolutionSink | undefined {
  const enabled = env.EVOLUTION_ENABLED === "1" || env.EVOLUTION_ENABLED === "true";
  if (!enabled) return undefined;
  const url = env.EVOLUTION_URL?.trim() ?? "";
  const token = env.EVOLUTION_INGEST_TOKEN?.trim() ?? "";
  if (!url || !token) return undefined;
  const sink = new EvolutionSink({
    enabled: true,
    url,
    token,
    outboxPath: env.EVOLUTION_OUTBOX_PATH?.trim() || undefined,
    service: env.EVOLUTION_SERVICE?.trim() || "api",
  });
  sink.start();
  return sink;
}
