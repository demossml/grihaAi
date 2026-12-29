import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/storage/database.js";
import { EventRepository } from "../src/storage/repositories.js";
import { StorageManager } from "../src/storage/storageManager.js";
import { EventType, Severity, nowIso, type Event } from "../src/collector/eventModels.js";

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    event_id: `evt_${Math.random().toString(36).slice(2)}`,
    event_type: EventType.API_ERROR,
    timestamp: nowIso(),
    severity: Severity.ERROR,
    source: "grisha_core",
    metadata: {},
    ...overrides,
  } as Event;
}

describe("event_dispatch retention (EVR-05)", () => {
  let dir = "";
  let db: Database;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "evo-dispatch-"));
    db = new Database(join(dir, "evolution.db"));
    db.connect();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("deleteOlderThan removes dispatch rows of deleted events", () => {
    const repo = new EventRepository(db);
    const oldEvent = makeEvent({ event_id: "evt-old", timestamp: "2020-01-01T00:00:00.000Z" });
    repo.save(oldEvent);
    db.execute(
      "INSERT OR IGNORE INTO event_dispatch (dispatch_id, event_id, consumer, status, attempt, created_at) VALUES (?, ?, 'signals', 'processed', 1, ?)",
      ["dsp-old", oldEvent.event_id, nowIso()],
    );

    expect(repo.deleteOlderThan(1)).toBe(1);
    const left = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM event_dispatch")?.c ?? 0;
    expect(Number(left)).toBe(0);
  });

  it("maintain resolves a storage_full caused only by orphaned event_dispatch rows", () => {
    const manager = new StorageManager(db, {
      maxBytes: 10_000_000,
      softBytes: 1_000,
      hardBytes: 9_000_000,
      reserveBytes: 100_000,
      ordinaryRetentionDays: 30,
      checkIntervalMs: 1000,
      maintenanceIntervalMs: 1000,
    });
    db.execute(
      "INSERT OR IGNORE INTO event_dispatch (dispatch_id, event_id, consumer, status, attempt, created_at) VALUES (?, ?, 'signals', 'processed', 1, ?)",
      ["dsp-orphan", "evt-gone", nowIso()],
    );

    const status = manager.maintain();

    expect(Number(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM event_dispatch")?.c ?? 0)).toBe(0);
    expect(status.full).toBe(false);
  });
});
