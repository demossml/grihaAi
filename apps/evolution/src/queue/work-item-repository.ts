import { newId, nowIso } from "../collector/eventModels.js";
import type { Database } from "../storage/database.js";

export type WorkPriority = 0 | 1 | 2 | 3 | 4;
export type WorkStatus = "queued" | "claimed" | "running" | "retry_wait" | "waiting_human" | "completed" | "cancelled" | "dead_letter";

export interface WorkItem extends Record<string, unknown> {
  work_id: string;
  kind: string;
  priority: number;
  status: WorkStatus;
  dedupe_key: string | null;
  payload_json: string;
  lease_owner: string | null;
  lease_until: string | null;
  heartbeat_at: string | null;
  attempt: number;
  max_attempts: number;
  not_before: string | null;
  checkpoint_json: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface EnqueueWorkInput {
  kind: string;
  payload?: Record<string, unknown>;
  priority?: WorkPriority;
  dedupeKey?: string | null;
  maxAttempts?: number;
  notBefore?: string | null;
}

export interface ClaimWorkOptions {
  workerId: string;
  kinds?: string[];
  leaseMs?: number;
  now?: Date;
}

const PRIORITY_LABELS: Record<WorkPriority, string> = { 0: "P0", 1: "P1", 2: "P2", 3: "P3", 4: "P4" };

export class WorkItemRepository {
  constructor(private readonly db: Database) {}

  enqueue(input: EnqueueWorkInput): { workId: string; created: boolean; status: WorkStatus } {
    return this.db.transaction(() => {
      if (input.dedupeKey) {
        const existing = this.db.get<WorkItem>(
          `SELECT * FROM work_items
           WHERE kind = ? AND dedupe_key = ? AND status IN ('queued','claimed','running','retry_wait','waiting_human')
           ORDER BY created_at ASC LIMIT 1`,
          [input.kind, input.dedupeKey],
        );
        if (existing) return { workId: existing.work_id, created: false, status: existing.status };
      }
      const id = newId("wrk");
      const now = nowIso();
      this.db.execute(
        `INSERT INTO work_items
         (work_id, kind, priority, status, dedupe_key, payload_json, attempt, max_attempts,
          not_before, checkpoint_json, created_at, updated_at)
         VALUES (?, ?, ?, 'queued', ?, ?, 0, ?, ?, '{}', ?, ?)`,
        [
          id,
          input.kind,
          input.priority ?? 2,
          input.dedupeKey ?? null,
          JSON.stringify(input.payload ?? {}),
          Math.max(1, input.maxAttempts ?? 3),
          input.notBefore ?? null,
          now,
          now,
        ],
      );
      return { workId: id, created: true, status: "queued" };
    });
  }

  get(workId: string): WorkItem | null {
    return this.db.get<WorkItem>("SELECT * FROM work_items WHERE work_id = ?", [workId]) ?? null;
  }

  list(filters: { status?: string; kind?: string; limit?: number } = {}): WorkItem[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.status) {
      where.push("status = ?");
      params.push(filters.status);
    }
    if (filters.kind) {
      where.push("kind = ?");
      params.push(filters.kind);
    }
    params.push(Math.min(Math.max(filters.limit ?? 100, 1), 500));
    return this.db.all<WorkItem>(
      `SELECT * FROM work_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY created_at DESC LIMIT ?`,
      params,
    );
  }

  claimNext(opts: ClaimWorkOptions): WorkItem | null {
    return this.db.transaction(() => {
      const now = opts.now ?? new Date();
      const nowIsoValue = now.toISOString();
      const kinds = opts.kinds?.filter((kind) => kind.length > 0) ?? [];
      const kindClause = kinds.length > 0 ? `AND kind IN (${kinds.map(() => "?").join(",")})` : "";
      const candidates = this.db.all<WorkItem>(
        `SELECT * FROM work_items
         WHERE (
           status = 'queued'
           OR (status = 'retry_wait' AND (not_before IS NULL OR not_before <= ?))
           OR (status IN ('claimed','running') AND lease_until IS NOT NULL AND lease_until < ?)
         )
         ${kindClause}
         ORDER BY priority ASC, created_at ASC
         LIMIT 50`,
        [nowIsoValue, nowIsoValue, ...kinds],
      );
      if (candidates.length === 0) return null;
      // Aging: lower priority numbers are higher priority. A queued item older than
      // 15 minutes gains one effective priority step per interval, capped at P0.
      const effective = (item: WorkItem): number => {
        const ageMs = Math.max(0, now.getTime() - Date.parse(item.created_at));
        const boost = Math.min(4, Math.floor(ageMs / (15 * 60_000)));
        return Math.max(0, item.priority - boost);
      };
      candidates.sort((a, b) => {
        const p = effective(a) - effective(b);
        if (p !== 0) return p;
        const t = Date.parse(a.created_at) - Date.parse(b.created_at);
        if (t !== 0) return t;
        return a.work_id.localeCompare(b.work_id);
      });
      const chosen = candidates[0]!;
      const leaseMs = Math.max(1000, opts.leaseMs ?? 60_000);
      const leaseUntil = new Date(now.getTime() + leaseMs).toISOString();
      const attempt = chosen.attempt + 1;
      const status: WorkStatus = chosen.status === "claimed" ? "running" : "running";
      const changes = this.db.execute(
        `UPDATE work_items
         SET status = ?, lease_owner = ?, lease_until = ?, heartbeat_at = ?, attempt = ?, updated_at = ?
         WHERE work_id = ? AND status = ? AND attempt = ?`,
        [status, opts.workerId, leaseUntil, nowIsoValue, attempt, nowIsoValue, chosen.work_id, chosen.status, chosen.attempt],
      ).changes;
      if (changes === 0) return null;
      return {
        ...chosen,
        status,
        lease_owner: opts.workerId,
        lease_until: leaseUntil,
        heartbeat_at: nowIsoValue,
        attempt,
        updated_at: nowIsoValue,
      };
    });
  }

  heartbeat(workId: string, workerId: string, leaseMs = 60_000): boolean {
    const now = new Date();
    return (
      this.db.execute(
        `UPDATE work_items SET heartbeat_at = ?, lease_until = ?, updated_at = ?
         WHERE work_id = ? AND lease_owner = ? AND status IN ('claimed','running')`,
        [now.toISOString(), new Date(now.getTime() + leaseMs).toISOString(), now.toISOString(), workId, workerId],
      ).changes > 0
    );
  }

  complete(workId: string, workerId: string, checkpoint?: Record<string, unknown>): boolean {
    const now = nowIso();
    return (
      this.db.execute(
        `UPDATE work_items
         SET status = 'completed', completed_at = ?, updated_at = ?, lease_owner = NULL, lease_until = NULL,
             checkpoint_json = COALESCE(?, checkpoint_json)
         WHERE work_id = ? AND lease_owner = ? AND status IN ('claimed','running')`,
        [now, now, checkpoint ? JSON.stringify(checkpoint) : null, workId, workerId],
      ).changes > 0
    );
  }

  retry(workId: string, workerId: string, error: string, delayMs = 1000): WorkStatus {
    return this.db.transaction(() => {
      const item = this.get(workId);
      if (!item || item.lease_owner !== workerId) return "cancelled";
      const now = new Date();
      const dead = item.attempt >= item.max_attempts;
      const status: WorkStatus = dead ? "dead_letter" : "retry_wait";
      this.db.execute(
        `UPDATE work_items
         SET status = ?, last_error = ?, not_before = ?, updated_at = ?, lease_owner = NULL, lease_until = NULL,
             completed_at = ?, checkpoint_json = ?
         WHERE work_id = ?`,
        [
          status,
          error.slice(0, 500),
          dead ? null : new Date(now.getTime() + Math.max(0, delayMs)).toISOString(),
          now.toISOString(),
          dead ? now.toISOString() : null,
          JSON.stringify({ last_error: error.slice(0, 500), attempt: item.attempt }),
          workId,
        ],
      );
      return status;
    });
  }

  cancel(workId: string, reason = "cancelled"): boolean {
    const now = nowIso();
    return (
      this.db.execute(
        `UPDATE work_items SET status = 'cancelled', last_error = ?, updated_at = ?, completed_at = ?, lease_owner = NULL, lease_until = NULL
         WHERE work_id = ? AND status NOT IN ('completed','dead_letter','cancelled')`,
        [reason, now, now, workId],
      ).changes > 0
    );
  }

  recoverExpired(now = new Date()): number {
    const nowValue = now.toISOString();
    return this.db.transaction(() => {
      let changes = 0;
      changes += this.db.execute(
        `UPDATE work_items
         SET status = CASE WHEN attempt >= max_attempts THEN 'dead_letter' ELSE 'retry_wait' END,
             lease_owner = NULL, lease_until = NULL, not_before = ?, updated_at = ?,
             last_error = COALESCE(last_error, 'lease_expired'),
             completed_at = CASE WHEN attempt >= max_attempts THEN ? ELSE completed_at END
         WHERE status IN ('claimed','running') AND lease_until IS NOT NULL AND lease_until < ?`,
        [nowValue, nowValue, nowValue, nowValue],
      ).changes;
      return changes;
    });
  }

  counts(): Record<string, number> {
    const rows = this.db.all<{ status: string; c: number }>(
      "SELECT status, COUNT(*) AS c FROM work_items GROUP BY status",
    );
    const out: Record<string, number> = {};
    for (const row of rows) out[row.status] = row.c;
    return out;
  }

  metrics(): Record<string, unknown> {
    const queued = this.counts();
    const expired = this.db.get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM work_items WHERE status IN ('claimed','running') AND lease_until IS NOT NULL AND lease_until < ?",
      [nowIso()],
    )?.c ?? 0;
    const oldest = this.db.get<{ created_at: string | null }>(
      "SELECT MIN(created_at) AS created_at FROM work_items WHERE status IN ('queued','retry_wait')",
    )?.created_at ?? null;
    return { by_status: queued, expired_lease: expired, oldest_pending_at: oldest };
  }

  priorityLabel(priority: number): string {
    return PRIORITY_LABELS[priority as WorkPriority] ?? `P${priority}`;
  }
}
