import type { Database } from "../storage/database.js";

export type ScheduleRecord = {
  name: string;
  interval_minutes: number;
  last_run_at: string | null;
  next_run_at: string | null;
};

/** W9-2: persistent schedule table for evolution background jobs. */
export class ScheduleStore {
  constructor(private readonly db: Database) {}

  upsert(name: string, intervalMinutes: number, now = new Date()): ScheduleRecord {
    const existing = this.get(name);
    if (existing) return existing;
    const next = new Date(now.getTime() + intervalMinutes * 60_000).toISOString();
    this.db.execute(
      "INSERT INTO evolution_schedules (name, interval_minutes, last_run_at, next_run_at) VALUES (?, ?, NULL, ?)",
      [name, intervalMinutes, next],
    );
    return this.get(name)!;
  }

  get(name: string): ScheduleRecord | null {
    return this.db.get<ScheduleRecord>("SELECT * FROM evolution_schedules WHERE name = ?", [name]) ?? null;
  }

  list(): ScheduleRecord[] {
    return this.db.all<ScheduleRecord>("SELECT * FROM evolution_schedules ORDER BY name ASC");
  }

  due(now = new Date()): ScheduleRecord[] {
    return this.db.all<ScheduleRecord>(
      "SELECT * FROM evolution_schedules WHERE next_run_at IS NULL OR next_run_at <= ? ORDER BY name ASC",
      [now.toISOString()],
    );
  }

  markRun(name: string, now = new Date()): ScheduleRecord | null {
    const rec = this.get(name);
    if (!rec) return null;
    const next = new Date(now.getTime() + rec.interval_minutes * 60_000).toISOString();
    this.db.execute("UPDATE evolution_schedules SET last_run_at = ?, next_run_at = ? WHERE name = ?", [
      now.toISOString(),
      next,
      name,
    ]);
    return this.get(name);
  }
}
