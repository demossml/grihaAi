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
  event_name?: string;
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
  deadLetterLimit?: number;
}

interface OutboxRow {
  id: number;
  event_id: string;
  payload: string;
  attempts: number;
}

interface IngestAck {
  accepted_event_ids?: unknown;
  duplicate_event_ids?: unknown;
  rejected?: unknown;
}

export class EvolutionSink {
  private readonly enabled: boolean;
  private readonly url: string;
  private readonly token: string;
  private readonly service: string;
  private readonly timeoutMs: number;
  private readonly batchSize: number;
  private readonly deadLetterLimit: number;
  private db: BetterSqlite3.Database | null = null;
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  sent = 0;
  failed = 0;
  emitted = 0;
  emitFailures = 0;
  deadLettered = 0;
  lastError: string | null = null;

  constructor(opts: EvolutionSinkOptions) {
    this.enabled = Boolean(opts.enabled);
    this.url = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
    this.service = opts.service ?? "api";
    this.timeoutMs = opts.timeoutMs ?? 500;
    this.batchSize = opts.batchSize ?? 50;
    this.deadLetterLimit = Math.max(1, opts.deadLetterLimit ?? 1000);
    if (!this.enabled) return;
    if (!this.url || !this.token) {
      this.enabled = false;
      return;
    }
    const outboxPath = opts.outboxPath ?? join(process.env.GRISH_AI_HOME ?? homedir(), ".grish-ai", "evolution-outbox.db");
    mkdirSync(dirname(outboxPath), { recursive: true });
    this.db = new BetterSqlite3(outboxPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = FULL");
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
      CREATE TABLE IF NOT EXISTS evolution_outbox_dead_letter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get outboxDepth(): number {
    if (!this.db) return 0;
    const row = this.db.prepare("SELECT COUNT(*) AS c FROM evolution_outbox").get() as { c: number };
    return row?.c ?? 0;
  }

  get metrics(): Record<string, number | string | null> {
    return {
      emitted: this.emitted,
      emit_failures: this.emitFailures,
      sent: this.sent,
      failed: this.failed,
      dead_lettered: this.deadLettered,
      outbox_depth: this.outboxDepth,
      last_error: this.lastError,
    };
  }

  emit(event: Partial<EvolutionEvent> & ({ event_type: string } | { event_name: string })): void {
    if (!this.enabled || !this.db) return;
    const now = new Date().toISOString();
    const fallbackName = "event_name" in event && typeof event.event_name === "string" ? event.event_name : "custom";
    const eventType = "event_type" in event && typeof event.event_type === "string" ? event.event_type : fallbackName;
    const occurredAt = "occurred_at" in event && typeof event.occurred_at === "string" ? event.occurred_at : now;
    const full: EvolutionEvent = {
      ...event,
      event_id: event.event_id ?? `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      schema_version: event.schema_version ?? "1",
      timestamp: event.timestamp ?? occurredAt,
      event_type: eventType,
      severity: event.severity ?? "INFO",
      source: event.source ?? "grisha_core",
      service: event.service ?? this.service,
    };
    this.emitted += 1;
    try {
      this.db
        .prepare("INSERT OR IGNORE INTO evolution_outbox (event_id, payload) VALUES (?, ?)")
        .run(full.event_id, JSON.stringify(full));
    } catch (err) {
      // Logging must never break the caller's path; failures must still be observable.
      this.emitFailures += 1;
      this.lastError = err instanceof Error ? err.message : String(err);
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

  private async postBatch(body: string): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.url}/api/v2/events:ingest`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body,
        signal: controller.signal,
      });
      if (res.status === 404) {
        const legacy = await fetch(`${this.url}/api/v1/events`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.token}`,
            "content-type": "application/json",
          },
          body,
          signal: controller.signal,
        });
        return legacy;
      }
      return res;
    } finally {
      clearTimeout(timeout);
    }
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
      const res = await this.postBatch(body);
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`http_${res.status}${text ? `:${text.slice(0, 120)}` : ""}`);
      }
      const parsed = (await res.json().catch(() => null)) as IngestAck | null;
      const hasPerEventAck = parsed && (Array.isArray(parsed.accepted_event_ids) || Array.isArray(parsed.duplicate_event_ids));
      if (!hasPerEventAck) {
        // Legacy v1 ACK: the whole accepted batch was persisted.
        const ids = rows.map((row) => row.id);
        const deleteStmt = this.db.prepare("DELETE FROM evolution_outbox WHERE id = ?");
        this.db.transaction((items: number[]) => {
          for (const id of items) deleteStmt.run(id);
        })(ids);
        this.sent += rows.length;
        return;
      }
      const ack = parsed as IngestAck;
      const acceptedIds = new Set([
        ...(Array.isArray(ack.accepted_event_ids) ? ack.accepted_event_ids.map(String) : []),
        ...(Array.isArray(ack.duplicate_event_ids) ? ack.duplicate_event_ids.map(String) : []),
      ]);
      const rejectedByEvent = new Map<string, { retryable?: boolean; code?: string; message?: string }>();
      if (Array.isArray(ack.rejected)) {
        for (const raw of ack.rejected) {
          if (!raw || typeof raw !== "object") continue;
          const rec = raw as Record<string, unknown>;
          if (typeof rec.event_id === "string") {
            rejectedByEvent.set(rec.event_id, {
              ...(typeof rec.retryable === "boolean" ? { retryable: rec.retryable } : {}),
              ...(typeof rec.code === "string" ? { code: rec.code } : {}),
              ...(typeof rec.message === "string" ? { message: rec.message } : {}),
            });
          }
        }
      }
      const deleteStmt = this.db.prepare("DELETE FROM evolution_outbox WHERE id = ?");
      const retryStmt = this.db.prepare(
        `UPDATE evolution_outbox SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?`,
      );
      const deadInsert = this.db.prepare(
        "INSERT INTO evolution_outbox_dead_letter (event_id, payload, error) VALUES (?, ?, ?)",
      );
      const deadPrune = this.db.prepare(
        `DELETE FROM evolution_outbox_dead_letter WHERE id NOT IN (
           SELECT id FROM evolution_outbox_dead_letter ORDER BY id DESC LIMIT ?
         )`,
      );
      this.db.transaction((items: OutboxRow[]) => {
        for (const row of items) {
          if (acceptedIds.has(row.event_id)) {
            deleteStmt.run(row.id);
            continue;
          }
          const rejection = rejectedByEvent.get(row.event_id);
          if (!rejection) {
            // Missing event from ACK is not acknowledged; keep and retry.
            const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(row.attempts + 1, 6));
            retryStmt.run("missing_from_ack", new Date(Date.now() + delayMs).toISOString(), row.id);
            continue;
          }
          if (rejection.retryable === false) {
            deadInsert.run(row.event_id, row.payload, `${rejection.code ?? "rejected"}:${rejection.message ?? ""}`.slice(0, 300));
            deleteStmt.run(row.id);
            this.deadLettered += 1;
          } else {
            const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(row.attempts + 1, 6));
            retryStmt.run(
              `${rejection.code ?? "retryable"}:${rejection.message ?? ""}`.slice(0, 200),
              new Date(Date.now() + delayMs).toISOString(),
              row.id,
            );
          }
        }
        deadPrune.run(this.deadLetterLimit);
      })(rows);
      this.sent += rows.filter((row) => acceptedIds.has(row.event_id)).length;
    } catch (err) {
      this.failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = message;
      if (this.db) {
        const now = new Date().toISOString();
        const updateStmt = this.db.prepare(
          `UPDATE evolution_outbox
           SET attempts = attempts + 1,
               last_error = ?,
               next_attempt_at = ?
           WHERE id = ?`,
        );
        const pending = this.db
          .prepare("SELECT id, attempts FROM evolution_outbox WHERE next_attempt_at IS NULL OR next_attempt_at <= ? ORDER BY id ASC LIMIT ?")
          .all(now, this.batchSize) as Array<{ id: number; attempts: number }>;
        this.db.transaction((items: Array<{ id: number; attempts: number }>) => {
          for (const row of items) {
            const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(row.attempts + 1, 6));
            updateStmt.run(message.slice(0, 200), new Date(Date.now() + delayMs).toISOString(), row.id);
          }
        })(pending);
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
