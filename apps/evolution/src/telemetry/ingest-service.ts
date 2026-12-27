import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";
import { logger } from "../app/logger.js";
import { normalizeV2Event, type EvolutionEnvelopeV2, type NormalizeResult } from "./schema.js";

export interface IngestRejection {
  event_id: string | null;
  code: string;
  message: string;
  retryable: boolean;
}

export interface IngestResponse {
  request_id: string;
  accepted_event_ids: string[];
  duplicate_event_ids: string[];
  rejected: IngestRejection[];
}

export class IngestStorageFullError extends Error {
  constructor() {
    super("storage_full");
    this.name = "IngestStorageFullError";
  }
}

export class IngestService {
  constructor(
    private readonly db: Database,
    private readonly opts: { canAccept?: () => boolean; maxEventsPerBatch?: number } = {},
  ) {}

  ingestBatch(
    rawEvents: unknown[],
    opts: { requestId?: string; consumers?: string[] } = {},
  ): IngestResponse {
    const requestId = opts.requestId ?? newId("req");
    const accepted: string[] = [];
    const duplicates: string[] = [];
    const rejected: IngestRejection[] = [];
    const maxEvents = this.opts.maxEventsPerBatch ?? 100;
    if (rawEvents.length === 0) {
      return { request_id: requestId, accepted_event_ids: [], duplicate_event_ids: [], rejected: [] };
    }
    if (rawEvents.length > maxEvents) {
      return {
        request_id: requestId,
        accepted_event_ids: [],
        duplicate_event_ids: [],
        rejected: rawEvents.map((raw, index) => ({
          event_id:
            raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as Record<string, unknown>).event_id === "string"
              ? String((raw as Record<string, unknown>).event_id)
              : null,
          code: "batch_too_large",
          message: `batch exceeds ${maxEvents} events (index ${index})`,
          retryable: false,
        })),
      };
    }
    if (this.opts.canAccept && !this.opts.canAccept()) throw new IngestStorageFullError();
    const normalized: NormalizeResult[] = rawEvents.map((raw) => normalizeV2Event(raw));
    const consumers = opts.consumers?.length ? opts.consumers : ["signals"];
    this.db.transaction(() => {
      const insertEvent = this.db.raw().prepare(
        `INSERT INTO events
         (event_id, event_type, event_name, timestamp, observed_at, severity, source, schema_version, service,
          channel, module, operation, task_id, trace_id, span_id, parent_span_id, conversation_id, turn_id,
          message_id, agent_mode, provider, model, tool_name, tokens_in, tokens_out, redacted, truncated,
          message_role, message_text, error_message, fingerprint, stack_trace, duration_ms, main_commit,
          environment, agent_run_id, redaction_version, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertDispatch = this.db.raw().prepare(
        `INSERT OR IGNORE INTO event_dispatch (dispatch_id, event_id, consumer, status, attempt, created_at)
         VALUES (?, ?, ?, 'pending', 0, ?)`,
      );
      const insertFts = this.db.hasFts
        ? this.db.raw().prepare("INSERT INTO events_fts (event_id, error_message, message_text) VALUES (?, ?, ?)")
        : null;
      for (const result of normalized) {
        if (!result.ok) {
          rejected.push(result.rejection);
          continue;
        }
        const { event } = result;
        const row = event.row;
        const existing = this.db.get<{ event_id: string }>("SELECT event_id FROM events WHERE event_id = ?", [event.envelope.event_id]);
        if (existing) {
          duplicates.push(event.envelope.event_id);
          for (const consumer of consumers) insertDispatch.run(newId("dsp"), event.envelope.event_id, consumer, nowIso());
          continue;
        }
        insertEvent.run(
          row.event_id,
          row.event_type,
          row.event_name,
          row.timestamp,
          row.observed_at,
          row.severity,
          row.source,
          row.schema_version,
          row.service,
          row.channel,
          row.module,
          row.operation,
          row.task_id,
          row.trace_id,
          row.span_id,
          row.parent_span_id,
          row.conversation_id,
          row.turn_id,
          row.message_id,
          row.agent_mode,
          row.provider,
          row.model,
          row.tool_name,
          row.tokens_in,
          row.tokens_out,
          row.redacted,
          row.truncated,
          row.message_role,
          row.message_text,
          row.error_message,
          row.fingerprint,
          row.stack_trace,
          row.duration_ms,
          row.main_commit,
          row.environment,
          row.agent_run_id,
          row.redaction_version,
          row.payload,
        );
        if (insertFts) {
          insertFts.run(
            row.event_id,
            typeof row.error_message === "string" ? row.error_message : "",
            typeof row.message_text === "string" ? row.message_text : "",
          );
        }
        for (const consumer of consumers) {
          insertDispatch.run(newId("dsp"), event.envelope.event_id, consumer, nowIso());
        }
        if (event.quarantined) {
          insertDispatch.run(newId("dsp"), event.envelope.event_id, "quarantine", nowIso());
        }
        accepted.push(event.envelope.event_id);
      }
    });
    return { request_id: requestId, accepted_event_ids: accepted, duplicate_event_ids: duplicates, rejected };
  }

  getEnvelope(eventId: string): EvolutionEnvelopeV2 | null {
    const row = this.db.get<{ payload: string }>("SELECT payload FROM events WHERE event_id = ?", [eventId]);
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.payload) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && parsed.event_name) return parsed as unknown as EvolutionEnvelopeV2;
      const normalized = normalizeV2Event(parsed);
      return normalized.ok ? normalized.event.envelope : null;
    } catch {
      return null;
    }
  }

  parseEnvelopeFromRow(row: Record<string, unknown>): EvolutionEnvelopeV2 | null {
    if (typeof row.payload !== "string") return null;
    try {
      const parsed = JSON.parse(row.payload) as unknown;
      const normalized = normalizeV2Event(parsed);
      return normalized.ok ? normalized.event.envelope : null;
    } catch {
      return null;
    }
  }
}

export interface EventDispatchRow extends Record<string, unknown> {
  dispatch_id: string;
  event_id: string;
  consumer: string;
  status: string;
  attempt: number;
  lease_until: string | null;
  last_error: string | null;
  created_at: string;
  processed_at: string | null;
}

export class EventDispatchRepository {
  constructor(private readonly db: Database) {}

  claimNext(consumer: string, now = new Date(), leaseMs = 60_000): EventDispatchRow | null {
    return this.db.transaction(() => {
      const nowIsoValue = now.toISOString();
      const row = this.db.get<EventDispatchRow>(
        `SELECT * FROM event_dispatch
         WHERE consumer = ? AND (
           status = 'pending'
           OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until < ?)
           OR (status = 'retry' AND lease_until IS NOT NULL AND lease_until <= ?)
         )
         ORDER BY created_at ASC LIMIT 1`,
        [consumer, nowIsoValue, nowIsoValue],
      );
      if (!row) return null;
      const leaseUntil = new Date(now.getTime() + leaseMs).toISOString();
      const changes = this.db.execute(
        `UPDATE event_dispatch
         SET status = 'processing', attempt = attempt + 1, lease_until = ?
         WHERE dispatch_id = ? AND status = ? AND attempt = ?`,
        [leaseUntil, row.dispatch_id, row.status, row.attempt],
      ).changes;
      if (changes === 0) return null;
      return { ...row, status: "processing", attempt: row.attempt + 1, lease_until: leaseUntil };
    });
  }

  complete(dispatchId: string): void {
    this.db.execute(
      "UPDATE event_dispatch SET status = 'processed', processed_at = ?, lease_until = NULL, last_error = NULL WHERE dispatch_id = ?",
      [nowIso(), dispatchId],
    );
  }

  fail(dispatchId: string, error: string, opts: { retryDelayMs?: number; maxAttempts?: number } = {}): "retry" | "dead_letter" {
    const row = this.db.get<EventDispatchRow>("SELECT * FROM event_dispatch WHERE dispatch_id = ?", [dispatchId]);
    if (!row) return "dead_letter";
    const maxAttempts = opts.maxAttempts ?? 5;
    if (row.attempt >= maxAttempts) {
      this.db.execute(
        "UPDATE event_dispatch SET status = 'dead_letter', last_error = ?, lease_until = NULL WHERE dispatch_id = ?",
        [error.slice(0, 500), dispatchId],
      );
      return "dead_letter";
    }
    const until = new Date(Date.now() + (opts.retryDelayMs ?? 1000 * 2 ** Math.min(row.attempt, 5))).toISOString();
    this.db.execute(
      "UPDATE event_dispatch SET status = 'retry', last_error = ?, lease_until = ? WHERE dispatch_id = ?",
      [error.slice(0, 500), until, dispatchId],
    );
    return "retry";
  }

  consumers(): string[] {
    return this.db
      .all<{ consumer: string }>("SELECT DISTINCT consumer FROM event_dispatch ORDER BY consumer ASC")
      .map((row) => row.consumer);
  }

  stats(): Record<string, unknown> {
    const rows = this.db.all<{ status: string; c: number }>(
      "SELECT status, COUNT(*) AS c FROM event_dispatch GROUP BY status",
    );
    const byStatus: Record<string, number> = {};
    for (const row of rows) byStatus[row.status] = row.c;
    return { by_status: byStatus };
  }
}

export type DispatchHandler = (event: EvolutionEnvelopeV2, row: EventDispatchRow) => Promise<void> | void;

export class DispatchWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly db: Database,
    private readonly repo: EventDispatchRepository,
    private readonly handlers: Record<string, DispatchHandler>,
    private readonly opts: { pollIntervalMs?: number; leaseMs?: number; maxAttempts?: number } = {},
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce().catch((err) => logger.error({ msg: "dispatch.poll_error", error: String(err) }));
    }, this.opts.pollIntervalMs ?? 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollOnce(limit = 50): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let processed = 0;
    try {
      for (let i = 0; i < limit; i += 1) {
        const consumers = this.repo.consumers();
        let claimed: EventDispatchRow | null = null;
        for (const consumer of consumers) {
          if (!this.handlers[consumer]) continue;
          claimed = this.repo.claimNext(consumer, new Date(), this.opts.leaseMs ?? 60_000);
          if (claimed) break;
        }
        if (!claimed) break;
        const consumer = claimed.consumer;
        const handler = this.handlers[consumer];
        try {
          const row = this.db.get<{ payload: string }>("SELECT payload FROM events WHERE event_id = ?", [claimed.event_id]);
          if (!row) throw new Error("dispatch_event_missing");
          const parsed = JSON.parse(row.payload) as unknown;
          const normalized = normalizeV2Event(parsed);
          if (!normalized.ok) throw new Error(`dispatch_event_invalid:${normalized.rejection.code}`);
          await handler?.(normalized.event.envelope, claimed);
          this.repo.complete(claimed.dispatch_id);
          processed += 1;
        } catch (err) {
          const result = this.repo.fail(claimed.dispatch_id, err instanceof Error ? err.message : String(err), {
            maxAttempts: this.opts.maxAttempts ?? 5,
          });
          processed += 1;
          logger.warn({ msg: "dispatch.handler_failed", consumer, event_id: claimed.event_id, result, error: String(err) });
        }
      }
    } finally {
      this.running = false;
    }
    return processed;
  }
}
