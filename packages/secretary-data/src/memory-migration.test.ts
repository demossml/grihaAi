import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openSecretaryStore, migrateLegacyMemory, type SecretaryStore } from "./index.js";

describe("migrateLegacyMemory", () => {
  let dir = "";
  let store: SecretaryStore;
  let legacyPath = "";
  let ownerId = "";
  let tenantId = "";

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "griha-memory-migration-"));
    legacyPath = path.join(dir, "memory.sqlite");
    store = openSecretaryStore(path.join(dir, "secretary.sqlite"));
    const owner = store.ensureOwner("777001112", "Owner");
    ownerId = owner.id;
    tenantId = owner.tenantId;
    const legacy = new Database(legacyPath);
    legacy.exec(`
      CREATE TABLE facts (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        category TEXT NOT NULL,
        owner_id TEXT,
        chat_scope TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    legacy.prepare(`INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?)`).run("f1", "Любит кофе по утрам", "preference", "777001112", null, "2026-01-01", "2026-01-01");
    legacy.prepare(`INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?)`).run("f2", "Неизвестный владелец", "fact", "999", null, "2026-01-01", "2026-01-01");
    legacy.prepare(`INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?)`).run("f3", "   ", "fact", "777001112", null, "2026-01-01", "2026-01-01");
    legacy.close();
  });

  after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("handles legacy facts tables without owner_id/chat_scope columns", () => {
    const oldPath = path.join(dir, "memory-old.sqlite");
    const legacy = new Database(oldPath);
    legacy.exec(`
      CREATE TABLE facts (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        category TEXT NOT NULL,
        project_id TEXT,
        agent_id TEXT,
        bot_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    legacy.prepare(`INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run("old-1", "Старый факт", "fact", "p1", "a1", "b1", "2026-01-01", "2026-01-01");
    legacy.close();
    const report = migrateLegacyMemory(store, { legacyPath: oldPath, apply: true });
    assert.equal(report.total, 1);
    assert.equal(report.skippedNoUser, 1);
    assert.equal(report.errors.length, 0);
  });

  it("supports dry-run, applies idempotently and skips unmapped owners", () => {
    const dry = migrateLegacyMemory(store, { legacyPath, apply: false });
    assert.equal(dry.total, 3);
    assert.equal(dry.wouldMigrate, 1);
    assert.equal(dry.migrated, 0);
    assert.equal(dry.skippedNoUser, 1);
    assert.equal(dry.skippedEmpty, 1);
    assert.equal(store.listMemory(tenantId, ownerId, "кофе").length, 0);

    const applied = migrateLegacyMemory(store, { legacyPath, apply: true });
    assert.equal(applied.migrated, 1);
    assert.equal(applied.errors.length, 0);
    const memories = store.listMemory(tenantId, ownerId, "кофе", "preference");
    assert.equal(memories.length, 1);
    assert.equal(memories[0]?.sourceChannel, "telegram");

    const again = migrateLegacyMemory(store, { legacyPath, apply: true });
    assert.equal(again.migrated, 0);
    assert.equal(again.skippedExisting, 1);
    assert.equal(store.listMemory(tenantId, ownerId, "кофе", "preference").length, 1);
  });
});
